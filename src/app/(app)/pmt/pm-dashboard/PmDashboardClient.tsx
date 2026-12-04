"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { PmtHeaderTabs } from "@/components/layout/PmtHeaderTabs";
import { StatCard } from "@/components/ui/Card";
import { HEALTH_META, type ProjectHealth } from "@/lib/project-health";
import { cn, formatCurrency, cleanProjectName, formatHoursMinutes } from "@/lib/utils";
import { formatISODate } from "@/lib/dates";

interface PmOption {
  userId: string;
  fullName: string;
  projectCount: number;
}

interface ManagedProjectRow {
  id: string;
  code: string;
  name: string;
  clientCompanyName: string;
  status: string;
  currentPhase: string;
  health: ProjectHealth;
  startDate: string | null;
  plannedEndDate: string | null;
  isAms: boolean;
  wbsTotal: number;
  wbsCompleted: number;
  wbsBlocked: number;
  teamCount: number;
  pendingTimesheets: number;
  overdueMilestones: number;
  openRisks: number;
  budgetInr: number | null;
  actualCostInr: number | null;
  incompleteCount: number;
}

interface PendingApprovalItem {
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

interface MilestoneAlert {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  name: string;
  dueDate: string;
  status: string;
  isOverdue: boolean;
}

interface RiskAlert {
  id: string;
  projectId: string;
  projectCode: string;
  projectName: string;
  title: string;
  probability: string;
  impact: string;
  status: string;
}

interface TicketAlert {
  id: string;
  ticketNumber: string;
  subject: string;
  priority: string;
  status: string;
  projectCode: string;
}

interface TeamAllocRow {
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
}

interface PmDashboardClientProps {
  isAdmin: boolean;
  userRole: string;
  pmOptions: PmOption[];
  selectedPmId: string;
  selectedPmName: string | null;
  showingAllForAdmin: boolean;
  asOfDate: string;
  kpis: {
    totalProjects: number;
    healthCounts: Record<ProjectHealth, number>;
    pendingTsEntries: number;
    pendingTsHours: number;
    overdueMilestones: number;
    pendingMilestones: number;
    wbsTotal: number;
    wbsCompleted: number;
    wbsBlocked: number;
    uniqueTeamMembers: number;
    overAllocatedCount: number;
    openRisks: number;
    openTickets: number;
    totalBudget: number;
    totalActualCost: number;
    financialProjectCount: number;
  };
  projects: ManagedProjectRow[];
  pendingApprovals: PendingApprovalItem[];
  milestones: MilestoneAlert[];
  risks: RiskAlert[];
  tickets: TicketAlert[];
  teamAllocations: TeamAllocRow[];
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <h2 className="text-[11px] font-bold uppercase tracking-[0.08em] text-navy-400">
        {children}
      </h2>
      <div className="h-px flex-1 bg-navy-900/8" />
    </div>
  );
}

