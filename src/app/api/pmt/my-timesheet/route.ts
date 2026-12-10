// GET  /api/pmt/my-timesheet?week=YYYY-MM-DD — my week, across projects
// POST /api/pmt/my-timesheet                 — log or amend an entry
//
// Logging time is a daily chore, and making somebody open each project
// in turn to do it is how timesheets end up filled in on a Friday from
// memory. This is one week, every project they are allocated to, in one
// place — and it only ever touches the caller's own entries.

import { NextResponse } from "next/server";
import { projectDb } from "@/lib/db";
import { requireSession, resolveUserIdentityKeys } from "@/lib/auth";
import { readJson, validationError, serverError } from "@/lib/route-helpers";
import { toISODate, toDateInput, parseISODate } from "@/lib/dates";
import { tasksForUser } from "@/lib/assignments";
import { notify } from "@/lib/notifications";
import { projectManagersByProject, reportingManagerUserIdFor } from "@/lib/reportees";
import { ensureChangeRequestSchema } from "@/lib/change-request-service";

export const runtime = "nodejs";

/** Monday of the week containing `date`. */
function weekStart(date: Date): Date {
  const day = date.getDay(); // 0 Sun … 6 Sat
  const offset = day === 0 ? -6 : 1 - day;
  const monday = new Date(date);
  monday.setDate(monday.getDate() + offset);
  monday.setHours(0, 0, 0, 0);
  return monday;
}

const ACTIVITY_TYPES = [
  "development",
  "analysis",
  "testing",
  "meeting",
  "documentation",
  "support",
  "travel",
  "other",
] as const;

