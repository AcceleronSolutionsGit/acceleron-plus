import { NextResponse } from "next/server";
import { projectDb, identityDb } from "@/lib/db";
import { sendMail } from "@/lib/mailer";
import { projectManagersByProject, reportingManagerFor } from "@/lib/reportees";
import { toDateInput } from "@/lib/dates";

export const runtime = "nodejs";

const isUUID = (str: unknown): str is string =>
  typeof str === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str.trim());

function isAuthorized(req: Request): boolean {
  const cronSecret = process.env.CRON_SECRET;
  const sweepToken = process.env.NOTIFICATION_SWEEP_TOKEN;

  if (!cronSecret && !sweepToken) return true;

  const authHeader = req.headers.get("authorization");
  const bearerToken = authHeader?.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const headerSweepToken = req.headers.get("x-sweep-token");

  if (cronSecret && (bearerToken === cronSecret || headerSweepToken === cronSecret)) {
    return true;
  }
  if (sweepToken && (bearerToken === sweepToken || headerSweepToken === sweepToken)) {
    return true;
  }

  return false;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function handleApprovalDigest(req: Request) {
  try {
    if (!isAuthorized(req)) {
      return new Response("Unauthorized", { status: 401 });
    }

    const pendingRows = (await projectDb("project_timesheets as ts")
      .join("projects as p", "p.id", "ts.project_id")
      .whereNull("p.scrapped_at")
      .whereIn("ts.status", ["submitted", "pending"])
      .select(
        "ts.id",
        "ts.project_id",
        "ts.user_id",
        "ts.hours_logged",
        "ts.log_date",
        "p.code as project_code",
        "p.name as project_name"
      )) as Array<{
      id: string;
      project_id: string;
      user_id: string;
      hours_logged: string | number;
      log_date: Date | string;
      project_code: string | null;
      project_name: string | null;
    }>;

    if (pendingRows.length === 0) {
      return NextResponse.json({
        success: true,
        message: "No pending timesheets awaiting manager approval.",
        emailsSent: 0,
        pendingCount: 0,
      });
    }

    const projectIds = Array.from(new Set(pendingRows.map((r) => String(r.project_id))));
    const submitterIds = Array.from(new Set(pendingRows.map((r) => String(r.user_id)).filter(Boolean)));

    const [pmMap, rmEntries] = await Promise.all([
      projectManagersByProject(projectIds),
      Promise.all(
        submitterIds.map(async (uid) => {
          const rm = isUUID(uid) ? await reportingManagerFor(uid) : null;
          return [uid, rm] as const;
        })
      ),
    ]);

    const rmMap = new Map(rmEntries);

    // Collect all recipient manager user IDs and submitter IDs to resolve names & emails
    const allManagerIds = new Set<string>();
    for (const pmSet of pmMap.values()) {
      for (const pmId of pmSet) allManagerIds.add(pmId);
    }
    for (const [, rm] of rmMap) {
      if (rm?.userId) allManagerIds.add(rm.userId);
    }

    const lookupUserIds = Array.from(
      new Set([...submitterIds.filter(isUUID), ...Array.from(allManagerIds).filter(isUUID)])
    );

    const userRows =
      lookupUserIds.length > 0
        ? ((await identityDb("users")
            .whereIn("id", lookupUserIds)
            .where("is_active", true)
            .select("id", "full_name", "email")
            .catch(() => [])) as Array<{ id: string; full_name: string | null; email: string | null }>)
        : [];

    const userById = new Map(
      userRows.map((u) => [
        String(u.id),
        {
          fullName: String(u.full_name || "Team Member").trim(),
          email: u.email ? String(u.email).trim().toLowerCase() : "",
        },
      ])
    );

    interface DigestBucket {
      projectCode: string;
      projectName: string;
      submitterName: string;
      hours: number;
      entries: number;
      minDate: string;
      maxDate: string;
    }

    interface ManagerDigest {
      email: string;
      fullName: string;
      totalEntries: number;
      totalHours: number;
      buckets: Map<string, DigestBucket>;
    }

    const digestsByEmail = new Map<string, ManagerDigest>();

    for (const row of pendingRows) {
      const pid = String(row.project_id);
      const submitterId = String(row.user_id);
      const hours = Number(row.hours_logged || 0);
      const logDate = toDateInput(row.log_date) || "";
      const projectCode = String(row.project_code || "—");
      const projectName = String(row.project_name || "Untitled Project");
      const submitterName = userById.get(submitterId)?.fullName || "Team Member";

      const pmSet = pmMap.get(pid) ?? new Set<string>();
      const rm = rmMap.get(submitterId) ?? null;
      const isSubmitterPm = pmSet.has(submitterId);

      // Route strictly using the approval rules:
      // - Submitter who is a PM on the project -> RM only (no self or peer PM approval)
      // - Regular team member -> project PMs + RM (never self)
      const recipientCandidates = new Map<string, { email: string; fullName: string }>();

      if (!isSubmitterPm) {
        for (const pmUserId of pmSet) {
          if (pmUserId === submitterId) continue;
          const profile = userById.get(pmUserId);
          if (profile?.email) {
            recipientCandidates.set(profile.email, profile);
          }
        }
      }

      if (rm?.email && rm.userId !== submitterId) {
        const rmEmail = rm.email.trim().toLowerCase();
        if (rmEmail) {
          recipientCandidates.set(rmEmail, {
            email: rmEmail,
            fullName: rm.fullName || "Manager",
          });
        }
      }

      const bucketKey = `${pid}::${submitterId}`;
      for (const [mgrEmail, mgrProfile] of recipientCandidates) {
        let digest = digestsByEmail.get(mgrEmail);
        if (!digest) {
          digest = {
            email: mgrEmail,
            fullName: mgrProfile.fullName,
            totalEntries: 0,
            totalHours: 0,
            buckets: new Map(),
          };
          digestsByEmail.set(mgrEmail, digest);
        }

        digest.totalEntries += 1;
        digest.totalHours += hours;

        let bucket = digest.buckets.get(bucketKey);
        if (!bucket) {
          bucket = {
            projectCode,
            projectName,
            submitterName,
            hours: 0,
            entries: 0,
            minDate: logDate,
            maxDate: logDate,
          };
          digest.buckets.set(bucketKey, bucket);
        }

        bucket.hours += hours;
        bucket.entries += 1;
        if (logDate && (!bucket.minDate || logDate < bucket.minDate)) bucket.minDate = logDate;
        if (logDate && (!bucket.maxDate || logDate > bucket.maxDate)) bucket.maxDate = logDate;
      }
    }

    if (digestsByEmail.size === 0) {
      return NextResponse.json({
        success: true,
        message: "Pending timesheets found, but no manager email addresses resolved.",
        pendingCount: pendingRows.length,
        emailsSent: 0,
      });
    }

    const rawBase = (process.env.NEXT_PUBLIC_APP_URL || "https://apps.acceleronsolutions.io").replace(/\/+$/, "");
    const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
    const baseUrl = basePath && !rawBase.endsWith(basePath) ? `${rawBase}${basePath}` : rawBase;
    const approvalsUrl = `${baseUrl}/admin/timesheets`;

    let emailsSent = 0;
    const dispatchedRecipients: string[] = [];

    for (const digest of digestsByEmail.values()) {
      const sortedBuckets = Array.from(digest.buckets.values()).sort(
        (a, b) => a.projectCode.localeCompare(b.projectCode) || a.submitterName.localeCompare(b.submitterName)
      );

      const rowsHtml = sortedBuckets
        .map((b) => {
          const dateRange =
            b.minDate && b.maxDate
              ? b.minDate === b.maxDate
                ? b.minDate
                : `${b.minDate} to ${b.maxDate}`
              : "—";
          return `
            <tr>
              <td style="padding: 8px 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #0f172a;">
                <strong>${escapeHtml(b.projectCode)}</strong> ${escapeHtml(b.projectName)}
              </td>
              <td style="padding: 8px 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #334155;">
                ${escapeHtml(b.submitterName)}
              </td>
              <td style="padding: 8px 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; color: #475569; white-space: nowrap;">
                ${escapeHtml(dateRange)}
              </td>
              <td style="padding: 8px 10px; border-bottom: 1px solid #e2e8f0; font-size: 13px; font-weight: 600; color: #0f172a; text-align: right; white-space: nowrap;">
                ${b.hours.toFixed(1)}h (${b.entries})
              </td>
            </tr>
          `;
        })
        .join("");

      const textSummary = sortedBuckets
        .map(
          (b) =>
            `• [${b.projectCode}] ${b.projectName} — ${b.submitterName}: ${b.hours.toFixed(1)}h (${b.entries} ${
              b.entries === 1 ? "entry" : "entries"
            })`
        )
        .join("\n");

      const html = `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; max-width: 680px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; overflow: hidden; background-color: #ffffff;">
          <div style="background-color: #0f172a; padding: 22px 28px;">
            <h2 style="color: #ffffff; margin: 0; font-size: 19px; font-weight: 700;">Acceleron Plus &bull; Weekly Timesheet Approval Summary</h2>
          </div>
          <div style="padding: 26px 28px; color: #1e293b;">
            <p style="font-size: 15px; margin-top: 0;">Hi <strong>${escapeHtml(digest.fullName)}</strong>,</p>
            <p style="font-size: 14px; line-height: 1.6; color: #334155;">
              You have <strong>${digest.totalEntries}</strong> pending timesheet ${
                digest.totalEntries === 1 ? "entry" : "entries"
              } totaling <strong>${digest.totalHours.toFixed(1)} hours</strong> awaiting your approval this week:
            </p>
            <table style="width: 100%; border-collapse: collapse; margin: 18px 0; border: 1px solid #e2e8f0; border-radius: 6px; overflow: hidden;">
              <thead>
                <tr style="background-color: #f8fafc; text-align: left;">
                  <th style="padding: 9px 10px; border-bottom: 1px solid #e2e8f0; font-size: 11px; text-transform: uppercase; color: #475569;">Project</th>
                  <th style="padding: 9px 10px; border-bottom: 1px solid #e2e8f0; font-size: 11px; text-transform: uppercase; color: #475569;">Employee</th>
                  <th style="padding: 9px 10px; border-bottom: 1px solid #e2e8f0; font-size: 11px; text-transform: uppercase; color: #475569;">Dates</th>
                  <th style="padding: 9px 10px; border-bottom: 1px solid #e2e8f0; font-size: 11px; text-transform: uppercase; color: #475569; text-align: right;">Hours</th>
                </tr>
              </thead>
              <tbody>
                ${rowsHtml}
              </tbody>
            </table>
            <div style="text-align: center; margin: 26px 0 18px;">
              <a href="${approvalsUrl}" style="background-color: #0f172a; color: #ffffff; padding: 11px 26px; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 14px; display: inline-block;">
                Review &amp; Approve Timesheets &rarr;
              </a>
            </div>
            <p style="font-size: 12px; color: #94a3b8; text-align: center; margin-bottom: 0;">
              Direct Link: <a href="${approvalsUrl}" style="color: #2563eb; text-decoration: underline;">${approvalsUrl}</a>
            </p>
          </div>
          <div style="padding: 14px 28px; background-color: #f1f5f9; border-top: 1px solid #e2e8f0; text-align: center; font-size: 12px; color: #64748b;">
            Weekly Timesheet Approval Digest &bull; Acceleron Plus
          </div>
        </div>
      `;

      const text = `Hi ${digest.fullName},\n\nYou have ${digest.totalEntries} pending timesheet entries (${digest.totalHours.toFixed(1)} hours) awaiting your approval:\n\n${textSummary}\n\nReview and approve here:\n${approvalsUrl}\n\nAcceleron Plus Automated System`;

      const result = await sendMail({
        to: digest.email,
        subject: `Weekly Action Needed: ${digest.totalEntries} timesheet ${
          digest.totalEntries === 1 ? "entry" : "entries"
        } pending approval`,
        text,
        html,
      });

      if (result.sent) {
        emailsSent++;
        dispatchedRecipients.push(digest.email);
      } else {
        console.warn(`[timesheet-approval-digest] Failed to send email to ${digest.email}: ${result.skipped || result.error}`);
      }
    }

    return NextResponse.json({
      success: true,
      message: `Sent weekly timesheet approval digest to ${emailsSent} manager(s).`,
      pendingCount: pendingRows.length,
      emailsSent,
      recipients: dispatchedRecipients,
    });
  } catch (err) {
    console.error("[timesheet-approval-digest] Error:", err);
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Internal Server Error" },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  return handleApprovalDigest(req);
}

export async function GET(req: Request) {
  return handleApprovalDigest(req);
}