export function PmDashboardClient({
  isAdmin,
  userRole,
  pmOptions,
  selectedPmId,
  selectedPmName,
  showingAllForAdmin,
  asOfDate,
  kpis,
  projects,
  pendingApprovals,
  milestones,
  risks,
  tickets,
  teamAllocations,
}: PmDashboardClientProps) {
  const router = useRouter();
  const [healthFilter, setHealthFilter] = useState<"all" | ProjectHealth>("all");
  const [search, setSearch] = useState("");
  const [queueTab, setQueueTab] = useState<"risks" | "tickets">("risks");
  const [teamFilter, setTeamFilter] = useState<"all" | "over" | "ending">("all");

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    return projects.filter((p) => {
      if (healthFilter !== "all" && p.health !== healthFilter) return false;
      if (!q) return true;
      return (
        p.code.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.clientCompanyName.toLowerCase().includes(q)
      );
    });
  }, [projects, healthFilter, search]);

  const filteredTeam = useMemo(() => {
    if (teamFilter === "over") return teamAllocations.filter((t) => t.overAllocated);
    if (teamFilter === "ending") return teamAllocations.filter((t) => t.endingSoon);
    return teamAllocations;
  }, [teamAllocations, teamFilter]);

  const burnPercent =
    kpis.totalBudget > 0 ? Math.round((kpis.totalActualCost / kpis.totalBudget) * 100) : 0;
  const wbsPct =
    kpis.wbsTotal > 0 ? Math.round((kpis.wbsCompleted / kpis.wbsTotal) * 100) : 0;

  return (
    <div className="space-y-6 pb-10">
      <PmtHeaderTabs
        title="PM Dashboard"
        subtitle={
          selectedPmName
            ? `Project execution cockpit for ${selectedPmName} — schedule health, approvals, deliverables, risks & team allocation`
            : "Delivery cockpit across all managed projects — schedule health, approvals, deliverables, risks & team allocation"
        }
        userRole={userRole}
        action={
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && pmOptions.length > 0 && (
              <select
                value={showingAllForAdmin ? "" : selectedPmId}
                onChange={(e) => {
                  const val = e.target.value;
                  router.push(val ? `/pmt/pm-dashboard?pm=${encodeURIComponent(val)}` : "/pmt/pm-dashboard");
                }}
                aria-label="Filter by Project Manager"
                className="h-9 rounded-lg border border-navy-900/15 bg-white px-3 text-xs font-medium text-navy-800 shadow-2xs focus:border-navy-700 focus:outline-none"
              >
                <option value="">All Managed Projects</option>
                {pmOptions.map((pm) => (
                  <option key={pm.userId} value={pm.userId}>
                    {pm.fullName} ({pm.projectCount})
                  </option>
                ))}
              </select>
            )}
            <Link
              href="/admin/timesheets"
              className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-lg bg-navy-900 text-white text-xs font-semibold hover:bg-navy-800 transition-colors shadow-2xs"
            >
              Review Timesheets
              {kpis.pendingTsEntries > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-navy-950 text-[10px] font-bold tabular-nums">
                  {kpis.pendingTsEntries}
                </span>
              )}
            </Link>
          </div>
        }
      />

      {/* ── Band 1: PM Execution Pulse ─────────────────────────── */}
      <section className="space-y-3">
        <SectionLabel>Execution &amp; Delivery Pulse</SectionLabel>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
          <StatCard
            label="Managed Projects"
            value={kpis.totalProjects}
            accentTop="#1e3a8a"
            hint={`${kpis.healthCounts.on_track} on track · ${kpis.healthCounts.overdue} overdue`}
            tone={kpis.healthCounts.overdue > 0 ? "warning" : "default"}
          />
          <Link href="/admin/timesheets" className="block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-navy-500">
            <StatCard
              label="Pending Timesheets"
              value={kpis.pendingTsEntries}
              accentTop={kpis.pendingTsEntries > 0 ? "#f59e0b" : "#10b981"}
              hint={`${formatHoursMinutes(kpis.pendingTsHours)} awaiting review →`}
              tone={kpis.pendingTsEntries > 0 ? "warning" : "positive"}
              className="h-full hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer"
            />
          </Link>
          <StatCard
            label="Overdue Milestones"
            value={kpis.overdueMilestones}
            accentTop={kpis.overdueMilestones > 0 ? "#ef4444" : "#10b981"}
            hint={`of ${kpis.pendingMilestones} open milestones`}
            tone={kpis.overdueMilestones > 0 ? "critical" : "positive"}
          />
          <StatCard
            label="WBS Completion"
            value={`${wbsPct}%`}
            accentTop="#10b981"
            hint={`${kpis.wbsCompleted}/${kpis.wbsTotal} done${kpis.wbsBlocked > 0 ? ` · ${kpis.wbsBlocked} blocked` : ""}`}
            tone={kpis.wbsBlocked > 0 ? "warning" : "positive"}
          />
          <StatCard
            label="Team Assigned"
            value={kpis.uniqueTeamMembers}
            accentTop={kpis.overAllocatedCount > 0 ? "#ef4444" : "#6366f1"}
            hint={
              kpis.overAllocatedCount > 0
                ? `${kpis.overAllocatedCount} over-allocated (>100%)`
                : `Active as of ${asOfDate}`
            }
            tone={kpis.overAllocatedCount > 0 ? "critical" : "default"}
          />
          {kpis.financialProjectCount > 0 ? (
            <StatCard
              label="Budget Burned"
              value={`${burnPercent}%`}
              accentTop={burnPercent > 90 ? "#ef4444" : "#0ea5e9"}
              hint={`${formatCurrency(kpis.totalActualCost)} / ${formatCurrency(kpis.totalBudget)}`}
              tone={burnPercent > 100 ? "critical" : burnPercent > 85 ? "warning" : "default"}
            />
          ) : (
            <StatCard
              label="Risks & Tickets"
              value={kpis.openRisks + kpis.openTickets}
              accentTop={kpis.openRisks > 0 ? "#f59e0b" : "#64748b"}
              hint={`${kpis.openRisks} risks · ${kpis.openTickets} tickets`}
              tone={kpis.openRisks > 0 ? "warning" : "default"}
            />
          )}
        </div>
      </section>

      {/* ── Band 2: Managed Projects Scorecard ─────────────────── */}
      <section className="space-y-3">
        <SectionLabel>Managed Projects Scorecard</SectionLabel>
        <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "all", label: `All (${projects.length})` },
                  { id: "on_track", label: `On Track (${kpis.healthCounts.on_track})` },
                  { id: "delayed", label: `Delayed (${kpis.healthCounts.delayed})` },
                  { id: "overdue", label: `Overdue (${kpis.healthCounts.overdue})` },
                  { id: "closed", label: `Closed (${kpis.healthCounts.closed})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setHealthFilter(pill.id)}
                  className={cn(
                    "px-3 py-1 rounded-full text-xs font-semibold transition-colors cursor-pointer",
                    healthFilter === pill.id
                      ? "bg-navy-900 text-white"
                      : "bg-neutral-100 text-navy-600 hover:bg-neutral-200"
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search code, project, or client..."
              className="h-8 w-full sm:w-64 rounded-lg border border-navy-900/15 px-3 text-xs text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          {filteredProjects.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-navy-500">
              No managed projects match the current filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-neutral-50/80 border-b border-neutral-100 text-[10.5px] font-bold uppercase tracking-wider text-navy-500">
                  <tr>
                    <th className="py-3 px-4">Project</th>
                    <th className="py-3 px-3">Phase &amp; Health</th>
                    <th className="py-3 px-3">Timeline</th>
                    <th className="py-3 px-3">WBS</th>
                    <th className="py-3 px-3 text-center">Team</th>
                    <th className="py-3 px-3 text-center">Pending TS</th>
                    <th className="py-3 px-3 text-center">Alerts</th>
                    {kpis.financialProjectCount > 0 && <th className="py-3 px-3 text-right">Burn / Budget</th>}
                    <th className="py-3 px-4 text-right">Quick Links</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {filteredProjects.map((p) => {
                    const hm = HEALTH_META[p.health];
                    const wPct = p.wbsTotal > 0 ? Math.round((p.wbsCompleted / p.wbsTotal) * 100) : 0;
                    const pBurn =
                      p.budgetInr && p.budgetInr > 0 && p.actualCostInr !== null
                        ? Math.round((p.actualCostInr / p.budgetInr) * 100)
                        : null;
                    return (
                      <tr key={p.id} className="hover:bg-neutral-50/60 transition-colors">
                        <td className="py-3 px-4 max-w-[260px]">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Link
                              href={`/pmt/${p.code || p.id}`}
                              className="font-mono text-[11px] font-bold text-navy-700 hover:underline"
                            >
                              {p.code}
                            </Link>
                            {p.isAms && (
                              <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 text-[10px] font-semibold border border-indigo-200">
                                AMS
                              </span>
                            )}
                          </div>
                          <Link
                            href={`/pmt/${p.code || p.id}`}
                            className="block font-semibold text-navy-900 hover:text-blue-700 truncate mt-0.5"
                            title={cleanProjectName(p.name, p.code)}
                          >
                            {cleanProjectName(p.name, p.code)}
                          </Link>
                          <span className="text-[11px] text-navy-400 truncate block">
                            {p.clientCompanyName}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span className="block font-medium text-navy-800">{p.currentPhase}</span>
                          <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold mt-1", hm.badgeClass)}>
                            <span className={cn("h-1.5 w-1.5 rounded-full", hm.dotClass)} />
                            {hm.label}
                          </span>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap text-navy-600 tabular-nums">
                          <div>{p.startDate ? formatISODate(p.startDate) : "—"}</div>
                          <div className="text-[11px] text-navy-400">
                            → {p.plannedEndDate ? formatISODate(p.plannedEndDate) : "No end date"}
                          </div>
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <div className="w-16 h-1.5 rounded-full bg-neutral-100 overflow-hidden">
                              <div
                                className="h-full bg-emerald-500 rounded-full"
                                style={{ width: `${wPct}%` }}
                              />
                            </div>
                            <span className="font-semibold text-navy-800 tabular-nums">{wPct}%</span>
                          </div>
                          <span className="text-[10.5px] text-navy-400">
                            {p.wbsCompleted}/{p.wbsTotal} tasks
                            {p.wbsBlocked > 0 && ` · ${p.wbsBlocked} blocked`}
                          </span>
                        </td>
                        <td className="py-3 px-3 text-center font-semibold text-navy-800 tabular-nums">
                          {p.teamCount}
                        </td>
                        <td className="py-3 px-3 text-center tabular-nums">
                          {p.pendingTimesheets > 0 ? (
                            <Link
                              href={`/admin/timesheets?project=${p.id}`}
                              className="inline-flex items-center px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-bold hover:bg-amber-100"
                            >
                              {p.pendingTimesheets}
                            </Link>
                          ) : (
                            <span className="text-navy-300">0</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-center whitespace-nowrap">
                          <div className="flex items-center justify-center gap-1">
                            {p.overdueMilestones > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 text-[10px] font-bold"
                                title="Overdue milestones"
                              >
                                {p.overdueMilestones} MS
                              </span>
                            )}
                            {p.openRisks > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[10px] font-bold"
                                title="Open risks"
                              >
                                {p.openRisks} Risk
                              </span>
                            )}
                            {p.overdueMilestones === 0 && p.openRisks === 0 && (
                              <span className="text-emerald-600 font-semibold">Clear</span>
                            )}
                          </div>
                        </td>
                        {kpis.financialProjectCount > 0 && (
                          <td className="py-3 px-3 text-right whitespace-nowrap tabular-nums">
                            {p.budgetInr !== null ? (
                              <>
                                <div className="font-semibold text-navy-900">
                                  {formatCurrency(p.actualCostInr ?? 0)}
                                </div>
                                <div className="text-[10.5px] text-navy-400">
                                  of {formatCurrency(p.budgetInr)}
                                  {pBurn !== null ? ` (${pBurn}%)` : ""}
                                </div>
                              </>
                            ) : (
                              <span className="text-navy-300">—</span>
                            )}
                          </td>
                        )}
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <Link
                              href={`/pmt/${p.code || p.id}`}
                              className="px-2 py-1 rounded-md border border-navy-200 text-navy-700 font-semibold hover:bg-navy-50"
                            >
                              Open
                            </Link>
                            <Link
                              href={`/pmt/${p.code || p.id}?tab=team`}
                              className="px-2 py-1 rounded-md border border-neutral-200 text-navy-600 font-medium hover:bg-neutral-50"
                            >
                              Team
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* ── Band 3: Operational Action Queues ──────────────────── */}
      <section className="space-y-3">
        <SectionLabel>Action Queues</SectionLabel>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* 1. Pending Timesheet Approvals */}
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-neutral-100 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-navy-900">Timesheets to Approve</h3>
                <p className="text-[11px] text-navy-400">
                  {kpis.pendingTsEntries} pending entries ({formatHoursMinutes(kpis.pendingTsHours)})
                </p>
              </div>
              <Link href="/admin/timesheets" className="text-xs font-semibold text-blue-700 hover:underline">
                Approve All →
              </Link>
            </div>
            <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto flex-1">
              {pendingApprovals.length === 0 ? (
                <div className="p-6 text-center text-xs text-navy-400">
                  All timesheets on your projects are up to date.
                </div>
              ) : (
                pendingApprovals.map((item) => (
                  <div
                    key={`${item.projectId}-${item.userId}`}
                    className="px-5 py-3 flex items-center justify-between gap-3 text-xs hover:bg-neutral-50/70"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-navy-900 truncate">{item.userName}</p>
                      <p className="text-[11px] text-navy-500 truncate">
                        <span className="font-mono font-semibold">{item.projectCode}</span> ·{" "}
                        {item.minDate === item.maxDate
                          ? item.minDate
                          : `${item.minDate} → ${item.maxDate}`}
                      </p>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="inline-block font-bold text-navy-900 tabular-nums">
                        {formatHoursMinutes(item.hours)}
                      </span>
                      <span className="block text-[10px] text-navy-400">
                        {item.entries} {item.entries === 1 ? "day" : "days"}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 2. Milestones Requiring Attention */}
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden flex flex-col">
            <div className="px-5 py-3.5 border-b border-neutral-100 flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-navy-900">Milestones Due &amp; Overdue</h3>
                <p className="text-[11px] text-navy-400">
                  {kpis.overdueMilestones} overdue · {kpis.pendingMilestones} pending total
                </p>
              </div>
              <Link href="/pmt/mis" className="text-xs font-semibold text-blue-700 hover:underline">
                Project MIS →
              </Link>
            </div>
            <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto flex-1">
              {milestones.length === 0 ? (
                <div className="p-6 text-center text-xs text-navy-400">No open milestones.</div>
              ) : (
                milestones.map((m) => (
                  <Link
                    key={m.id}
                    href={`/pmt/${m.projectCode || m.projectId}?tab=milestones`}
                    className="block px-5 py-3 hover:bg-neutral-50/70 transition-colors text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] font-bold text-navy-600">
                        {m.projectCode}
                      </span>
                      <span
                        className={cn(
                          "text-[10.5px] font-bold px-2 py-0.5 rounded-full",
                          m.isOverdue
                            ? "bg-red-50 text-red-700 border border-red-200"
                            : "bg-blue-50 text-blue-700 border border-blue-200"
                        )}
                      >
                        {m.dueDate ? formatISODate(m.dueDate) : "No date"}
                        {m.isOverdue ? " · Overdue" : ""}
                      </span>
                    </div>
                    <p className="font-semibold text-navy-900 mt-1 truncate">{m.name}</p>
                  </Link>
                ))
              )}
            </div>
          </div>

          {/* 3. Open Risks & Project Tickets */}
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden flex flex-col">
            <div className="px-5 py-3 border-b border-neutral-100 flex items-center justify-between gap-2">
              <div className="inline-flex rounded-lg bg-neutral-100 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setQueueTab("risks")}
                  className={cn(
                    "px-2.5 py-1 rounded-md transition-colors cursor-pointer",
                    queueTab === "risks" ? "bg-navy-900 text-white" : "text-navy-600 hover:text-navy-900"
                  )}
                >
                  Risks ({risks.length})
                </button>
                <button
                  type="button"
                  onClick={() => setQueueTab("tickets")}
                  className={cn(
                    "px-2.5 py-1 rounded-md transition-colors cursor-pointer",
                    queueTab === "tickets" ? "bg-navy-900 text-white" : "text-navy-600 hover:text-navy-900"
                  )}
                >
                  Tickets ({tickets.length})
                </button>
              </div>
              <span className="text-[11px] text-navy-400">Open items</span>
            </div>
            <div className="divide-y divide-neutral-100 max-h-72 overflow-y-auto flex-1">
              {queueTab === "risks" ? (
                risks.length === 0 ? (
                  <div className="p-6 text-center text-xs text-navy-400">No open risks recorded.</div>
                ) : (
                  risks.map((r) => (
                    <Link
                      key={r.id}
                      href={`/pmt/${r.projectCode || r.projectId}?tab=risks`}
                      className="block px-5 py-3 hover:bg-neutral-50/70 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10.5px] font-bold text-navy-600">
                          {r.projectCode}
                        </span>
                        <span
                          className={cn(
                            "text-[10px] font-bold uppercase px-2 py-0.5 rounded-full",
                            r.impact.toLowerCase() === "high" || r.probability.toLowerCase() === "high"
                              ? "bg-red-50 text-red-700 border border-red-200"
                              : "bg-amber-50 text-amber-800 border border-amber-200"
                          )}
                        >
                          {r.probability} prob · {r.impact} impact
                        </span>
                      </div>
                      <p className="font-semibold text-navy-900 mt-1 truncate">{r.title}</p>
                    </Link>
                  ))
                )
              ) : tickets.length === 0 ? (
                <div className="p-6 text-center text-xs text-navy-400">No open linked tickets.</div>
              ) : (
                tickets.map((t) => (
                  <Link
                    key={t.id}
                    href={`/itsm/${t.ticketNumber || t.id}`}
                    className="block px-5 py-3 hover:bg-neutral-50/70 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[10.5px] font-bold text-navy-600">
                        {t.ticketNumber} · {t.projectCode}
                      </span>
                      <span
                        className={cn(
                          "text-[10px] font-bold uppercase px-2 py-0.5 rounded-full",
                          t.priority === "urgent" || t.priority === "high"
                            ? "bg-red-50 text-red-700 border border-red-200"
                            : "bg-blue-50 text-blue-700 border border-blue-200"
                        )}
                      >
                        {t.priority}
                      </span>
                    </div>
                    <p className="font-semibold text-navy-900 mt-1 truncate">{t.subject}</p>
                  </Link>
                ))
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ── Band 4: Team Staffing & Allocation Across Managed Projects ── */}
      <section className="space-y-3">
        <SectionLabel>Team Staffing &amp; Utilisation (As of {asOfDate})</SectionLabel>
        <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { id: "all", label: `All (${teamAllocations.length})` },
                  { id: "over", label: `Over-Allocated (${teamAllocations.filter((t) => t.overAllocated).length})` },
                  { id: "ending", label: `Ending in 14d (${teamAllocations.filter((t) => t.endingSoon).length})` },
                ] as const
              ).map((pill) => (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setTeamFilter(pill.id)}
                  className={cn(
                    "px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer",
                    teamFilter === pill.id
                      ? "bg-navy-900 text-white"
                      : "bg-neutral-100 text-navy-600 hover:bg-neutral-200"
                  )}
                >
                  {pill.label}
                </button>
              ))}
            </div>
            <Link href="/pmt/allocation-report" className="text-xs font-semibold text-blue-700 hover:underline">
              Full Allocation Report →
            </Link>
          </div>

          {filteredTeam.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-navy-400">
              No team assignments match this filter.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-80 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-neutral-50/80 border-b border-neutral-100 text-[10.5px] font-bold uppercase tracking-wider text-navy-500 sticky top-0">
                  <tr>
                    <th className="py-2.5 px-4">Member</th>
                    <th className="py-2.5 px-3">Project</th>
                    <th className="py-2.5 px-3">Role</th>
                    <th className="py-2.5 px-3 text-right">Here</th>
                    <th className="py-2.5 px-3 text-right">Total Portfolio</th>
                    <th className="py-2.5 px-4 text-right">Allocation Ends</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-100">
                  {filteredTeam.map((t) => (
                    <tr key={t.id} className="hover:bg-neutral-50/60">
                      <td className="py-2.5 px-4 font-semibold text-navy-900">{t.memberName}</td>
                      <td className="py-2.5 px-3">
                        <Link
                          href={`/pmt/${t.projectCode || t.projectId}?tab=team`}
                          className="font-mono text-[11px] font-semibold text-navy-700 hover:underline"
                        >
                          {t.projectCode}
                        </Link>{" "}
                        <span className="text-navy-500 truncate">{cleanProjectName(t.projectName, t.projectCode)}</span>
                      </td>
                      <td className="py-2.5 px-3 text-navy-600">{t.roleInProject}</td>
                      <td className="py-2.5 px-3 text-right font-semibold text-navy-800 tabular-nums">
                        {t.allocationHere}%
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums">
                        <span
                          className={cn(
                            "px-2 py-0.5 rounded-full text-[11px] font-bold",
                            t.overAllocated
                              ? "bg-red-50 text-red-700 border border-red-200"
                              : t.totalPortfolioPercent === 100
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                              : "bg-blue-50 text-blue-700 border border-blue-200"
                          )}
                        >
                          {t.totalPortfolioPercent}%{t.overAllocated ? " Over" : ""}
                        </span>
                      </td>
                      <td className="py-2.5 px-4 text-right whitespace-nowrap tabular-nums">
                        {t.endDate ? (
                          <span className={t.endingSoon ? "text-amber-700 font-semibold" : "text-navy-500"}>
                            {formatISODate(t.endDate)}
                            {t.endingSoon ? " · Soon" : ""}
                          </span>
                        ) : (
                          <span className="text-navy-300">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