export async function GET(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;
    const userId = auth.session.userId;

    const url = new URL(req.url);
    const anchor = parseISODate(url.searchParams.get("week")) ?? new Date();
    const monday = weekStart(anchor);
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(d.getDate() + i);
      return toISODate(d);
    });

    // Only the projects they are actually allocated to. A timesheet
    // that lets you book time to anything is a reconciliation problem
    // waiting to happen.
    const resolvedUser = await resolveUserIdentityKeys(userId);
    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const memberships = (await projectDb("project_team_members as m")
      .join("projects as p", "p.id", "m.project_id")
      .where(function () {
        this.whereIn("m.user_id", userKeys);
        this.orWhereIn("m.employee_id", userKeys);
        if (fullName) {
          this.orWhereRaw("lower(trim(m.user_name)) = ?", [fullName]);
        }
      })
      .andWhere(function () {
        this.where("m.is_active", true).orWhereNull("m.is_active");
      })
      .whereNotIn("p.status", ["cancelled", "closed"])
      .select(
        "p.id",
        "p.code",
        "p.name",
        "p.client_company_name",
        "m.role_in_project",
        "m.allocation_percent",
        "m.planned_days",
        "m.start_date",
        "m.end_date"
      )
      .orderBy("p.code")
      .catch(() => [])) as Record<string, unknown>[];

    await ensureChangeRequestSchema();

    const memberProjectIds = [...new Set(memberships.map((m) => String(m.id)))];

    const [entries, tasks, assignedCrRows] = await Promise.all([
      projectDb("project_timesheets")
        .where("user_id", userId)
        .whereBetween("log_date", [days[0], days[6]])
        .select("*")
        .catch(() => []),
      tasksForUser(userId).catch(() => []),
      memberProjectIds.length > 0
        ? (projectDb("project_change_request_assignees as a")
            .join("project_change_requests as cr", "cr.id", "a.change_request_id")
            .whereIn("cr.project_id", memberProjectIds)
            .whereNotIn("cr.status", ["rejected", "draft"])
            .andWhere(function () {
              this.whereIn("a.user_id", userKeys);
              this.orWhereIn("a.employee_id", userKeys);
              if (fullName) {
                this.orWhereRaw("lower(trim(a.user_name)) = ?", [fullName]);
              }
            })
            .select(
              "cr.id",
              "cr.project_id",
              "cr.cr_number",
              "cr.title",
              "cr.planned_hours"
            )
            .orderBy("cr.cr_number", "asc")
            .catch(() => []))
        : Promise.resolve([]),
    ]);

    const crByProject = new Map<
      string,
      Array<{ id: string; crNumber: string; title: string; plannedHours: number }>
    >();
    const seenCr = new Set<string>();
    for (const c of assignedCrRows as any[]) {
      const cid = String(c.id);
      if (seenCr.has(cid)) continue;
      seenCr.add(cid);
      const pid = String(c.project_id);
      const list = crByProject.get(pid) ?? [];
      list.push({
        id: cid,
        crNumber: String(c.cr_number || ""),
        title: String(c.title || ""),
        plannedHours: Number(c.planned_hours ?? 0),
      });
      crByProject.set(pid, list);
    }

    const rows = (entries as Record<string, unknown>[]).map((e) => ({
      id: String(e.id),
      projectId: String(e.project_id),
      wbsItemId: e.wbs_item_id ? String(e.wbs_item_id) : null,
      changeRequestId: e.change_request_id ? String(e.change_request_id) : null,
      logDate: toDateInput(e.log_date as string),
      hours: Number(e.hours_logged ?? 0),
      activityType: e.activity_type ? String(e.activity_type) : "development",
      status: e.status ? String(e.status) : "draft",
      notes: e.notes ? String(e.notes) : null,
      extraHoursReason: e.extra_hours_reason ? String(e.extra_hours_reason) : null,
    }));

    const byDay: Record<string, number> = {};
    for (const day of days) byDay[day] = 0;
    for (const row of rows) if (row.logDate in byDay) byDay[row.logDate] += row.hours;

    return NextResponse.json({
      success: true,
      weekStart: days[0],
      days,
      projects: memberships.map((m) => {
        const allocPct = Number(m.allocation_percent ?? 100);
        const dailyAllocatedHours = Math.round((8 * (allocPct / 100)) * 100) / 100;
        const weeklyAllocatedHours = Math.round((40 * (allocPct / 100)) * 100) / 100;
        return {
          id: String(m.id),
          code: String(m.code),
          name: String(m.name),
          clientName: m.client_company_name ? String(m.client_company_name) : null,
          roleInProject: m.role_in_project ? String(m.role_in_project) : null,
          allocationPercent: allocPct,
          dailyAllocatedHours,
          weeklyAllocatedHours,
          plannedDays: m.planned_days != null ? Number(m.planned_days) : null,
          // Their own work packages on this project, so time lands on
          // something specific rather than on the project as a whole.
          tasks: tasks
            .filter((t) => t.projectCode === String(m.code))
            .map((t) => ({
              id: t.wbsItemId,
              code: t.wbsCode,
              name: t.wbsName,
              plannedHours: t.plannedHours != null ? Number(t.plannedHours) : null,
              loggedHours: t.loggedHours != null ? Number(t.loggedHours) : 0,
            })),
          changeRequests: crByProject.get(String(m.id)) ?? [],
        };
      }),
      entries: rows,
      totals: {
        byDay,
        week: Math.round(Object.values(byDay).reduce((a, b) => a + b, 0) * 100) / 100,
      },
      activityTypes: ACTIVITY_TYPES,
      /** Entries already approved are locked; the screen greys them out. */
      lockedStatuses: ["approved"],
    });
  } catch (err) {
    return serverError("myTimesheet.GET", err);
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;
    const userId = auth.session.userId;

    const parsed = await readJson(req);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body as Record<string, unknown>;

    const projectId = String(body.projectId ?? "").trim();
    const logDate = toDateInput(body.logDate as string);
    const hours = Number(body.hours ?? 0);

    const errors: string[] = [];
    if (!projectId) errors.push("Which project?");
    if (!logDate) errors.push("Which day?");
    if (!Number.isFinite(hours) || hours < 0 || hours > 24) {
      errors.push("Hours must be between 0 and 24.");
    }
    if (logDate && logDate > toISODate(new Date())) {
      errors.push("You cannot log time against a future date.");
    }
    if (errors.length > 0) return validationError(errors);

    // They must be on the project. This is the check that makes the
    // endpoint safe: without it, anybody could book time anywhere.
    const resolvedUser = await resolveUserIdentityKeys(userId);
    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const membership = await projectDb("project_team_members")
      .where("project_id", projectId)
      .andWhere(function () {
        this.whereIn("user_id", userKeys);
        this.orWhereIn("employee_id", userKeys);
        if (fullName) {
          this.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
        }
      })
      .andWhere(function () {
        this.where("is_active", true).orWhereNull("is_active");
      })
      .first();
    if (!membership) {
      return NextResponse.json(
        {
          success: false,
          error: "You are not allocated to that project, so you cannot book time to it.",
        },
        { status: 403 }
      );
    }

    await ensureChangeRequestSchema();

    const wbsItemId = String(body.wbsItemId ?? "").trim() || null;
    const changeRequestId = String(body.changeRequestId ?? "").trim() || null;
    const projectRow = await projectDb("projects")
      .where("id", projectId)
      .select("status")
      .first();
    if (!projectRow) {
      return validationError(["Project not found."]);
    }
    if (projectRow.status === "closed" || projectRow.status === "cancelled") {
      return NextResponse.json(
        {
          success: false,
          error: `Timesheet filling is disabled because this project is ${projectRow.status}.`,
        },
        { status: 422 }
      );
    }
    if (wbsItemId) {
      const belongs = await projectDb("wbs_items")
        .where({ id: wbsItemId, project_id: projectId })
        .first();
      if (!belongs) {
        return validationError(["That work package is not on that project."]);
      }
    }
    if (changeRequestId) {
      const cr = await projectDb("project_change_requests")
        .where({ id: changeRequestId, project_id: projectId })
        .first();
      if (!cr) {
        return validationError(["That change request is not on that project."]);
      }
      const crAssigned = await projectDb("project_change_request_assignees")
        .where("change_request_id", changeRequestId)
        .andWhere(function () {
          this.whereIn("user_id", userKeys);
          this.orWhereIn("employee_id", userKeys);
          if (fullName) {
            this.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .first();
      if (!crAssigned) {
        return NextResponse.json(
          { success: false, error: "You are not assigned to that change request." },
          { status: 403 }
        );
      }
    }

    const existing = await projectDb("project_timesheets")
      .where({ user_id: userId, project_id: projectId, log_date: logDate })
      .andWhere((qb) => {
        if (wbsItemId) qb.where("wbs_item_id", wbsItemId);
        else qb.whereNull("wbs_item_id");
      })
      .andWhere((qb) => {
        if (changeRequestId) qb.where("change_request_id", changeRequestId);
        else qb.whereNull("change_request_id");
      })
      .first<Record<string, unknown> | undefined>();

    // An approved entry is a financial record; amending it silently
    // would change a number somebody has already signed off.
    if (existing && String(existing.status) === "approved") {
      return NextResponse.json(
        {
          success: false,
          error:
            "That entry has been approved. Ask your project manager to reopen it before changing the hours.",
        },
        { status: 409 }
      );
    }

    // Zero hours means "I did not work on this" — remove the row rather
    // than leaving a 0 to reconcile later.
    if (hours === 0) {
      if (existing) await projectDb("project_timesheets").where("id", String(existing.id)).del();
      return NextResponse.json({ success: true, deleted: Boolean(existing) });
    }

    const now = new Date();
    const rawExtraReason =
      body.extraHoursReason !== undefined
        ? body.extraHoursReason
        : body.extra_hours_reason !== undefined
        ? body.extra_hours_reason
        : (existing?.extra_hours_reason ?? null);
    const extraHoursReason = rawExtraReason ? String(rawExtraReason).trim() : null;

    // Check daily allocation enforcement: implemented from 2026-11-25 onwards.
    // Previous submissions (< 2026-11-25) do not require justification.
    const allocPct = Number(membership.allocation_percent ?? 100);
    const dailyAllocatedHours = Math.round((8 * (allocPct / 100)) * 100) / 100;
    const isEffectiveDate = logDate >= "2026-11-25";

    if (isEffectiveDate && hours > dailyAllocatedHours && !extraHoursReason) {
      return NextResponse.json(
        {
          success: false,
          error: `You logged ${hours}h which exceeds your daily allocated ${dailyAllocatedHours}h/day. A one-liner justification is required for the extra hours.`,
        },
        { status: 422 }
      );
    }

    const values = {
      project_id: projectId,
      user_id: userId,
      user_name: auth.session.fullName ?? null,
      wbs_item_id: wbsItemId,
      change_request_id: changeRequestId,
      log_date: logDate,
      hours_logged: hours,
      activity_type: String(body.activityType ?? "development"),
      notes: String(body.notes ?? "").trim() || null,
      extra_hours_reason: extraHoursReason,
      status: String(body.submit === true ? "submitted" : existing?.status ?? "draft"),
      submitted_at: body.submit === true ? now : (existing?.submitted_at ?? null),
      updated_at: now,
    };

    const sendSubmissionNotice = async () => {
      try {
        const [pmMap, rmUserId] = await Promise.all([
          projectManagersByProject([projectId]),
          reportingManagerUserIdFor(userId),
        ]);
        const isSubmitterPm = pmMap.get(projectId)?.has(userId) ?? false;

        if (isSubmitterPm) {
          // PM self-approval is not allowed — route directly to their RM.
          // Weekly approval emails are sent by /api/cron/timesheet-approval-digest; keep immediate ping in-app only.
          if (rmUserId) {
            await notify({
              project: projectId,
              eventType: "manual_update",
              title: "PM timesheet awaiting RM approval",
              message: `${auth.session.fullName || "A Project Manager"} submitted ${hours}h for ${logDate}. Routed to you as their Reporting Manager.`,
              audience: [],
              extraRecipients: [rmUserId],
              actorUserId: userId,
              actionUrl: `/admin/timesheets?project=${projectId}`,
              dedupeKey: `timesheet_submit_rm:${projectId}:${userId}:${logDate}`,
              inAppOnly: true,
            });
          }
        } else {
          await notify({
            project: projectId,
            eventType: "manual_update",
            title: "Timesheet submitted for review",
            message: `${auth.session.fullName || "A team member"} submitted ${hours}h for ${logDate}.`,
            audience: ["pm"],
            extraRecipients: rmUserId ? [rmUserId] : [],
            actorUserId: userId,
            actionUrl: `/admin/timesheets?project=${projectId}`,
            dedupeKey: `timesheet_submit:${projectId}:${userId}:${logDate}`,
            inAppOnly: true,
          });
        }
      } catch {
        // Never fail timesheet save due to notification error
      }
    };

    if (existing) {
      const [updated] = await projectDb("project_timesheets")
        .where("id", String(existing.id))
        .update(values)
        .returning("*");

      if (body.submit === true) {
        void sendSubmissionNotice();
      }

      return NextResponse.json({ success: true, entry: updated });
    }

    const [created] = await projectDb("project_timesheets")
      .insert({ ...values, created_at: now })
      .returning("*");

    if (body.submit === true) {
      void sendSubmissionNotice();
    }

    return NextResponse.json({ success: true, entry: created }, { status: 201 });
  } catch (err) {
    return serverError("myTimesheet.POST", err);
  }
}
