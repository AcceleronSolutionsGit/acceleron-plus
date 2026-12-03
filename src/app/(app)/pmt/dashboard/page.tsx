import React from "react";
import { DashboardClient } from "./DashboardClient";
import { projectDb, itsmDb, identityDb } from "@/lib/db";
import { getProjects } from "@/lib/api";
import { getSession, projectsManagedBy, projectsAllocatedTo } from "@/lib/auth";
import { canSeeProjectFinancials, redactProjectFinancials } from "@/lib/permissions";
import { computeProjectHealth, computeIncompleteReasons } from "@/lib/project-health";
import { buildEmployeeResolver, effectiveAllocationPercent, todayIST } from "@/lib/allocations";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "PM Dashboard | PMT",
};

export default async function PMTDashboardPage() {
  const [fullProjects, session] = await Promise.all([getProjects(), getSession()]);
  const viewer = session ? { role: session.role, userId: session.userId } : null;

  const isAdmin = session?.role === "admin" || Boolean(session?.additionalRoles?.includes("admin"));
  const allProjects = fullProjects.filter((p) =>
    ["initiated", "planning", "active", "on_hold"].includes(String(p.status ?? "").toLowerCase())
  );

  // Money is per project: the named PM sees their own projects' budget
  // and burn, an admin sees all of them, everyone else sees none. The
  // budget is stripped from what reaches the browser, not just hidden.
  const isDmOrPm =
    session?.role === "pm" ||
    session?.roleCode === "delivery_manager" ||
    Boolean(session?.additionalRoleCodes?.some((c: string) => /delivery.?manager/i.test(c)));
  const [managed, allocated] = await Promise.all([
    projectsManagedBy(session?.userId, isDmOrPm),
    projectsAllocatedTo(session?.userId),
  ]);

  // Non-admins (PM, DM, members) see projects they manage OR are allocated to
  const targetProjects = isAdmin
    ? allProjects
    : allProjects.filter((p) => managed.has(p.id) || allocated.has(p.id));

  const financeIds = new Set(
    targetProjects.filter((p) => canSeeProjectFinancials(viewer, p, managed)).map((p) => p.id)
  );
  const projects = targetProjects.map((p) => (financeIds.has(p.id) ? p : redactProjectFinancials(p)));

  // Fetch all milestones for these projects
  const projectIds = projects.map(p => p.id);
  const milestones = projectIds.length > 0 
    ? await projectDb("milestones").whereIn("project_id", projectIds).orderBy("due_date", "asc")
    : [];

  // Fetch cost summaries (budget vs actual)
  let timesheetCostsWithRates: Array<{ project_id: string; cost: number | string }> = [];
  try {
    if (projectIds.length > 0) {
      timesheetCostsWithRates = await projectDb("project_timesheets")
        .join("project_team_members", function () {
          this.on("project_timesheets.project_id", "=", "project_team_members.project_id")
              .andOn("project_timesheets.user_id", "=", "project_team_members.user_id");
        })
        .leftJoin("employee_rate_bands", "project_team_members.rate_band_id", "employee_rate_bands.id")
        .where("project_timesheets.status", "approved")
        .whereIn("project_timesheets.project_id", projectIds)
        .select("project_timesheets.project_id")
        .select(
          projectDb.raw(
            "COALESCE(SUM(project_timesheets.hours_logged * (COALESCE(project_team_members.custom_daily_cost_inr, project_team_members.daily_cost_inr, employee_rate_bands.daily_cost_inr, 0) / 8.0)), 0) as cost"
          )
        )
        .groupBy("project_timesheets.project_id");
    }
  } catch (err) {
    console.error("[pmt.dashboard] Failed to aggregate timesheet costs:", err);
    timesheetCostsWithRates = [];
  }

  const costData = targetProjects.filter((p) => financeIds.has(p.id)).map(p => {
    const tsCost = timesheetCostsWithRates.find((c: any) => c.project_id === p.id);
    const actualCost = tsCost ? Number(tsCost.cost) : 0;
    const budget = p.budgetInr ? Number(p.budgetInr) : 0;
    return {
      projectId: p.id,
      code: p.code,
      name: p.name,
      budget,
      actualCost,
      consumedPercent: budget > 0 ? (actualCost / budget) * 100 : 0
    };
  });

  // ── New chart data ──────────────────────────────────────────────

  // 1. Phase distribution (pie chart)
  const PHASES = [
    "Discovery", "Design", "Build", "Execution",
    "Testing", "UAT", "Go-Live", "Hypercare",
    "Support", "Closure",
  ];
  const phaseCounts: Record<string, number> = {};
  for (const p of targetProjects) {
    const phase = p.currentPhase || "Discovery";
    phaseCounts[phase] = (phaseCounts[phase] || 0) + 1;
  }
  const knownPhaseSet = new Set(PHASES);
  const phaseDistribution = [
    ...PHASES.filter((ph) => (phaseCounts[ph] || 0) > 0).map((ph) => ({ name: ph, value: phaseCounts[ph] || 0 })),
    ...Object.entries(phaseCounts)
      .filter(([ph, cnt]) => !knownPhaseSet.has(ph) && cnt > 0)
      .map(([name, value]) => ({ name, value })),
  ];

  // 2. Ticket priority breakdown (bar chart)
  let ticketPriorityBreakdown: { name: string; value: number }[] = [];
  try {
    const rows = await itsmDb("tickets")
      .whereNotIn("status", ["closed", "resolved", "cancelled"])
      .select("priority")
      .count("* as count")
      .groupBy("priority");

    const priorityOrder: Record<string, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
    ticketPriorityBreakdown = rows
      .map((r: any) => ({
        name: (r.priority as string)?.charAt(0).toUpperCase() + (r.priority as string)?.slice(1),
        value: Number(r.count),
        _order: priorityOrder[r.priority as string] ?? 4,
      }))
      .sort((a: any, b: any) => a._order - b._order)
      .map(({ name, value }: any) => ({ name, value }));
  } catch {
    // ITSM database may not be available — that's fine
  }

  // 3. Monthly ticket trend (line chart — last 6 months)
  let monthlyTicketTrend: { month: string; created: number; resolved: number }[] = [];
  try {
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
    sixMonthsAgo.setDate(1);
    const isoStart = sixMonthsAgo.toISOString().slice(0, 10);

    const createdRows = await itsmDb("tickets")
      .where("created_at", ">=", isoStart)
      .select(itsmDb.raw("to_char(created_at, 'YYYY-MM') as month"))
      .count("* as count")
      .groupByRaw("to_char(created_at, 'YYYY-MM')")
      .orderBy("month");

    const resolvedRows = await itsmDb("tickets")
      .whereIn("status", ["resolved", "closed"])
      .where("updated_at", ">=", isoStart)
      .select(itsmDb.raw("to_char(updated_at, 'YYYY-MM') as month"))
      .count("* as count")
      .groupByRaw("to_char(updated_at, 'YYYY-MM')")
      .orderBy("month");

    // Build 6 months of data
    const months: string[] = [];
    const cursor = new Date(sixMonthsAgo);
    for (let i = 0; i < 6; i++) {
      months.push(
        cursor.toLocaleDateString("en-US", { month: "short", year: "2-digit" })
      );
      const key = cursor.toISOString().slice(0, 7);
      const created = createdRows.find((r: any) => r.month === key);
      const resolved = resolvedRows.find((r: any) => r.month === key);
      monthlyTicketTrend.push({
        month: cursor.toLocaleDateString("en-US", { month: "short", year: "2-digit" }),
        created: created ? Number((created as any).count) : 0,
        resolved: resolved ? Number((resolved as any).count) : 0,
      });
      cursor.setMonth(cursor.getMonth() + 1);
    }
  } catch {
    // ITSM database may not be available
  }

  // 4. Project status counts (for future use)
  const statusCounts: Record<string, number> = {};
  for (const p of allProjects) {
    statusCounts[p.status] = (statusCounts[p.status] || 0) + 1;
  }
  const projectStatusCounts = Object.entries(statusCounts).map(([name, value]) => ({
    name: name.charAt(0).toUpperCase() + name.slice(1).replace(/_/g, " "),
    value,
  }));

  // 5. Executive KPIs: Health, Group/Non-Group, Company Health, PM Health, AMS, Incomplete Info, Inactive Users
  const scopedFull = isAdmin
    ? fullProjects
    : fullProjects.filter((p) => managed.has(p.id) || allocated.has(p.id));
  const scopedIds = scopedFull.map((p) => p.id);

  const [teamStatsRows, invStatsRows, amsTicketRows] = scopedIds.length > 0
    ? await Promise.all([
        projectDb("project_team_members")
          .whereIn("project_id", scopedIds)
          .andWhere(function () {
            this.where("is_active", true).orWhereNull("is_active");
          })
          .select("project_id", "role_in_project", "allocation_percent")
          .catch(() => []),
        projectDb("project_invoices")
          .whereIn("project_id", scopedIds)
          .select("project_id")
          .count("id as cnt")
          .groupBy("project_id")
          .catch(() => []),
        itsmDb("tickets")
          .whereIn("project_id", scopedIds)
          .select("project_id")
          .count("id as cnt")
          .groupBy("project_id")
          .catch(() => []),
      ])
    : [[], [], []];

  const invMap = new Map<string, number>();
  for (const r of invStatsRows as any[]) invMap.set(String(r.project_id), Number(r.cnt ?? 0));
  const tktMap = new Map<string, number>();
  for (const r of amsTicketRows as any[]) tktMap.set(String(r.project_id), Number(r.cnt ?? 0));
  const tmMap = new Map<string, { nonPm: number; unsetAlloc: number }>();
  for (const r of teamStatsRows as any[]) {
    const pid = String(r.project_id);
    const roleStr = String(r.role_in_project ?? "").toLowerCase();
    const isPmRole = roleStr.includes("project manager") || roleStr === "pm";
    const cur = tmMap.get(pid) ?? { nonPm: 0, unsetAlloc: 0 };
    if (!isPmRole) cur.nonPm += 1;
    if (r.allocation_percent == null || Number(r.allocation_percent) <= 0) cur.unsetAlloc += 1;
    tmMap.set(pid, cur);
  }

  const healthCounts = { on_track: 0, delayed: 0, overdue: 0, closed: 0 };
  const classCounts = { group: 0, non_group: 0 };
  const companyHealthMap = new Map<string, { company: string; total: number; overdue: number; delayed: number; on_track: number; closed: number }>();
  const pmHealthMap = new Map<string, { pmKey: string; pmName: string; total: number; overdue: number; delayed: number; on_track: number; closed: number }>();
  let amsCount = 0;
  let amsTickets = 0;
  let amsBilling = 0;
  let incompleteCount = 0;

  for (const p of scopedFull) {
    const h = computeProjectHealth(p);
    if (h === "on_track" || h === "delayed" || h === "overdue" || h === "closed") {
      healthCounts[h] += 1;
    }
    if (p.classification === "group") classCounts.group += 1;
    else classCounts.non_group += 1;

    const comp = p.clientCompanyName || "Internal";
    const cEntry = companyHealthMap.get(comp) ?? { company: comp, total: 0, overdue: 0, delayed: 0, on_track: 0, closed: 0 };
    cEntry.total += 1;
    if (h === "on_track" || h === "delayed" || h === "overdue" || h === "closed") cEntry[h] += 1;
    companyHealthMap.set(comp, cEntry);

    const pmList = p.managers && p.managers.length > 0
      ? p.managers.map((m) => ({ pmKey: m.key, pmName: m.fullName }))
      : [{ pmKey: "none", pmName: p.projectManager?.fullName || "Unassigned" }];
    for (const pm of pmList) {
      const pEntry = pmHealthMap.get(pm.pmName) ?? { pmKey: pm.pmKey, pmName: pm.pmName, total: 0, overdue: 0, delayed: 0, on_track: 0, closed: 0 };
      pEntry.total += 1;
      if (h === "on_track" || h === "delayed" || h === "overdue" || h === "closed") pEntry[h] += 1;
      pmHealthMap.set(pm.pmName, pEntry);
    }

    if (p.isAms) {
      amsCount += 1;
      amsTickets += tktMap.get(p.id) ?? 0;
      amsBilling += Number(p.budgetInr ?? 0);
    }

    const tStats = tmMap.get(p.id) ?? { nonPm: 0, unsetAlloc: 0 };
    const inc = computeIncompleteReasons({
      budgetInr: p.budgetInr != null ? Number(p.budgetInr) : null,
      salesOrderNumber: p.zohoSalesOrderRef,
      targetMarginPercent: p.targetMarginPercent,
      targetCostInr: p.targetCostInr,
      nonPmMemberCount: tStats.nonPm,
      unsetAllocationCount: tStats.unsetAlloc,
      invoiceCount: invMap.get(p.id) ?? 0,
    });
    if (inc.length > 0) incompleteCount += 1;
  }

  // Inactive / never logged-in users & Resource Utilisation (Admin only)
  let inactiveUsers: Array<{ id: string; fullName: string; email: string; lastLoginAt: string | null }> = [];
  let underUtilisedResources: Array<{ employeeId: string; fullName: string; department: string | null; totalPercent: number }> = [];
  let fullyUtilisedResources: Array<{ employeeId: string; fullName: string; department: string | null; totalPercent: number }> = [];
  let overUtilisedResources: Array<{ employeeId: string; fullName: string; department: string | null; totalPercent: number }> = [];
  if (isAdmin) {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const [userRows, allUsers, empRows, allocRows] = await Promise.all([
      identityDb("users")
        .where("is_active", true)
        .andWhere(function () {
          this.whereNull("last_login_at").orWhere("last_login_at", "<", cutoff.toISOString());
        })
        .select("id", "full_name", "email", "last_login_at")
        .orderByRaw("last_login_at ASC NULLS FIRST")
        .limit(50)
        .catch(() => []),
      identityDb("users")
        .select("id", "darwinbox_ref", "email", "full_name")
        .catch(() => []),
      identityDb("employee_master")
        .where("is_active", true)
        .select("employee_id", "full_name", "company_email_id", "department")
        .catch(() => []),
      projectDb("project_team_members as m")
        .join("projects as p", "p.id", "m.project_id")
        .whereNull("p.scrapped_at")
        .andWhere(function () {
          this.whereNull("p.status").orWhereNotIn("p.status", ["closed", "cancelled", "scrapped"]);
        })
        .andWhere(function () {
          this.where("m.is_active", true).orWhereNull("m.is_active");
        })
        .select(
          "m.employee_id",
          "m.user_id",
          "m.user_name",
          "m.allocation_percent",
          "m.start_date",
          "m.end_date",
          "m.allocation_periods",
          "p.start_date as project_start_date",
          "p.planned_end_date as project_planned_end_date"
        )
        .catch(() => []),
    ]);

    inactiveUsers = (userRows as any[]).map((u) => ({
      id: String(u.id),
      fullName: String(u.full_name || "Unknown"),
      email: String(u.email || ""),
      lastLoginAt: u.last_login_at ? new Date(u.last_login_at).toISOString().slice(0, 10) : null,
    }));

    const todayStr = todayIST();
    const resolveEmployeeId = buildEmployeeResolver(
      empRows as any[],
      allUsers as any[],
      allocRows as any[]
    );
    const allocByEmp = new Map<string, number>();
    for (const a of allocRows as any[]) {
      const pct = effectiveAllocationPercent(a, { asOf: todayStr });
      if (pct === null) continue;
      const canonicalEmpId = resolveEmployeeId(a);
      if (!canonicalEmpId) continue;
      allocByEmp.set(canonicalEmpId, (allocByEmp.get(canonicalEmpId) ?? 0) + pct);
    }

    const allResourceUtil = (empRows as any[]).map((e) => {
      const empId = String(e.employee_id || "").trim();
      const name = String(e.full_name || "Unknown");
      const totalPercent = allocByEmp.get(empId) ?? 0;
      return {
        employeeId: empId,
        fullName: name,
        department: e.department ? String(e.department) : null,
        totalPercent: Math.round(totalPercent),
      };
    });

    underUtilisedResources = allResourceUtil
      .filter((r) => r.totalPercent < 100)
      .sort((a, b) => a.totalPercent - b.totalPercent || a.fullName.localeCompare(b.fullName));

    fullyUtilisedResources = allResourceUtil
      .filter((r) => r.totalPercent === 100)
      .sort((a, b) => a.fullName.localeCompare(b.fullName));

    overUtilisedResources = allResourceUtil
      .filter((r) => r.totalPercent > 100)
      .sort((a, b) => b.totalPercent - a.totalPercent || a.fullName.localeCompare(b.fullName));
  }

  const utilAsOfDate = todayIST();
  const executiveKpis = {
    healthCounts,
    classCounts,
    companyHealth: [...companyHealthMap.values()].sort((a, b) => b.overdue - a.overdue || b.total - a.total).slice(0, 10),
    pmHealth: [...pmHealthMap.values()].sort((a, b) => b.overdue - a.overdue || b.total - a.total).slice(0, 10),
    ams: { count: amsCount, tickets: amsTickets, billing: amsBilling },
    incompleteCount,
    inactiveUsers,
    utilAsOfDate,
    underUtilisedResources,
    fullyUtilisedResources,
    overUtilisedResources,
  };

  return (
    <DashboardClient
      projects={projects}
      milestones={milestones}
      costData={costData}
      financeScope={viewer?.role === "admin" ? "all" : "managed"}
      phaseDistribution={phaseDistribution}
      monthlyTicketTrend={monthlyTicketTrend}
      ticketPriorityBreakdown={ticketPriorityBreakdown}
      projectStatusCounts={projectStatusCounts}
      userRole={viewer?.role ?? "member"}
      executiveKpis={executiveKpis}
    />
  );
}
