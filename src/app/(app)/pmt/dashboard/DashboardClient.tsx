"use client";

import React from "react";
import Link from "next/link";
import { formatCurrency, formatDate } from "@/lib/utils";
import { PmtHeaderTabs } from "@/components/layout/PmtHeaderTabs";
import { StatCard } from "@/components/ui/Card";
import {
  AccPieChart,
  AccBarChart,
  AccComposedChart,
  AccLineChart,
  CHART_COLORS,
} from "@/components/ui/Charts";

interface CostData {
  projectId: string;
  code: string;
  name: string;
  budget: number;
  actualCost: number;
  consumedPercent: number;
}

interface PhaseCount {
  name: string;
  value: number;
}

interface MonthlyTicketTrend {
  month: string;
  created: number;
  resolved: number;
}

interface ProjectStatusCount {
  name: string;
  value: number;
}

export function DashboardClient({
  projects,
  milestones,
  costData,
  financeScope = "managed",
  phaseDistribution = [],
  monthlyTicketTrend = [],
  ticketPriorityBreakdown = [],
  projectStatusCounts = [],
  userRole,
  executiveKpis,
}: {
  projects: any[];
  milestones: any[];
  costData: CostData[];
  /** "all" for an admin; otherwise only projects this person is the named PM of. */
  financeScope?: "all" | "managed";
  phaseDistribution?: PhaseCount[];
  monthlyTicketTrend?: MonthlyTicketTrend[];
  ticketPriorityBreakdown?: { name: string; value: number }[];
  projectStatusCounts?: ProjectStatusCount[];
  userRole: string;
  executiveKpis?: {
    healthCounts: { on_track: number; delayed: number; overdue: number; closed: number };
    classCounts: { group: number; non_group: number };
    companyHealth: Array<{ company: string; total: number; overdue: number; delayed: number; on_track: number; closed: number }>;
    pmHealth: Array<{ pmName: string; total: number; overdue: number; delayed: number; on_track: number; closed: number }>;
    ams: { count: number; tickets: number; billing: number };
    incompleteCount: number;
    inactiveUsers: Array<{ id: string; fullName: string; email: string; lastLoginAt: string | null }>;
    underUtilisedResources?: Array<{ employeeId: string; fullName: string; department: string | null; totalPercent: number }>;
  };
}) {
  const scopeNote = financeScope === "all" ? "All active projects" : "Projects you manage";
  const activeCount = projects.filter(p => p.status === "active").length;
  const totalBudget = costData.reduce((acc, c) => acc + c.budget, 0);
  const totalBurned = costData.reduce((acc, c) => acc + c.actualCost, 0);
  const totalBurnedPercent = totalBudget > 0 ? (totalBurned / totalBudget) * 100 : 0;
  
  const pendingMilestones = milestones.filter(m => m.status !== "completed");
  const upcomingMilestones = pendingMilestones.slice(0, 5);
  const overdueMilestones = pendingMilestones.filter(m => new Date(m.due_date) < new Date());

  // Cost bar data for the composed chart
  const costBarData = costData.slice(0, 8).map(c => ({
    name: c.code,
    budget: c.budget,
    actual: c.actualCost,
    variance: c.budget - c.actualCost,
  }));

  const canSeeFinancials = (userRole === "admin" || costData.length > 0) && userRole !== "client";

  return (
    <div className="space-y-6">
      {/* PMT High-Level Tabs */}
      <PmtHeaderTabs
        title="Portfolio Dashboard"
        subtitle="High-level view of active projects, delivery timeline, and portfolio burn rates"
        userRole={userRole}
      />

      {/* Executive KPIs: Health, Group/Non-Group, AMS, Incomplete Info */}
      {executiveKpis && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <StatCard label="On Track" value={executiveKpis.healthCounts.on_track} tone="positive" />
            <StatCard label="Delayed" value={executiveKpis.healthCounts.delayed} tone="warning" />
            <StatCard label="Overdue" value={executiveKpis.healthCounts.overdue} tone="critical" />
            <StatCard label="Closed" value={executiveKpis.healthCounts.closed} tone="default" />
            <Link href="/pmt?view=ams" className="block">
              <StatCard
                label="AMS Projects"
                value={executiveKpis.ams.count}
                hint={`${executiveKpis.ams.tickets} tickets`}
                tone="default"
              />
            </Link>
            <Link href="/pmt?view=incomplete" className="block">
              <StatCard
                label="Incomplete Info"
                value={executiveKpis.incompleteCount}
                hint="Click to review"
                tone={executiveKpis.incompleteCount > 0 ? "warning" : "positive"}
              />
            </Link>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Company-wise Health */}
            <div className="bg-white rounded-2xl border border-navy-900/10 p-5 shadow-xs hover:shadow-sm transition-shadow">
              <div className="flex items-center justify-between gap-2 mb-4 pb-3 border-b border-neutral-100">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">Company-wise Project Health</h3>
                  <p className="text-[11px] text-navy-400 mt-0.5">
                    Group: <strong className="text-navy-700">{executiveKpis.classCounts.group}</strong> · Non-Group: <strong className="text-navy-700">{executiveKpis.classCounts.non_group}</strong>
                  </p>
                </div>
                <Link href="/pmt" className="text-xs font-semibold text-navy-600 hover:text-navy-900 hover:underline">
                  Filter by company →
                </Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-navy-400 border-b border-neutral-100">
                      <th className="text-left py-2 font-semibold">Company</th>
                      <th className="text-right py-2 font-semibold">Total</th>
                      <th className="text-right py-2 font-semibold text-emerald-700">On Track</th>
                      <th className="text-right py-2 font-semibold text-amber-700">Delayed</th>
                      <th className="text-right py-2 font-semibold text-red-700">Overdue</th>
                      <th className="text-right py-2 font-semibold text-slate-600">Closed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {executiveKpis.companyHealth.map((c) => (
                      <tr key={c.company} className="hover:bg-navy-50/40 transition-colors">
                        <td className="py-2.5 font-semibold text-navy-900 truncate max-w-[180px]">{c.company}</td>
                        <td className="py-2.5 text-right font-bold tabular-nums text-navy-800">{c.total}</td>
                        <td className="py-2.5 text-right tabular-nums">
                          {c.on_track > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">{c.on_track}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          {c.delayed > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold">{c.delayed}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          {c.overdue > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 font-bold">{c.overdue}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-slate-500">{c.closed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* PM-wise Health */}
            <div className="bg-white rounded-2xl border border-navy-900/10 p-5 shadow-xs hover:shadow-sm transition-shadow">
              <div className="flex items-center justify-between gap-2 mb-4 pb-3 border-b border-neutral-100">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">PM-wise Project Health</h3>
                  <p className="text-[11px] text-navy-400 mt-0.5">Delivery health grouped by Project Manager</p>
                </div>
                <Link href="/pmt" className="text-xs font-semibold text-navy-600 hover:text-navy-900 hover:underline">
                  View all →
                </Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-[10px] uppercase tracking-wider text-navy-400 border-b border-neutral-100">
                      <th className="text-left py-2 font-semibold">Project Manager</th>
                      <th className="text-right py-2 font-semibold">Total</th>
                      <th className="text-right py-2 font-semibold text-emerald-700">On Track</th>
                      <th className="text-right py-2 font-semibold text-amber-700">Delayed</th>
                      <th className="text-right py-2 font-semibold text-red-700">Overdue</th>
                      <th className="text-right py-2 font-semibold text-slate-600">Closed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {executiveKpis.pmHealth.map((pm) => (
                      <tr key={pm.pmName} className="hover:bg-navy-50/40 transition-colors">
                        <td className="py-2.5 font-semibold text-navy-900 truncate max-w-[180px]">{pm.pmName}</td>
                        <td className="py-2.5 text-right font-bold tabular-nums text-navy-800">{pm.total}</td>
                        <td className="py-2.5 text-right tabular-nums">
                          {pm.on_track > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold">{pm.on_track}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          {pm.delayed > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold">{pm.delayed}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums">
                          {pm.overdue > 0 ? (
                            <span className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 font-bold">{pm.overdue}</span>
                          ) : <span className="text-navy-300">0</span>}
                        </td>
                        <td className="py-2.5 text-right tabular-nums text-slate-500">{pm.closed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* Under-Utilised Resources (< 100% Allocated) */}
          {userRole === "admin" && executiveKpis.underUtilisedResources && executiveKpis.underUtilisedResources.length > 0 && (
            <div className="bg-white rounded-2xl border border-navy-900/10 p-5 shadow-xs">
              <div className="flex items-center justify-between gap-2 mb-3 pb-3 border-b border-neutral-100">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">
                    Under-Utilised Resources (&lt;100% Allocated)
                  </h3>
                  <p className="text-[11px] text-navy-500">
                    Active employees currently on bench (0%) or partly allocated (&lt;100%) across active projects.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-blue-50 text-blue-700 border border-blue-200">
                    {executiveKpis.underUtilisedResources.length} resources
                  </span>
                  <Link href="/admin/allocations" className="text-xs font-semibold text-navy-600 hover:underline">
                    Manage allocations →
                  </Link>
                </div>
              </div>
              <div className="max-h-60 overflow-y-auto divide-y divide-neutral-100">
                {executiveKpis.underUtilisedResources.map((r) => (
                  <div key={`${r.employeeId}-${r.fullName}`} className="flex items-center justify-between py-2 text-xs gap-3">
                    <div className="min-w-0 flex items-center gap-2">
                      {r.employeeId && (
                        <span className="font-mono text-[10.5px] font-semibold px-1.5 py-0.5 rounded bg-navy-50 text-navy-700 shrink-0">
                          {r.employeeId}
                        </span>
                      )}
                      <span className="font-semibold text-navy-900 truncate">{r.fullName}</span>
                      {r.department && (
                        <span className="text-navy-400 truncate hidden sm:inline">· {r.department}</span>
                      )}
                    </div>
                    <span
                      className={
                        r.totalPercent === 0
                          ? "text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full shrink-0"
                          : "text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full shrink-0"
                      }
                    >
                      {r.totalPercent === 0 ? "0% (Bench)" : `${r.totalPercent}% allocated`}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Inactive / Never Logged-in Users */}
          {userRole === "admin" && executiveKpis.inactiveUsers.length > 0 && (
            <div className="bg-white rounded-xl border border-navy-900/10 p-4 shadow-2xs">
              <div className="flex items-center justify-between mb-3">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">
                    Users Not Logged In (30+ Days or Never)
                  </h3>
                  <p className="text-[11px] text-navy-500">
                    Active accounts that have never signed in or have not logged in within the last 30 days.
                  </p>
                </div>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">
                  {executiveKpis.inactiveUsers.length} users
                </span>
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-neutral-100">
                {executiveKpis.inactiveUsers.map((u) => (
                  <div key={u.id} className="flex items-center justify-between py-2 text-xs gap-3">
                    <div className="min-w-0">
                      <span className="font-semibold text-navy-900">{u.fullName}</span>
                      <span className="text-navy-400 ml-2 truncate">{u.email}</span>
                    </div>
                    <span
                      className={
                        u.lastLoginAt
                          ? "text-[11px] font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded shrink-0"
                          : "text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded shrink-0"
                      }
                    >
                      {u.lastLoginAt ? `Last: ${u.lastLoginAt}` : "Never logged in"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── KPI Cards with color-coded top accents ───────────────── */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard
          label="Active Projects"
          value={activeCount}
          accentTop="#3b82f6"
          hint="Projects with recent activity"
          icon={
            <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" />
            </svg>
          }
        />
        {canSeeFinancials ? (
          <>
            <StatCard
              label="Portfolio Budget"
              value={formatCurrency(totalBudget)}
              accentTop="#10b981"
              hint={scopeNote}
              icon={
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
                </svg>
              }
              tone="positive"
            />
            <StatCard
              label="Burned Cost"
              value={formatCurrency(totalBurned)}
              accentTop={totalBurnedPercent > 85 ? "#ef4444" : "#f59e0b"}
              hint={`${totalBurnedPercent.toFixed(1)}% of total budget`}
              tone={totalBurnedPercent > 85 ? "critical" : totalBurnedPercent > 60 ? "warning" : "default"}
              icon={
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 20V10M18 20V4M6 20v-4" />
                </svg>
              }
            />
          </>
        ) : (
          <>
            <StatCard
              label="Total Milestones"
              value={milestones.length}
              accentTop="#10b981"
              hint={`${milestones.filter(m => m.status === 'completed').length} completed`}
              tone="positive"
              icon={
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              }
            />
            <StatCard
              label="Upcoming Milestones"
              value={upcomingMilestones.length}
              accentTop="#6366f1"
              hint="Delivery targets in queue"
              icon={
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" />
                </svg>
              }
            />
          </>
        )}
        <StatCard
          label="Overdue Milestones"
          value={overdueMilestones.length}
          accentTop={overdueMilestones.length > 0 ? "#ef4444" : "#10b981"}
          hint={`of ${pendingMilestones.length} pending`}
          tone={overdueMilestones.length > 2 ? "critical" : overdueMilestones.length > 0 ? "warning" : "positive"}
          icon={
            <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" /><path d="M12 6v6l4 2" />
            </svg>
          }
        />
      </div>

      {/* ── Charts Row 1: Phase Distribution + Ticket Priority ──── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Projects by Phase */}
        <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden">
          <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
            <h3 className="font-bold text-navy-900">Projects by Phase</h3>
            <p className="text-xs text-navy-500">Active projects grouped by delivery phase</p>
          </div>
          <div className="p-5">
            {phaseDistribution.length > 0 ? (
              <AccPieChart
                data={phaseDistribution}
                height={260}
                innerRadius={50}
                outerRadius={95}
                colors={["#3b82f6", "#8b5cf6", "#6366f1", "#06b6d4", "#f59e0b", "#ec4899", "#10b981", "#64748b"]}
              />
            ) : (
              <div className="flex items-center justify-center h-[260px] text-sm text-navy-400">
                No active projects to display
              </div>
            )}
          </div>
        </div>

        {/* Ticket Priority Breakdown */}
        <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden">
          <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
            <h3 className="font-bold text-navy-900">Open Tickets by Priority</h3>
            <p className="text-xs text-navy-500">ITSM service desk load distribution</p>
          </div>
          <div className="p-5">
            {ticketPriorityBreakdown.length > 0 ? (
              <AccBarChart
                data={ticketPriorityBreakdown}
                bars={[{ dataKey: "value", name: "Tickets", color: "#3b82f6" }]}
                height={260}
                showLegend={false}
              />
            ) : (
              <div className="flex items-center justify-center h-[260px] text-sm text-navy-400">
                No open tickets
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Charts Row 2: Budget vs Actual + Monthly Trend ──────── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Budget vs Actual Cost */}
        <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden">
          <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
            <h3 className="font-bold text-navy-900">Budget vs Actual Cost</h3>
            <p className="text-xs text-navy-500">
              Planned budget vs timesheet-derived cost · {scopeNote.toLowerCase()}
            </p>
          </div>
          <div className="p-5">
            {costBarData.length > 0 ? (
              <AccComposedChart
                data={costBarData}
                bars={[
                  { dataKey: "budget", name: "Budget", color: "#3b82f6", radius: 4 },
                  { dataKey: "actual", name: "Actual Cost", color: "#f59e0b", radius: 4 },
                ]}
                lines={[
                  { dataKey: "variance", name: "Variance", color: "#10b981" },
                ]}
                height={280}
                formatValue={(v) => {
                  if (v >= 10000000) return `₹${(v / 10000000).toFixed(1)}Cr`;
                  if (v >= 100000) return `₹${(v / 100000).toFixed(1)}L`;
                  if (v >= 1000) return `₹${(v / 1000).toFixed(0)}K`;
                  return `₹${v}`;
                }}
              />
            ) : (
              <div className="flex items-center justify-center h-[280px] text-sm text-navy-400">
                No cost data available
              </div>
            )}
          </div>
        </div>

        {/* Monthly Ticket Trend */}
        <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden">
          <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
            <h3 className="font-bold text-navy-900">Ticket Volume Trend</h3>
            <p className="text-xs text-navy-500">Created vs resolved tickets over recent months</p>
          </div>
          <div className="p-5">
            {monthlyTicketTrend.length > 0 ? (
              <AccLineChart
                data={monthlyTicketTrend}
                lines={[
                  { dataKey: "created", name: "Created", color: "#ef4444" },
                  { dataKey: "resolved", name: "Resolved", color: "#10b981" },
                ]}
                xKey="month"
                height={280}
              />
            ) : (
              <div className="flex items-center justify-center h-[280px] text-sm text-navy-400">
                No ticket data for trend
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Bottom Row: Cost Bars + Upcoming Milestones ──────────── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Col: Project Cost Bars */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden">
            <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
              <h3 className="font-bold text-navy-900">Project Cost Analysis</h3>
              <p className="text-xs text-navy-500">
                Actual cost (Timesheets) vs Planned Budget · {scopeNote.toLowerCase()}
              </p>
            </div>
            <div className="p-5 space-y-6">
              {costData.map(c => (
                <div key={c.projectId} className="space-y-2">
                  <div className="flex justify-between items-end">
                    <div>
                      <Link href={`/pmt/${c.code || c.projectId}`} className="font-bold text-sm text-navy-900 hover:text-blue-600 transition-colors">
                        {c.code}: {c.name}
                      </Link>
                    </div>
                    <div className="text-right">
                      <span className={`text-xs font-bold ${c.consumedPercent > 100 ? "text-rose-600 font-extrabold" : "text-navy-900"}`}>
                        {formatCurrency(c.actualCost)}
                      </span>
                      <span className="text-xs text-navy-400 mx-1">/</span>
                      <span className="text-xs text-navy-500">{formatCurrency(c.budget)}</span>
                    </div>
                  </div>
                  <div className="w-full bg-navy-50 rounded-full h-2.5 overflow-hidden border border-navy-500/5">
                    <div 
                      className={`h-full rounded-full transition-all duration-500 ${c.consumedPercent > 90 ? 'bg-red-500' : c.consumedPercent > 75 ? 'bg-amber-400' : 'bg-green-500'}`} 
                      style={{ width: `${Math.min(c.consumedPercent, 100)}%` }} 
                    />
                  </div>
                  {c.consumedPercent > 100 && (
                    <p className="text-[10px] text-red-600 font-bold uppercase tracking-wider text-right">Budget Exceeded by {formatCurrency(c.actualCost - c.budget)}</p>
                  )}
                </div>
              ))}
              {costData.length === 0 && (
                <p className="text-sm text-navy-500 text-center py-4">
                  {financeScope === "all"
                    ? "No active projects found."
                    : "You are not the named project manager on any active project. Budgets and costs are shown only to a project's own PM and to administrators."}
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Right Col: Timeline */}
        <div className="space-y-6">
          <div className="bg-white rounded-xl border border-navy-500/10 shadow-sm overflow-hidden flex flex-col h-full">
            <div className="bg-navy-50/50 px-5 py-4 border-b border-navy-500/10">
              <h3 className="font-bold text-navy-900">Upcoming Deliverables</h3>
              <p className="text-xs text-navy-500">Next 5 pending milestones</p>
            </div>
            <div className="p-5 flex-1 relative">
              <div className="absolute top-5 bottom-5 left-7 w-px bg-navy-500/10"></div>
              <div className="space-y-6 relative z-10">
                {upcomingMilestones.map((m) => {
                  const proj = projects.find(p => p.id === m.project_id);
                  const isOverdue = new Date(m.due_date) < new Date();
                  return (
                    <div key={m.id} className="flex gap-4">
                      <div className={`w-4 h-4 rounded-full mt-1 border-2 bg-white flex-shrink-0 ${isOverdue ? 'border-red-500' : 'border-blue-500'}`} />
                      <div>
                        <p className={`text-xs font-bold mb-1 ${isOverdue ? 'text-red-600' : 'text-blue-600'}`}>
                          {formatDate(m.due_date)} {isOverdue && "(Overdue)"}
                        </p>
                        <h4 className="font-bold text-sm text-navy-900 leading-tight">{m.name}</h4>
                        <Link href={`/pmt/${proj?.code || proj?.id}`} className="text-xs text-navy-500 hover:text-navy-900 transition-colors mt-0.5 block">
                          {proj?.code}
                        </Link>
                      </div>
                    </div>
                  );
                })}
                {upcomingMilestones.length === 0 && (
                  <div className="text-center py-10 text-navy-400 text-sm">No upcoming milestones</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
