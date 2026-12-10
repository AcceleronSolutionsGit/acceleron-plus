import { NextResponse } from "next/server";
import { projectDb, identityDb } from "@/lib/db";
import { sendMail } from "@/lib/mailer";
import { projectManagersByProject } from "@/lib/reportees";
import { toDateInput } from "@/lib/dates";
import { todayIST } from "@/lib/allocations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DEAD_STATUSES = ["closed", "cancelled", "scrapped"];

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

interface DelayedProjectAlert {
  projectId: string;
  projectCode: string;
  projectName: string;
  plannedEndDate: string;
  expiredResources: Array<{ name: string; endDate: string | null; allocationPercent: number }>;
  totalActiveResources: number;
}

async function handleDelayedProjectReminders(req: Request) {
  try {
    if (!isAuthorized(req)) {
      return new Response("Unauthorized", { status: 401 });
    }

    const url = new URL(req.url);
    const dryRun = url.searchParams.get("dryRun") === "1";
    const today = todayIST();

    // Find all open projects whose planned_end_date has passed
    const delayedProjects = (await projectDb("projects")
      .whereNull("scrapped_at")
      .whereNotNull("planned_end_date")
      .andWhere("planned_end_date", "<", today)
      .andWhere(function () {
        this.whereNull("status").orWhereNotIn("status", DEAD_STATUSES);
      })
      .select("id", "code", "name", "planned_end_date", "status")
      .orderBy("planned_end_date", "asc")) as Array<Record<string, unknown>>;

    if (delayedProjects.length === 0) {
      return NextResponse.json({
        success: true,
        today,
        dryRun,
        delayedProjectCount: 0,
        emailsSent: 0,
        message: "No delayed projects past their planned end date.",
      });
    }

    const projectIds = delayedProjects.map((p) => String(p.id));
    const [teamRows, pmMap] = await Promise.all([
      projectDb("project_team_members")
        .whereIn("project_id", projectIds)
        .andWhere(function () {
          this.where("is_active", true).orWhereNull("is_active");
        })
        .select("project_id", "user_name", "employee_id", "end_date", "allocation_percent")
        .catch(() => [] as Record<string, unknown>[]),
      projectManagersByProject(projectIds),
    ]);

    const teamByProject = new Map<string, Record<string, unknown>[]>();
    for (const tm of teamRows) {
      const pid = String(tm.project_id ?? "");
      if (!pid) continue;
      const list = teamByProject.get(pid) ?? [];
      list.push(tm);
      teamByProject.set(pid, list);
    }

    // Group alerts per PM userId
    const alertsByPm = new Map<string, DelayedProjectAlert[]>();

    for (const p of delayedProjects) {
      const pid = String(p.id);
      const plannedEnd = toDateInput(p.planned_end_date as string);
      if (!plannedEnd) continue;

      const members = teamByProject.get(pid) ?? [];
      const expiredResources = members
        .filter((m) => {
          const mEnd = toDateInput(m.end_date as string);
          return Boolean(mEnd && (mEnd < today || mEnd <= plannedEnd));
        })
        .map((m) => ({
          name: String(m.user_name || m.employee_id || "Resource"),
          endDate: toDateInput(m.end_date as string) || null,
          allocationPercent: Number(m.allocation_percent ?? 0),
        }));

      // Remind PM if at least one active resource has an expired/unextended end_date,
      // or if the project has active resources at all past planned_end_date.
      if (expiredResources.length === 0) continue;

      const alert: DelayedProjectAlert = {
        projectId: pid,
        projectCode: String(p.code ?? ""),
        projectName: String(p.name ?? ""),
        plannedEndDate: plannedEnd,
        expiredResources,
        totalActiveResources: members.length,
      };

      const pmIds = pmMap.get(pid);
      if (!pmIds || pmIds.size === 0) continue;

      for (const pmId of pmIds) {
        const list = alertsByPm.get(pmId) ?? [];
        list.push(alert);
        alertsByPm.set(pmId, list);
      }
    }

    if (alertsByPm.size === 0) {
      return NextResponse.json({
        success: true,
        today,
        dryRun,
        delayedProjectCount: delayedProjects.length,
        emailsSent: 0,
        message: "All delayed projects already have extended resource allocations or no assigned PMs.",
      });
    }

    const pmUserIds = Array.from(alertsByPm.keys());
    const pmUsers = (await identityDb("users")
      .whereIn("id", pmUserIds)
      .where("is_active", true)
      .select("id", "full_name", "email")
      .catch(() => [] as Record<string, unknown>[])) as Array<{
      id: string;
      full_name?: string | null;
      email?: string | null;
    }>;

    const appBaseUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://apps.acceleronsolutions.io/acceleron-plus").replace(/\/+$/, "");

    let emailsSent = 0;
    const summary: Array<{ pmName: string; email: string; projects: string[]; sent: boolean }> = [];

    for (const pm of pmUsers) {
      const email = pm.email ? String(pm.email).trim() : "";
      const alerts = alertsByPm.get(String(pm.id)) ?? [];
      if (!email || alerts.length === 0) continue;

      const pmName = pm.full_name ? String(pm.full_name) : "Project Manager";
      const rowsHtml = alerts
        .map((a) => {
          const teamUrl = `${appBaseUrl}/pmt/${encodeURIComponent(a.projectCode || a.projectId)}?tab=team`;
          const resList = a.expiredResources
            .slice(0, 6)
            .map((r) => `${escapeHtml(r.name)} (${r.allocationPercent}%, ended ${escapeHtml(r.endDate || "—")})`)
            .join("<br/>");
          const more =
            a.expiredResources.length > 6
              ? `<br/><em>+${a.expiredResources.length - 6} more resource(s)</em>`
              : "";
          return `
            <tr>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-weight:600;color:#1e293b;">
                <a href="${teamUrl}" style="color:#1d4ed8;text-decoration:none;">${escapeHtml(a.projectCode)}</a><br/>
                <span style="font-weight:400;color:#475569;font-size:12px;">${escapeHtml(a.projectName)}</span>
              </td>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;color:#b45309;font-weight:600;white-space:nowrap;">
                ${escapeHtml(a.plannedEndDate)}
              </td>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;font-size:12px;color:#334155;">
                ${resList}${more}
              </td>
              <td style="padding:10px 12px;border-bottom:1px solid #e5e7eb;text-align:right;white-space:nowrap;">
                <a href="${teamUrl}" style="display:inline-block;padding:6px 12px;background:#1e2b58;color:#ffffff;text-decoration:none;border-radius:6px;font-size:12px;font-weight:600;">
                  Extend Allocations
                </a>
              </td>
            </tr>
          `;
        })
        .join("");

      const subject = `[Acceleron PMT] Action Required: Extend Resource Allocations for ${alerts.length} Delayed Project${alerts.length === 1 ? "" : "s"}`;
      const html = `
        <div style="font-family:Segoe UI,Arial,sans-serif;max-width:720px;margin:0 auto;color:#1e293b;">
          <div style="background:#1e2b58;color:#ffffff;padding:18px 24px;border-radius:10px 10px 0 0;">
            <h2 style="margin:0;font-size:18px;">Delayed Project Allocation Reminder</h2>
            <p style="margin:4px 0 0;font-size:13px;opacity:0.85;">As of ${escapeHtml(today)}</p>
          </div>
          <div style="border:1px solid #e5e7eb;border-top:none;padding:20px 24px;border-radius:0 0 10px 10px;background:#ffffff;">
            <p style="margin:0 0 12px;font-size:14px;">Hi ${escapeHtml(pmName)},</p>
            <p style="margin:0 0 16px;font-size:14px;line-height:1.5;">
              The following active project${alerts.length === 1 ? " has" : "s have"} passed ${alerts.length === 1 ? "its" : "their"}
              <strong>Planned End Date</strong> and ${alerts.length === 1 ? "has" : "have"} active resources whose allocation end dates have expired.
              Please extend their resource allocation dates (the project&apos;s Planned End Date will remain unchanged), or close the project with its Actual End Date if completed.
            </p>
            <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:16px;">
              <thead>
                <tr style="background:#f8fafc;text-align:left;">
                  <th style="padding:10px 12px;border-bottom:2px solid #cbd5e1;">Project</th>
                  <th style="padding:10px 12px;border-bottom:2px solid #cbd5e1;">Planned End</th>
                  <th style="padding:10px 12px;border-bottom:2px solid #cbd5e1;">Resources Needing Extension</th>
                  <th style="padding:10px 12px;border-bottom:2px solid #cbd5e1;text-align:right;">Action</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
            <p style="margin:0;font-size:12px;color:#64748b;">
              This automated reminder is sent from Acceleron Plus PMT so resource utilisation reports remain accurate.
            </p>
          </div>
        </div>
      `;

      const text = [
        `Hi ${pmName},`,
        "",
        `The following delayed project(s) have passed their Planned End Date (${today}) and have active resources whose allocation end dates have expired:`,
        ...alerts.map(
          (a) =>
            `- ${a.projectCode} (${a.projectName}) — Planned End: ${a.plannedEndDate} — Resources: ${a.expiredResources
              .map((r) => `${r.name} (${r.allocationPercent}%, ended ${r.endDate || "—"})`)
              .join(", ")}`
        ),
        "",
        "Please extend resource allocation dates in the project Team tab (Planned End Date remains unchanged), or close the project with its Actual End Date if completed.",
      ].join("\n");

      let sent = false;
      if (!dryRun) {
        try {
          await sendMail({ to: email, subject, text, html });
          sent = true;
          emailsSent++;
        } catch (err) {
          console.error(`[cron.delayed-project-allocation-reminders] Failed to send email to ${email}:`, err);
        }
      }

      summary.push({
        pmName,
        email,
        projects: alerts.map((a) => a.projectCode),
        sent,
      });
    }

    return NextResponse.json({
      success: true,
      today,
      dryRun,
      delayedProjectCount: delayedProjects.length,
      pmsNotified: summary.length,
      emailsSent,
      summary,
    });
  } catch (err) {
    console.error("[cron.delayed-project-allocation-reminders] Error:", err);
    return NextResponse.json({ success: false, error: "Failed to run delayed project reminders." }, { status: 500 });
  }
}

export async function GET(req: Request) {
  return handleDelayedProjectReminders(req);
}

export async function POST(req: Request) {
  return handleDelayedProjectReminders(req);
}
