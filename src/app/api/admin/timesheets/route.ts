// GET  /api/admin/timesheets  — Excel / CSV bulk export of timesheets
//
// Admins export all timesheets across the company.
// Reporting managers export only their direct reports' timesheets.
// Multi-sheet Excel (Detailed entries, By Project, By Employee, Overall Summary)
// or CSV export with auto-filters and status highlighting.

import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { projectDb, identityDb } from "@/lib/db";
import { requireSession, projectsStrictlyManagedBy, projectsAllocatedTo } from "@/lib/auth";
import { toDateInput } from "@/lib/dates";
import { directReportUserIds } from "@/lib/reportees";

export const runtime = "nodejs";

const NAVY   = "FF212F60";
const LIGHT  = "FFF5F6F8";
const GREEN  = "FFE8F5E9";
const AMBER  = "FFFFF8E1";
const RED    = "FFFFEBEE";
const BLUE   = "FFE3F2FD";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function titleCase(v: string | null | undefined): string {
  if (!v) return "";
  return v.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function fmtDate(v: unknown): string {
  if (!v) return "";
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-");
    return `${d}/${m}/${y}`;
  }
  try {
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
      return `${String(dt.getDate()).padStart(2, "0")}/${String(dt.getMonth() + 1).padStart(2, "0")}/${dt.getFullYear()}`;
    }
  } catch { /* ignore */ }
  return s;
}

function rowFill(status: string): string | null {
  switch (status) {
    case "approved": return GREEN;
    case "rejected": return RED;
    case "submitted": return BLUE;
    case "draft": return AMBER;
    default: return null;
  }
}

