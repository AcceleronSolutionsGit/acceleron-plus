import React from "react";
import { redirect } from "next/navigation";
import { getProjects } from "@/lib/api";
import { getSession, projectsStrictlyManagedBy } from "@/lib/auth";
import { canSeeProjectFinancials, redactProjectFinancials } from "@/lib/permissions";
import { computeProjectHealth, computeIncompleteReasons, type ProjectHealth } from "@/lib/project-health";
import { directReportUserIds, projectManagersByProject } from "@/lib/reportees";
import { buildEmployeeResolver, effectiveAllocationPercent, todayIST } from "@/lib/allocations";
import { identityDb, itsmDb, projectDb } from "@/lib/db";
import { toDateInput } from "@/lib/dates";
import { PmDashboardClient } from "./PmDashboardClient";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "PM Dashboard | PMT",
};

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function PmDashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ pm?: string }>;
}) {
  const [session, resolvedParams, fullProjects] = await Promise.all([
    getSession(),
    searchParams,
    getProjects(),
  ]);

  if (!session) redirect("/login");
  if (session.role === "client") redirect("/portal");

  const isAdmin =
    session.role === "admin" || Boolean(session.additionalRoles?.includes("admin"));
  const isDmOrPm =
    session.role === "pm" ||
    session.roleCode === "delivery_manager" ||
    Boolean(session.additionalRoleCodes?.some((c: string) => /delivery.?manager/i.test(c)));

  const requestedPmId =
    isAdmin && resolvedParams.pm && resolvedParams.pm.trim()
      ? resolvedParams.pm.trim()
      : null;

  // Build PM selector options for Admins
  const pmOptionMap = new Map<string, { userId: string; fullName: string; projectCount: number }>();
  if (isAdmin) {
    for (const p of fullProjects) {
      const seenForProj = new Set<string>();
      const refs = p.managers && p.managers.length > 0
        ? p.managers
        : p.projectManager
        ? [{ userId: p.projectManager.id, fullName: p.projectManager.fullName }]
        : [];
      for (const m of refs) {
        if (!m.userId || seenForProj.has(m.userId)) continue;
        seenForProj.add(m.userId);
        const cur = pmOptionMap.get(m.userId) ?? {
          userId: m.userId,
          fullName: m.fullName || "Project Manager",
          projectCount: 0,
        };
        cur.projectCount += 1;
        pmOptionMap.set(m.userId, cur);
      }
    }
  }

  const targetPmUserId = requestedPmId ?? session.userId;
  const [ownManagedSet, selectedPmManagedSet] = await Promise.all([
    projectsStrictlyManagedBy(session.userId),
    requestedPmId
      ? projectsStrictlyManagedBy(requestedPmId)
      : Promise.resolve<Set<string> | null>(null),
  ]);

  // Scope projects:
  // - Admin inspecting a specific PM -> projects strictly managed by that PM
  // - Admin with no PM filter -> their own managed projects if any, else all live projects
  // - PM / DM / member managing projects -> projects strictly managed by them
  const activeManagedSet = selectedPmManagedSet ?? ownManagedSet;
  const showingAllForAdmin = isAdmin && !requestedPmId && ownManagedSet.size === 0;

  const scopedProjectsRaw = showingAllForAdmin
    ? fullProjects
    : fullProjects.filter((p) => activeManagedSet.has(p.id));

  const viewer = { role: session.role, additionalRoles: session.additionalRoles, userId: session.userId };
  const financeIds = new Set(
    scopedProjectsRaw
      .filter((p) => canSeeProjectFinancials(viewer, p, ownManagedSet))
      .map((p) => p.id)
  );
  const scopedProjects = scopedProjectsRaw.map((p) =>
    financeIds.has(p.id) ? p : redactProjectFinancials(p)
  );

  const projectIds = scopedProjects.map((p) => p.id);
  const projectCodes = scopedProjects.map((p) => p.code).filter(Boolean);
  const todayStr = todayIST();

  // Parallel operational queries for the managed projects
  const [
    milestoneRows,
    wbsRows,
    riskRows,
    ticketRows,
    teamRows,
    invoiceRows,
    pendingTsRows,
    tsCostRows,
    directReports,
    allUsers,
    empRows,
    allAllocRows,
  ] = await Promise.all([
    projectIds.length > 0
      ? projectDb("milestones")
          .whereIn("project_id", projectIds)
          .orderBy("due_date", "asc")
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("wbs_items")
          .whereIn("project_id", projectIds)
          .select("id", "project_id", "status", "progress_percent")
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("risks")
          .whereIn("project_id", projectIds)
          .whereNotIn("status", ["closed", "mitigated", "resolved"])
          .orderBy("created_at", "desc")
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? itsmDb("tickets")
          .where(function () {
            this.whereIn("project_id", projectIds);
            if (projectCodes.length > 0) this.orWhereIn("project_code", projectCodes);
          })
          .whereNotIn("status", ["closed", "resolved", "cancelled"])
          .select("id", "ticket_number", "subject", "priority", "status", "project_id", "project_code", "created_at")
          .orderBy("created_at", "desc")
          .limit(40)
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("project_team_members")
          .whereIn("project_id", projectIds)
          .andWhere(function () {
            this.where("is_active", true).orWhereNull("is_active");
          })
          .select(
            "id",
            "project_id",
            "user_id",
            "employee_id",
            "user_name",
            "role_in_project",
            "allocation_percent",
            "start_date",
            "end_date",
            "allocation_periods"
          )
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("project_invoices")
          .whereIn("project_id", projectIds)
          .select("project_id")
          .count("id as cnt")
          .groupBy("project_id")
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("project_timesheets")
          .whereIn("project_id", projectIds)
          .whereIn("status", ["submitted", "pending"])
          .select("id", "project_id", "user_id", "log_date", "hours_logged")
          .catch(() => [])
      : [],
    projectIds.length > 0
      ? projectDb("project_timesheets")
          .join("project_team_members", function () {
            this.on("project_timesheets.project_id", "=", "project_team_members.project_id").andOn(
              "project_timesheets.user_id",
              "=",
              "project_team_members.user_id"
            );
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
          .groupBy("project_timesheets.project_id")
          .catch(() => [])
      : [],
    directReportUserIds(targetPmUserId).catch(() => [] as string[]),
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

  // Users lookup by id & darwinbox_ref
  const userNameById = new Map<string, string>();
  for (const u of allUsers as Array<{ id?: string; full_name?: string; darwinbox_ref?: string | null }>) {
    if (u.id && u.full_name) userNameById.set(String(u.id), String(u.full_name));
    if (u.darwinbox_ref && u.full_name) userNameById.set(String(u.darwinbox_ref), String(u.full_name));
  }
  for (const e of empRows as Array<{ employee_id?: string; full_name?: string }>) {
    if (e.employee_id && e.full_name && !userNameById.has(String(e.employee_id))) {
      userNameById.set(String(e.employee_id), String(e.full_name));
    }
  }

  // Portfolio-wide allocation per canonical employee (As of todayIST)
  const resolveEmployeeId = buildEmployeeResolver(
    empRows as any[],
    allUsers as any[],
    allAllocRows as any[]
  );
  const totalAllocByCanonical = new Map<string, number>();
  for (const row of allAllocRows as any[]) {
    const pct = effectiveAllocationPercent(row, { asOf: todayStr });
    if (pct === null) continue;
    const canonical = resolveEmployeeId(row);
    if (!canonical) continue;
    totalAllocByCanonical.set(canonical, (totalAllocByCanonical.get(canonical) ?? 0) + pct);
  }

  // Cost map
  const costMap = new Map<string, number>();
  for (const c of tsCostRows as Array<{ project_id: string; cost: number | string }>) {
    costMap.set(String(c.project_id), Number(c.cost ?? 0));
  }

  // Invoices map
  const invCountMap = new Map<string, number>();
  for (const r of invoiceRows as Array<{ project_id: string; cnt: number | string }>) {
    invCountMap.set(String(r.project_id), Number(r.cnt ?? 0));
  }

  // WBS rollup per project
  const wbsByProj = new Map<string, { total: number; completed: number; inProgress: number; blocked: number }>();
  let totalWbs = 0;
  let completedWbs = 0;
  let blockedWbs = 0;
  for (const w of wbsRows as Array<{ project_id: string; status?: string | null }>) {
    const pid = String(w.project_id);
    const cur = wbsByProj.get(pid) ?? { total: 0, completed: 0, inProgress: 0, blocked: 0 };
    cur.total += 1;
    totalWbs += 1;
    if (w.status === "completed") {
      cur.completed += 1;
      completedWbs += 1;
    } else if (w.status === "in_progress") {
      cur.inProgress += 1;
    } else if (w.status === "blocked") {
      cur.blocked += 1;
      blockedWbs += 1;
    }
    wbsByProj.set(pid, cur);
  }

  // Pending Timesheet Approvals (respecting self-approval & PM->RM routing rules)
  const reporteeSet = new Set(directReports);
  const pmMap = projectIds.length > 0 ? await projectManagersByProject(projectIds) : new Map<string, Set<string>>();

  const pendingTsByProj = new Map<string, number>();
  const pendingApprovalBuckets = new Map<
    string,
    {
      projectId: string;
      projectCode: string;
      projectName: string;
      userId: string;
      userName: string;
      hours: number;
      entries: number;
      minDate: string;
      maxDate: string;
    }
  >();

  const projectById = new Map(scopedProjects.map((p) => [p.id, p]));
  const projectByCode = new Map(scopedProjects.map((p) => [p.code, p]));

  let totalPendingTsEntries = 0;
  let totalPendingTsHours = 0;

  for (const row of pendingTsRows as Array<{
    id: string;
    project_id: string;
    user_id: string;
    log_date: Date | string;
    hours_logged: number | string;
  }>) {
    const pid = String(row.project_id);
    const uid = String(row.user_id);

    // Exclude viewer's own entries unless admin inspecting someone else
    if (!requestedPmId && uid === session.userId) continue;

    // If submitter is a PM on this project, only their RM (or admin) can approve
    const isSubmitterPm = pmMap.get(pid)?.has(uid) ?? false;
    if (!isAdmin && isSubmitterPm && !reporteeSet.has(uid)) continue;

    const hrs = Number(row.hours_logged || 0);
    const logDate = toDateInput(row.log_date) || "";
    const proj = projectById.get(pid);

    totalPendingTsEntries += 1;
    totalPendingTsHours += hrs;
    pendingTsByProj.set(pid, (pendingTsByProj.get(pid) ?? 0) + 1);

    const bKey = `${pid}::${uid}`;
    const existing = pendingApprovalBuckets.get(bKey) ?? {
      projectId: pid,
      projectCode: proj?.code || "—",
      projectName: proj?.name || "Project",
      userId: uid,
      userName: userNameById.get(uid) || "Team Member",
      hours: 0,
      entries: 0,
      minDate: logDate,
      maxDate: logDate,
    };
    existing.hours += hrs;
    existing.entries += 1;
    if (logDate && (!existing.minDate || logDate < existing.minDate)) existing.minDate = logDate;
    if (logDate && (!existing.maxDate || logDate > existing.maxDate)) existing.maxDate = logDate;
    pendingApprovalBuckets.set(bKey, existing);
  }

  // Milestones analysis
  const overdueMsByProj = new Map<string, number>();
  const milestonesList: Array<{
    id: string;
    projectId: string;
    projectCode: string;
    projectName: string;
    name: string;
    dueDate: string;
    status: string;
    isOverdue: boolean;
  }> = [];

  let overdueMilestonesCount = 0;
  let pendingMilestonesCount = 0;

  for (const m of milestoneRows as Array<{
    id: string;
    project_id: string;
    name: string;
    due_date: Date | string | null;
    status: string;
  }>) {
    if (m.status === "completed") continue;
    pendingMilestonesCount += 1;
    const dueStr = toDateInput(m.due_date) || "";
    const isOverdue = Boolean(dueStr && dueStr < todayStr);
    const pid = String(m.project_id);
    if (isOverdue) {
      overdueMilestonesCount += 1;
      overdueMsByProj.set(pid, (overdueMsByProj.get(pid) ?? 0) + 1);
    }
    const proj = projectById.get(pid);
    milestonesList.push({
      id: String(m.id),
      projectId: pid,
      projectCode: proj?.code || "—",
      projectName: proj?.name || "Project",
      name: String(m.name || "Milestone"),
      dueDate: dueStr,
      status: String(m.status || "pending"),
      isOverdue,
    });
  }

  // Team members per project + team utilisation table
  const teamStatsByProj = new Map<string, { total: number; nonPm: number; unsetAlloc: number }>();
  const uniqueMemberKeys = new Set<string>();
  const teamAllocations: Array<{
    id: string;
    projectId: string;
    projectCode: string;
    projectName: string;
    memberName: string;
    roleInProject: string;
    allocationHere: number;
    totalPortfolioPercent: number;
    endDate: string | null;
    overAllocated: boolean;
    endingSoon: boolean;
  }> = [];

  const in14Days = new Date();
  in14Days.setDate(in14Days.getDate() + 14);
  const in14DaysStr = toDateInput(in14Days);

  for (const tm of teamRows as Array<{
    id: string;
    project_id: string;
    user_id: string | null;
    employee_id: string | null;
    user_name: string | null;
    role_in_project: string | null;
    allocation_percent: number | string | null;
    start_date: Date | string | null;
    end_date: Date | string | null;
    allocation_periods: unknown;
  }>) {
    const pid = String(tm.project_id);
    const roleStr = String(tm.role_in_project ?? "Member");
    const isPmRole = /project\s*manager|^pm$/i.test(roleStr);
    const cur = teamStatsByProj.get(pid) ?? { total: 0, nonPm: 0, unsetAlloc: 0 };
    cur.total += 1;
    if (!isPmRole) cur.nonPm += 1;
    if (tm.allocation_percent == null || Number(tm.allocation_percent) <= 0) cur.unsetAlloc += 1;
    teamStatsByProj.set(pid, cur);

    const proj = projectById.get(pid);
    const canonical = resolveEmployeeId(tm);
    const memberKey = canonical || (tm.user_id ? String(tm.user_id) : String(tm.id));
    uniqueMemberKeys.add(memberKey);

    const allocHere =
      effectiveAllocationPercent(
        {
          ...tm,
          project_start_date: proj?.startDate ?? null,
          project_planned_end_date: proj?.plannedEndDate ?? null,
        },
        { asOf: todayStr }
      ) ?? Number(tm.allocation_percent ?? 0);

    const totalPct = canonical ? Math.round(totalAllocByCanonical.get(canonical) ?? allocHere) : allocHere;
    const endDate = toDateInput(tm.end_date) || (proj?.plannedEndDate ? toDateInput(proj.plannedEndDate) : null);
    const endingSoon = Boolean(endDate && endDate >= todayStr && in14DaysStr && endDate <= in14DaysStr);

    if (!isPmRole || allocHere > 0) {
      teamAllocations.push({
        id: String(tm.id),
        projectId: pid,
        projectCode: proj?.code || "—",
        projectName: proj?.name || "Project",
        memberName:
          String(tm.user_name || "").trim() ||
          (tm.user_id ? userNameById.get(String(tm.user_id)) : undefined) ||
          "Team Member",
        roleInProject: roleStr,
        allocationHere: Math.round(allocHere),
        totalPortfolioPercent: totalPct,
        endDate,
        overAllocated: totalPct > 100,
        endingSoon,
      });
    }
  }

  // Risks & Tickets
  const openRisksByProj = new Map<string, number>();
  const risksList = (riskRows as Array<{
    id: string;
    project_id: string;
    title: string;
    probability: string | null;
    impact: string | null;
    status: string | null;
  }>).map((r) => {
    const pid = String(r.project_id);
    openRisksByProj.set(pid, (openRisksByProj.get(pid) ?? 0) + 1);
    const proj = projectById.get(pid);
    return {
      id: String(r.id),
      projectId: pid,
      projectCode: proj?.code || "—",
      projectName: proj?.name || "Project",
      title: String(r.title || "Untitled Risk"),
      probability: String(r.probability || "medium"),
      impact: String(r.impact || "medium"),
      status: String(r.status || "open"),
    };
  });

  const severityScore = (val: string) =>
    val.toLowerCase() === "high" || val.toLowerCase() === "critical"
      ? 3
      : val.toLowerCase() === "medium"
      ? 2
      : 1;
  risksList.sort(
    (a, b) =>
      severityScore(b.impact) + severityScore(b.probability) - (severityScore(a.impact) + severityScore(a.probability))
  );

  const ticketsList = (ticketRows as Array<{
    id: string;
    ticket_number: string;
    subject: string;
    priority: string | null;
    status: string | null;
    project_id: string | null;
    project_code: string | null;
  }>).map((t) => {
    const proj = (t.project_id ? projectById.get(String(t.project_id)) : undefined) ??
      (t.project_code ? projectByCode.get(String(t.project_code)) : undefined);
    return {
      id: String(t.id),
      ticketNumber: String(t.ticket_number || ""),
      subject: String(t.subject || "Untitled Ticket"),
      priority: String(t.priority || "medium"),
      status: String(t.status || "open"),
      projectCode: proj?.code || t.project_code || "—",
    };
  });

  // Scorecard projects array
  const healthCounts: Record<ProjectHealth, number> = {
    on_track: 0,
    delayed: 0,
    overdue: 0,
    closed: 0,
    cancelled: 0,
  };

  let totalBudget = 0;
  let totalActualCost = 0;
  let financialProjectCount = 0;

  const projectSummaries = scopedProjects.map((p) => {
    const health = computeProjectHealth(p);
    healthCounts[health] += 1;

    const wbs = wbsByProj.get(p.id) ?? { total: 0, completed: 0, inProgress: 0, blocked: 0 };
    const tStats = teamStatsByProj.get(p.id) ?? { total: 0, nonPm: 0, unsetAlloc: 0 };
    const canSeeFin = financeIds.has(p.id);
    const budget = canSeeFin && p.budgetInr ? Number(p.budgetInr) : null;
    const actualCost = canSeeFin ? costMap.get(p.id) ?? 0 : null;
    if (canSeeFin) {
      financialProjectCount += 1;
      totalBudget += budget ?? 0;
      totalActualCost += actualCost ?? 0;
    }

    const incompleteReasons = computeIncompleteReasons({
      budgetInr: canSeeFin && p.budgetInr != null ? Number(p.budgetInr) : null,
      salesOrderNumber: p.zohoSalesOrderRef,
      targetMarginPercent: p.targetMarginPercent,
      targetCostInr: p.targetCostInr,
      nonPmMemberCount: tStats.nonPm,
      unsetAllocationCount: tStats.unsetAlloc,
      invoiceCount: invCountMap.get(p.id) ?? 0,
    });

    return {
      id: p.id,
      code: p.code,
      name: p.name,
      clientCompanyName: p.clientCompanyName || "Internal",
      status: p.status,
      currentPhase: p.currentPhase || "Discovery",
      health,
      startDate: p.startDate ? toDateInput(p.startDate) : null,
      plannedEndDate: p.plannedEndDate ? toDateInput(p.plannedEndDate) : null,
      isAms: Boolean(p.isAms),
      wbsTotal: wbs.total,
      wbsCompleted: wbs.completed,
      wbsBlocked: wbs.blocked,
      teamCount: tStats.total,
      pendingTimesheets: pendingTsByProj.get(p.id) ?? 0,
      overdueMilestones: overdueMsByProj.get(p.id) ?? 0,
      openRisks: openRisksByProj.get(p.id) ?? 0,
      budgetInr: budget,
      actualCostInr: actualCost,
      incompleteCount: incompleteReasons.length,
    };
  });

  const pmOptions = Array.from(pmOptionMap.values()).sort((a, b) =>
    a.fullName.localeCompare(b.fullName)
  );

  const selectedPmName =
    requestedPmId && pmOptionMap.has(requestedPmId)
      ? pmOptionMap.get(requestedPmId)!.fullName
      : showingAllForAdmin
      ? null
      : session.fullName;

  return (
    <PmDashboardClient
      isAdmin={isAdmin}
      userRole={isAdmin ? "admin" : (session.role ?? "member")}
      pmOptions={pmOptions}
      selectedPmId={requestedPmId ?? (UUID_REGEX.test(session.userId) ? session.userId : "")}
      selectedPmName={selectedPmName}
      showingAllForAdmin={showingAllForAdmin}
      asOfDate={todayStr}
      kpis={{
        totalProjects: projectSummaries.length,
        healthCounts,
        pendingTsEntries: totalPendingTsEntries,
        pendingTsHours: Math.round(totalPendingTsHours * 10) / 10,
        overdueMilestones: overdueMilestonesCount,
        pendingMilestones: pendingMilestonesCount,
        wbsTotal: totalWbs,
        wbsCompleted: completedWbs,
        wbsBlocked: blockedWbs,
        uniqueTeamMembers: uniqueMemberKeys.size,
        overAllocatedCount: teamAllocations.filter((t) => t.overAllocated).length,
        openRisks: risksList.length,
        openTickets: ticketsList.length,
        totalBudget,
        totalActualCost,
        financialProjectCount,
      }}
      projects={projectSummaries}
      pendingApprovals={Array.from(pendingApprovalBuckets.values()).sort(
        (a, b) => b.hours - a.hours || a.projectCode.localeCompare(b.projectCode)
      )}
      milestones={milestonesList.slice(0, 20)}
      risks={risksList.slice(0, 20)}
      tickets={ticketsList.slice(0, 20)}
      teamAllocations={teamAllocations.sort(
        (a, b) => Number(b.overAllocated) - Number(a.overAllocated) || b.totalPortfolioPercent - a.totalPortfolioPercent
      )}
    />
  );
}