function escapeCsv(val: unknown): string {
  if (val === null || val === undefined) return '""';
  const str = String(val).replace(/"/g, '""');
  return `"${str}"`;
}

export async function GET(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;
    const isAdmin =
      auth.session.role === "admin" ||
      Boolean(auth.session.additionalRoles?.includes("admin"));
    const userId = auth.session.userId;

    const url = new URL(req.url);
    const statusFilter = url.searchParams.get("status") || "";
    const projectFilter = url.searchParams.get("project") || "";
    const userFilter = url.searchParams.get("user") || url.searchParams.get("userId") || "";
    const fromDate = url.searchParams.get("from") || "";
    const toDate = url.searchParams.get("to") || "";
    const scope = url.searchParams.get("scope") || "all";
    const isPmScope = scope === "pm";
    const format = (url.searchParams.get("format") || "xlsx").toLowerCase();

    // Resolve which user IDs and projects this caller may see.
    // Admins: everyone (unless scope=pm). Managers & PMs: direct reports OR their managed/allocated projects.
    const [managedSet, allocatedSet, reportees] = await Promise.all([
      projectsStrictlyManagedBy(userId),
      projectsAllocatedTo(userId),
      isAdmin ? Promise.resolve([] as string[]) : directReportUserIds(userId),
    ]);
    const pmProjectIds = Array.from(new Set([...managedSet, ...allocatedSet]));
    const allowedUserIds: string[] | null = isAdmin ? null : reportees;

    if (isPmScope && pmProjectIds.length === 0) {
      return NextResponse.json(
        { error: "You have no managed or allocated projects to export." },
        { status: 403 }
      );
    }
    if (!isAdmin && reportees.length === 0 && pmProjectIds.length === 0) {
      return NextResponse.json(
        { error: "You have no direct reports or allocated projects to export." },
        { status: 403 }
      );
    }

    let query = projectDb("project_timesheets as ts")
      .join("projects as p", "p.id", "ts.project_id")
      .select(
        "ts.id",
        "ts.project_id",
        "ts.user_id",
        "ts.user_name",
        "p.code as project_code",
        "p.name as project_name",
        "p.client_company_name as client_name",
        "ts.log_date",
        "ts.hours_logged",
        "ts.activity_type",
        "ts.notes",
        "ts.status",
        "ts.submitted_at",
        "ts.reviewed_at",
        "ts.reviewed_by_user_id",
        "ts.rejection_reason"
      )
      .orderBy([{ column: "ts.log_date", order: "asc" }, { column: "ts.user_name", order: "asc" }]);

    if (isPmScope) {
      query = query.whereIn("ts.project_id", pmProjectIds);
      if (userFilter) query = query.where("ts.user_id", userFilter);
    } else if (!isAdmin) {
      query = query.where((q) => {
        let applied = false;
        if (allowedUserIds && allowedUserIds.length > 0) {
          if (userFilter) {
            if (allowedUserIds.includes(userFilter)) {
              q.where("ts.user_id", userFilter);
              applied = true;
            }
          } else {
            q.whereIn("ts.user_id", allowedUserIds);
            applied = true;
          }
        }
        if (pmProjectIds.length > 0) {
          if (projectFilter) {
            if (pmProjectIds.includes(projectFilter)) {
              if (applied) q.orWhere("ts.project_id", projectFilter);
              else { q.where("ts.project_id", projectFilter); applied = true; }
            }
          } else {
            if (applied) q.orWhereIn("ts.project_id", pmProjectIds);
            else { q.whereIn("ts.project_id", pmProjectIds); applied = true; }
          }
        }
      });
    } else if (userFilter) {
      query = query.where("ts.user_id", userFilter);
    }

    if (statusFilter && statusFilter !== "all") {
      if (statusFilter === "submitted" || statusFilter === "pending") {
        query = query.whereIn("ts.status", ["submitted", "pending"]);
      } else {
        query = query.where("ts.status", statusFilter);
      }
    }
    if (projectFilter) query = query.where("ts.project_id", projectFilter);
    if (fromDate) query = query.where("ts.log_date", ">=", fromDate);
    if (toDate) query = query.where("ts.log_date", "<=", toDate);

    const rows = (await query.catch(() => [])) as Record<string, unknown>[];

    // User details lookup (employee_id, email, full_name)
    const userIds = [...new Set(rows.map((r) => String(r.user_id ?? "")).filter(Boolean))];
    const reviewerIds = [...new Set(rows.map((r) => String(r.reviewed_by_user_id ?? "")).filter(Boolean))];
    const allUserIds = [...new Set([...userIds, ...reviewerIds])];

    const userMap = new Map<string, { email: string; fullName: string; employeeId: string }>();
    if (allUserIds.length > 0) {
      const users = (await identityDb("users")
        .whereIn("id", allUserIds)
        .select("id", "email", "full_name", "darwinbox_ref")
        .catch(() => [])) as Record<string, unknown>[];

      const emails = users.map((u) => String(u.email ?? "").toLowerCase()).filter(Boolean);
      const employees = emails.length > 0 ? ((await identityDb("employee_master")
        .whereRaw("lower(company_email_id) = ANY(?)", [emails])
        .select("company_email_id", "employee_id")
        .catch(() => [])) as Record<string, unknown>[]) : [];

      const empByEmail = new Map<string, string>();
      for (const e of employees) {
        empByEmail.set(String(e.company_email_id ?? "").toLowerCase(), String(e.employee_id ?? ""));
      }

      for (const u of users) {
        const email = String(u.email ?? "");
        const empId = empByEmail.get(email.toLowerCase()) || String(u.darwinbox_ref ?? "");
        userMap.set(String(u.id), {
          email,
          fullName: String(u.full_name ?? ""),
          employeeId: empId,
        });
      }
    }

    // ── CSV Format ─────────────────────────────────────────────────
    if (format === "csv") {
      const headers = [
        "Employee ID",
        "Employee Name",
        "Employee Email",
        "Project Code",
        "Project Name",
        "Client Name",
        "Log Date",
        "Day",
        "Hours Logged",
        "Activity Type",
        "Status",
        "Notes",
        "Submitted At",
        "Reviewed By",
        "Reviewed At",
        "Rejection Reason",
      ];

      const csvLines: string[] = [headers.join(",")];

      for (const r of rows) {
        const uInfo = userMap.get(String(r.user_id ?? "")) || { email: "", fullName: "", employeeId: "" };
        const reviewer = userMap.get(String(r.reviewed_by_user_id ?? ""));
        const logDateStr = toDateInput(r.log_date as string);
        let dayName = "";
        try {
          const [y, mo, d] = logDateStr.split("-").map(Number);
          const dt = new Date(y, mo - 1, d);
          dayName = DAY_NAMES[dt.getDay()];
        } catch { /* ignore */ }

        const submittedAt = r.submitted_at ? new Date(String(r.submitted_at)).toISOString() : "";
        const reviewedAt = r.reviewed_at ? new Date(String(r.reviewed_at)).toISOString() : "";

        const line = [
          escapeCsv(uInfo.employeeId),
          escapeCsv(r.user_name || uInfo.fullName),
          escapeCsv(uInfo.email),
          escapeCsv(r.project_code),
          escapeCsv(r.project_name),
          escapeCsv(r.client_name ?? ""),
          escapeCsv(fmtDate(logDateStr)),
          escapeCsv(dayName),
          Number(r.hours_logged ?? 0).toFixed(2),
          escapeCsv(titleCase(String(r.activity_type ?? ""))),
          escapeCsv(titleCase(String(r.status ?? "draft"))),
          escapeCsv(r.notes ?? ""),
          escapeCsv(submittedAt),
          escapeCsv(reviewer?.fullName ?? ""),
          escapeCsv(reviewedAt),
          escapeCsv(r.rejection_reason ?? ""),
        ].join(",");

        csvLines.push(line);
      }

      const csvContent = csvLines.join("\r\n");
      const filename = `timesheets_${new Date().toISOString().slice(0, 10)}.csv`;

      return new NextResponse(csvContent, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }

    // ── Excel (.xlsx) Format ───────────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Acceleron Plus";
    wb.created = new Date();

    // ── Sheet 1: Detailed Timesheet Entries ────────────────────────
    const ws = wb.addWorksheet("Timesheets");

    ws.columns = [
      { header: "Employee ID",     key: "emp_id",      width: 14 },
      { header: "Employee Name",   key: "user_name",   width: 26 },
      { header: "Email",           key: "email",       width: 28 },
      { header: "Project Code",    key: "proj_code",   width: 14 },
      { header: "Project Name",    key: "proj_name",   width: 36 },
      { header: "Client Name",     key: "client_name", width: 24 },
      { header: "Log Date",        key: "log_date",    width: 14 },
      { header: "Day",             key: "day",         width: 8  },
      { header: "Hours",           key: "hours",       width: 12 },
      { header: "Activity Type",   key: "activity",    width: 18 },
      { header: "Status",          key: "status",      width: 14 },
      { header: "Notes",           key: "notes",       width: 40 },
      { header: "Submitted At",    key: "submitted_at",width: 20 },
      { header: "Reviewed By",     key: "reviewed_by", width: 24 },
      { header: "Reviewed At",     key: "reviewed_at", width: 20 },
      { header: "Rejection Reason",key: "rejection",   width: 36 },
    ];

    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11, name: "Calibri" };
    headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    headerRow.alignment = { vertical: "middle", horizontal: "center" };
    headerRow.height = 24;
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: "A1", to: "P1" };

    let rowIdx = 2;
    for (const r of rows) {
      const uInfo = userMap.get(String(r.user_id ?? "")) || { email: "", fullName: "", employeeId: "" };
      const reviewer = userMap.get(String(r.reviewed_by_user_id ?? ""));
      const logDateStr = toDateInput(r.log_date as string);
      let dayName = "";
      try {
        const [y, mo, d] = logDateStr.split("-").map(Number);
        const dt = new Date(y, mo - 1, d);
        dayName = DAY_NAMES[dt.getDay()];
      } catch { /* ignore */ }

      const status = String(r.status ?? "draft");
      const submittedAt = r.submitted_at
        ? new Date(String(r.submitted_at)).toLocaleString("en-IN")
        : "";
      const reviewedAt = r.reviewed_at
        ? new Date(String(r.reviewed_at)).toLocaleString("en-IN")
        : "";

      const dataRow = ws.addRow({
        emp_id:       uInfo.employeeId,
        user_name:    r.user_name ? String(r.user_name) : uInfo.fullName,
        email:        uInfo.email,
        proj_code:    String(r.project_code),
        proj_name:    String(r.project_name),
        client_name:  r.client_name ? String(r.client_name) : "",
        log_date:     fmtDate(logDateStr),
        day:          dayName,
        hours:        Number(r.hours_logged ?? 0),
        activity:     titleCase(String(r.activity_type ?? "")),
        status:       titleCase(status),
        notes:        r.notes ? String(r.notes) : "",
        submitted_at: submittedAt,
        reviewed_by:  reviewer?.fullName ?? "",
        reviewed_at:  reviewedAt,
        rejection:    r.rejection_reason ? String(r.rejection_reason) : "",
      });

      const fill = rowFill(status);
      if (fill) {
        dataRow.eachCell({ includeEmpty: false }, (cell) => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
        });
      } else if (rowIdx % 2 === 0) {
        dataRow.eachCell({ includeEmpty: true }, (cell) => {
          cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: LIGHT } };
        });
      }

      dataRow.getCell("hours").alignment = { horizontal: "right" };
      dataRow.getCell("hours").numFmt = '0.00" h"';
      rowIdx++;
    }

    // ── Project metadata & team allocation details for Excel sheets ─
    const rowProjectIds = [...new Set(rows.map((r) => String(r.project_id ?? "")).filter(Boolean))];
    const scopedPmProjectIds = projectFilter
      ? pmProjectIds.filter((id) => id === projectFilter)
      : pmProjectIds;
    const allMetaProjectIds = Array.from(
      new Set([...rowProjectIds, ...scopedPmProjectIds])
    );

    interface ProjectMetaInfo {
      id: string;
      code: string;
      name: string;
      client: string;
      status: string;
      startDate: string;
      plannedEndDate: string;
      teamSize: number;
      myRole: string;
      myAllocationPercent: number | null;
    }
    const projectMetaMap = new Map<string, ProjectMetaInfo>();

    if (allMetaProjectIds.length > 0) {
      const [projRows, teamRows, selfUser] = await Promise.all([
        projectDb("projects")
          .whereIn("id", allMetaProjectIds)
          .whereNull("scrapped_at")
          .select("id", "code", "name", "client_company_name", "status", "start_date", "planned_end_date")
          .catch(() => [] as Record<string, unknown>[]),
        projectDb("project_team_members")
          .whereIn("project_id", allMetaProjectIds)
          .andWhere(function () {
            this.where("is_active", true).orWhereNull("is_active");
          })
          .select("project_id", "user_id", "employee_id", "user_name", "role_in_project", "allocation_percent")
          .catch(() => [] as Record<string, unknown>[]),
        identityDb("users")
          .where("id", userId)
          .select("id", "darwinbox_ref", "full_name")
          .first()
          .catch(() => null as Record<string, unknown> | null),
      ]);

      const selfKeys = new Set<string>([userId]);
      if (selfUser?.darwinbox_ref) selfKeys.add(String(selfUser.darwinbox_ref).trim());
      const selfNameLower = String(selfUser?.full_name || auth.session.fullName || "").trim().toLowerCase();

      const teamCountByProj = new Map<string, number>();
      const selfMemberByProj = new Map<string, { role: string; alloc: number | null }>();

      for (const tm of teamRows) {
        const pid = String(tm.project_id ?? "");
        if (!pid) continue;
        teamCountByProj.set(pid, (teamCountByProj.get(pid) ?? 0) + 1);

        const uid = tm.user_id ? String(tm.user_id).trim() : "";
        const eid = tm.employee_id ? String(tm.employee_id).trim() : "";
        const uname = tm.user_name ? String(tm.user_name).trim().toLowerCase() : "";
        if (selfKeys.has(uid) || (eid && selfKeys.has(eid)) || (selfNameLower && uname === selfNameLower)) {
          selfMemberByProj.set(pid, {
            role: tm.role_in_project ? String(tm.role_in_project) : managedSet.has(pid) ? "PM" : "Member",
            alloc: tm.allocation_percent != null ? Number(tm.allocation_percent) : null,
          });
        }
      }

      for (const pr of projRows) {
        const pid = String(pr.id);
        const selfMem = selfMemberByProj.get(pid);
        projectMetaMap.set(pid, {
          id: pid,
          code: String(pr.code ?? ""),
          name: String(pr.name ?? ""),
          client: pr.client_company_name ? String(pr.client_company_name) : "",
          status: titleCase(String(pr.status ?? "")),
          startDate: fmtDate(toDateInput(pr.start_date as string)),
          plannedEndDate: fmtDate(toDateInput(pr.planned_end_date as string)),
          teamSize: teamCountByProj.get(pid) ?? 0,
          myRole: selfMem?.role || (managedSet.has(pid) ? "PM" : "Allocated"),
          myAllocationPercent: selfMem?.alloc ?? null,
        });
      }
    }

    // ── Sheet 2: Summary By Project ────────────────────────────────
    const wsProject = wb.addWorksheet("By Project");
    wsProject.columns = [
      { header: "Project Code",     key: "code",           width: 16 },
      { header: "Project Name",     key: "name",           width: 36 },
      { header: "Client",           key: "client",         width: 24 },
      { header: "Status",           key: "status",         width: 14 },
      { header: "Start Date",       key: "start_date",     width: 14 },
      { header: "Planned End Date", key: "end_date",       width: 16 },
      { header: "Team Size",        key: "team_size",      width: 12 },
      { header: "Total Entries",    key: "entries",        width: 14 },
      { header: "Total Hours",      key: "total_hours",    width: 16 },
      { header: "Approved Hours",   key: "approved_hours", width: 16 },
      { header: "Pending Hours",    key: "pending_hours",  width: 16 },
      { header: "Rejected Hours",   key: "rejected_hours", width: 16 },
      { header: "Contributors",     key: "contributors",   width: 14 },
    ];
    const ph = wsProject.getRow(1);
    ph.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    ph.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    ph.height = 24;
    wsProject.views = [{ state: "frozen", ySplit: 1 }];

    const projStats = new Map<string, {
      id: string;
      code: string;
      name: string;
      entries: number;
      totalHours: number;
      approvedHours: number;
      pendingHours: number;
      rejectedHours: number;
      users: Set<string>;
    }>();

    // Seed PM's own allocated/managed projects so they appear even with 0 logged entries
    if (!isAdmin || isPmScope) {
      for (const pid of scopedPmProjectIds) {
        const meta = projectMetaMap.get(pid);
        if (!meta) continue;
        projStats.set(pid, {
          id: pid,
          code: meta.code,
          name: meta.name,
          entries: 0,
          totalHours: 0,
          approvedHours: 0,
          pendingHours: 0,
          rejectedHours: 0,
          users: new Set<string>(),
        });
      }
    }

    for (const r of rows) {
      const pid = String(r.project_id ?? r.project_code);
      const curr = projStats.get(pid) || {
        id: pid,
        code: String(r.project_code),
        name: String(r.project_name),
        entries: 0,
        totalHours: 0,
        approvedHours: 0,
        pendingHours: 0,
        rejectedHours: 0,
        users: new Set<string>(),
      };
      const hrs = Number(r.hours_logged ?? 0);
      curr.entries++;
      curr.totalHours += hrs;
      if (r.status === "approved") curr.approvedHours += hrs;
      if (r.status === "submitted" || r.status === "pending") curr.pendingHours += hrs;
      if (r.status === "rejected") curr.rejectedHours += hrs;
      if (r.user_id) curr.users.add(String(r.user_id));
      projStats.set(pid, curr);
    }

    const sortedProjStats = [...projStats.values()].sort((a, b) => a.code.localeCompare(b.code));
    for (const p of sortedProjStats) {
      const meta = projectMetaMap.get(p.id);
      const pr = wsProject.addRow({
        code:           p.code,
        name:           p.name,
        client:         meta?.client ?? "",
        status:         meta?.status ?? "",
        start_date:     meta?.startDate ?? "",
        end_date:       meta?.plannedEndDate ?? "",
        team_size:      meta?.teamSize ?? 0,
        entries:        p.entries,
        total_hours:    Number(p.totalHours.toFixed(2)),
        approved_hours: Number(p.approvedHours.toFixed(2)),
        pending_hours:  Number(p.pendingHours.toFixed(2)),
        rejected_hours: Number(p.rejectedHours.toFixed(2)),
        contributors:   p.users.size,
      });
      pr.getCell("total_hours").numFmt = '0.00" h"';
      pr.getCell("approved_hours").numFmt = '0.00" h"';
      pr.getCell("pending_hours").numFmt = '0.00" h"';
      pr.getCell("rejected_hours").numFmt = '0.00" h"';
    }

    // ── Sheet 2b: My Allocated Projects (for PMs / allocated managers) ─
    if (scopedPmProjectIds.length > 0) {
      const wsMyProj = wb.addWorksheet("My Allocated Projects");
      wsMyProj.columns = [
        { header: "Project Code",      key: "code",           width: 16 },
        { header: "Project Name",      key: "name",           width: 36 },
        { header: "Client",            key: "client",         width: 24 },
        { header: "Status",            key: "status",         width: 14 },
        { header: "Start Date",        key: "start_date",     width: 14 },
        { header: "Planned End Date",  key: "end_date",       width: 16 },
        { header: "Your Role",         key: "my_role",        width: 18 },
        { header: "Your Allocation %", key: "my_alloc",       width: 18 },
        { header: "Team Size",         key: "team_size",      width: 12 },
        { header: "Logged Entries",    key: "entries",        width: 14 },
        { header: "Total Hours",       key: "total_hours",    width: 16 },
        { header: "Approved Hours",    key: "approved_hours", width: 16 },
        { header: "Pending Hours",     key: "pending_hours",  width: 16 },
        { header: "Rejected Hours",    key: "rejected_hours", width: 16 },
        { header: "Contributors",      key: "contributors",   width: 14 },
      ];
      const mph = wsMyProj.getRow(1);
      mph.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      mph.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
      mph.height = 24;
      wsMyProj.views = [{ state: "frozen", ySplit: 1 }];

      const myProjList = scopedPmProjectIds
        .map((pid) => projectMetaMap.get(pid))
        .filter((m): m is ProjectMetaInfo => Boolean(m))
        .sort((a, b) => a.code.localeCompare(b.code));

      for (const meta of myProjList) {
        const st = projStats.get(meta.id);
        const mr = wsMyProj.addRow({
          code:           meta.code,
          name:           meta.name,
          client:         meta.client,
          status:         meta.status,
          start_date:     meta.startDate,
          end_date:       meta.plannedEndDate,
          my_role:        meta.myRole,
          my_alloc:       meta.myAllocationPercent != null ? `${meta.myAllocationPercent}%` : "—",
          team_size:      meta.teamSize,
          entries:        st?.entries ?? 0,
          total_hours:    Number((st?.totalHours ?? 0).toFixed(2)),
          approved_hours: Number((st?.approvedHours ?? 0).toFixed(2)),
          pending_hours:  Number((st?.pendingHours ?? 0).toFixed(2)),
          rejected_hours: Number((st?.rejectedHours ?? 0).toFixed(2)),
          contributors:   st?.users.size ?? 0,
        });
        mr.getCell("total_hours").numFmt = '0.00" h"';
        mr.getCell("approved_hours").numFmt = '0.00" h"';
        mr.getCell("pending_hours").numFmt = '0.00" h"';
        mr.getCell("rejected_hours").numFmt = '0.00" h"';
      }
    }

    // ── Sheet 3: Summary By Employee ───────────────────────────────
    const wsEmp = wb.addWorksheet("By Employee");
    wsEmp.columns = [
      { header: "Employee ID",     key: "emp_id",         width: 14 },
      { header: "Employee Name",   key: "name",           width: 28 },
      { header: "Email",           key: "email",          width: 30 },
      { header: "Total Entries",   key: "entries",        width: 14 },
      { header: "Total Hours",     key: "total_hours",    width: 16 },
      { header: "Approved Hours",  key: "approved_hours", width: 16 },
      { header: "Pending Hours",   key: "pending_hours",  width: 16 },
      { header: "Projects Count",  key: "projects",       width: 16 },
    ];
    const eh = wsEmp.getRow(1);
    eh.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    eh.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    eh.height = 24;
    wsEmp.views = [{ state: "frozen", ySplit: 1 }];

    const empStats = new Map<string, {
      empId: string;
      name: string;
      email: string;
      entries: number;
      totalHours: number;
      approvedHours: number;
      pendingHours: number;
      projects: Set<string>;
    }>();

    for (const r of rows) {
      const uid = String(r.user_id ?? "");
      const uInfo = userMap.get(uid) || { email: "", fullName: "", employeeId: "" };
      const uname = String(r.user_name || uInfo.fullName || "Unknown");
      const curr = empStats.get(uid) || {
        empId: uInfo.employeeId,
        name: uname,
        email: uInfo.email,
        entries: 0,
        totalHours: 0,
        approvedHours: 0,
        pendingHours: 0,
        projects: new Set<string>(),
      };
      const hrs = Number(r.hours_logged ?? 0);
      curr.entries++;
      curr.totalHours += hrs;
      if (r.status === "approved") curr.approvedHours += hrs;
      if (r.status === "submitted") curr.pendingHours += hrs;
      if (r.project_code) curr.projects.add(String(r.project_code));
      empStats.set(uid, curr);
    }

    for (const e of empStats.values()) {
      const er = wsEmp.addRow({
        emp_id:         e.empId,
        name:           e.name,
        email:          e.email,
        entries:        e.entries,
        total_hours:    Number(e.totalHours.toFixed(2)),
        approved_hours: Number(e.approvedHours.toFixed(2)),
        pending_hours:  Number(e.pendingHours.toFixed(2)),
        projects:       e.projects.size,
      });
      er.getCell("total_hours").numFmt = '0.00" h"';
      er.getCell("approved_hours").numFmt = '0.00" h"';
      er.getCell("pending_hours").numFmt = '0.00" h"';
    }

    // ── Sheet 4: Executive Summary ─────────────────────────────────
    const summary = wb.addWorksheet("Summary");
    summary.columns = [
      { header: "Metric",  key: "metric",  width: 32 },
      { header: "Value",   key: "value",   width: 24 },
    ];
    const totalHours = rows.reduce((s, r) => s + Number(r.hours_logged ?? 0), 0);
    const byStatus = rows.reduce<Record<string, number>>((acc, r) => {
      const s = String(r.status ?? "draft");
      acc[s] = (acc[s] ?? 0) + 1;
      return acc;
    }, {});

    const summaryRows: [string, string | number][] = [
      ["Total Timesheet Entries", rows.length],
      ["Total Hours Logged", `${totalHours.toFixed(2)} hrs`],
      ["Draft Entries", byStatus["draft"] ?? 0],
      ["Submitted (Pending Approval)", byStatus["submitted"] ?? 0],
      ["Approved Entries", byStatus["approved"] ?? 0],
      ["Rejected Entries", byStatus["rejected"] ?? 0],
      ["Total Projects Involved", projStats.size],
      ...(scopedPmProjectIds.length > 0
        ? [["Your Allocated / Managed Projects", scopedPmProjectIds.length] as [string, string | number]]
        : []),
      ["Total Employees Contributing", empStats.size],
      ["Date Range Filter", fromDate || toDate ? `${fromDate || "Start"} to ${toDate || "End"}` : "All Time"],
      ["Status Filter", statusFilter || "All"],
      ["Export Generated At", new Date().toLocaleString("en-IN")],
      [
        "Export Generated By",
        `${auth.session.fullName || "User"} (${isAdmin ? "Admin" : managedSet.size > 0 || allocatedSet.size > 0 ? "Project Manager" : "Reporting Manager"})`,
      ],
    ];
    summaryRows.forEach(([metric, value]) => summary.addRow({ metric, value }));
    const sh = summary.getRow(1);
    sh.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
    sh.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    sh.height = 24;
    summary.getColumn("metric").font = { bold: true };

    const buffer = await wb.xlsx.writeBuffer();
    const filename = `timesheets_${new Date().toISOString().slice(0, 10)}.xlsx`;

    return new NextResponse(Buffer.from(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    console.error("admin.timesheets.export", err);
    return NextResponse.json({ error: "Export failed." }, { status: 500 });
  }
}
