"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { formatCurrency, formatDate } from "@/lib/utils";
import { PmtHeaderTabs } from "@/components/layout/PmtHeaderTabs";
import { StatCard } from "@/components/ui/Card";
import {
  AccPieChart,
  AccBarChart,
  AccComposedChart,
  AccLineChart,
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

type HealthSummaryRow = {
  total: number;
  overdue: number;
  delayed: number;
  on_track: number;
  closed: number;
};

function HealthMiniBar({ row }: { row: HealthSummaryRow }) {
  if (row.total <= 0) return null;
  const pct = (n: number) => `${Math.max(0, (n / row.total) * 100).toFixed(1)}%`;
  return (
    <div className="mt-1 flex h-1.5 w-24 overflow-hidden rounded-full bg-neutral-100">
      {row.on_track > 0 && (
        <div className="bg-emerald-500" style={{ width: pct(row.on_track) }} title={`On Track: ${row.on_track}`} />
      )}
      {row.delayed > 0 && (
        <div className="bg-amber-400" style={{ width: pct(row.delayed) }} title={`Delayed: ${row.delayed}`} />
      )}
      {row.overdue > 0 && (
        <div className="bg-red-500" style={{ width: pct(row.overdue) }} title={`Overdue: ${row.overdue}`} />
      )}
      {row.closed > 0 && (
        <div className="bg-slate-300" style={{ width: pct(row.closed) }} title={`Closed: ${row.closed}`} />
      )}
    </div>
  );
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

export function DashboardClient({
  projects,
  milestones,
  costData,
  financeScope = "managed",
  phaseDistribution = [],
  monthlyTicketTrend = [],
  ticketPriorityBreakdown = [],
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
    pmHealth: Array<{ pmKey: string; pmName: string; total: number; overdue: number; delayed: number; on_track: number; closed: number }>;
    ams: { count: number; tickets: number; billing: number };
    incompleteCount: number;
    inactiveUsers: Array<{ id: string; fullName: string; email: string; lastLoginAt: string | null }>;
    utilAsOfDate?: string;
    avgUtilisation?: number;
    benchResources?: Array<{
      employeeId: string;
      fullName: string;
      department: string | null;
      totalPercent: number;
      projects?: Array<{ projectId: string; projectCode: string; projectName: string; allocationPercent: number; startDate: string | null; endDate: string | null }>;
    }>;
    underUtilisedResources?: Array<{
      employeeId: string;
      fullName: string;
      department: string | null;
      totalPercent: number;
      projects?: Array<{ projectId: string; projectCode: string; projectName: string; allocationPercent: number; startDate: string | null; endDate: string | null }>;
    }>;
    fullyUtilisedResources?: Array<{
      employeeId: string;
      fullName: string;
      department: string | null;
      totalPercent: number;
      projects?: Array<{ projectId: string; projectCode: string; projectName: string; allocationPercent: number; startDate: string | null; endDate: string | null }>;
    }>;
    overUtilisedResources?: Array<{
      employeeId: string;
      fullName: string;
      department: string | null;
      totalPercent: number;
      projects?: Array<{ projectId: string; projectCode: string; projectName: string; allocationPercent: number; startDate: string | null; endDate: string | null }>;
    }>;
  };
}) {
  const [companyFilter, setCompanyFilter] = useState("");
  const [pmFilter, setPmFilter] = useState("");
  const [utilTab, setUtilTab] = useState<"all" | "over" | "full" | "under" | "bench">("all");
  const [utilSearch, setUtilSearch] = useState("");
  const [expandedUtilIds, setExpandedUtilIds] = useState<Set<string>>(new Set());

  const scopeNote = financeScope === "all" ? "All active projects" : "Projects you manage";
  const activeCount = projects.filter((p) => p.status === "active").length;
  const totalBudget = costData.reduce((acc, c) => acc + c.budget, 0);
  const totalBurned = costData.reduce((acc, c) => acc + c.actualCost, 0);
  const totalBurnedPercent = totalBudget > 0 ? (totalBurned / totalBudget) * 100 : 0;

  const pendingMilestones = milestones.filter((m) => m.status !== "completed");
  const upcomingMilestones = pendingMilestones.slice(0, 5);
  const overdueMilestones = pendingMilestones.filter((m) => new Date(m.due_date) < new Date());

  // Cost bar data for the composed chart
  const costBarData = costData.slice(0, 8).map((c) => ({
    name: c.code,
    budget: c.budget,
    actual: c.actualCost,
    variance: c.budget - c.actualCost,
  }));

  const canSeeFinancials = (userRole === "admin" || costData.length > 0) && userRole !== "client";

  const totalPortfolioProjects = executiveKpis
    ? executiveKpis.healthCounts.on_track +
      executiveKpis.healthCounts.delayed +
      executiveKpis.healthCounts.overdue +
      executiveKpis.healthCounts.closed
    : 0;

  const pctOfTotal = (count: number) =>
    totalPortfolioProjects > 0 ? `${Math.round((count / totalPortfolioProjects) * 100)}% of portfolio` : "0%";

  const filteredCompanies = useMemo(() => {
    if (!executiveKpis) return [];
    const q = companyFilter.trim().toLowerCase();
    if (!q) return executiveKpis.companyHealth;
    return executiveKpis.companyHealth.filter((c) => c.company.toLowerCase().includes(q));
  }, [executiveKpis, companyFilter]);

  const filteredPms = useMemo(() => {
    if (!executiveKpis) return [];
    const q = pmFilter.trim().toLowerCase();
    if (!q) return executiveKpis.pmHealth;
    return executiveKpis.pmHealth.filter((p) => p.pmName.toLowerCase().includes(q));
  }, [executiveKpis, pmFilter]);

  return (
    <div className="space-y-6 pb-8">
      {/* PMT High-Level Tabs */}
      <PmtHeaderTabs
        title="Portfolio Dashboard"
        subtitle="Executive overview of delivery health, resource utilisation, financials, and milestones"
        userRole={userRole}
      />

      {/* ── Band 1: Portfolio Health & Governance KPIs ───────────── */}
      {executiveKpis && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SectionLabel>Portfolio Health &amp; Governance</SectionLabel>
            <div className="flex items-center gap-2 text-[11px] font-medium text-navy-500">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 border border-navy-900/10 shadow-2xs">
                <span className="h-2 w-2 rounded-full bg-indigo-500" />
                Group: <strong className="text-navy-900">{executiveKpis.classCounts.group}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 border border-navy-900/10 shadow-2xs">
                <span className="h-2 w-2 rounded-full bg-slate-400" />
                Non-Group: <strong className="text-navy-900">{executiveKpis.classCounts.non_group}</strong>
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
            <StatCard
              label="On Track"
              value={executiveKpis.healthCounts.on_track}
              accentTop="#10b981"
              hint={pctOfTotal(executiveKpis.healthCounts.on_track)}
              tone="positive"
              icon={
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" /><polyline points="22 4 12 14.01 9 11.01" />
                </svg>
              }
            />
            <StatCard
              label="Delayed"
              value={executiveKpis.healthCounts.delayed}
              accentTop="#f59e0b"
              hint={pctOfTotal(executiveKpis.healthCounts.delayed)}
              tone="warning"
              icon={
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
              }
            />
            <StatCard
              label="Overdue"
              value={executiveKpis.healthCounts.overdue}
              accentTop="#ef4444"
              hint={pctOfTotal(executiveKpis.healthCounts.overdue)}
              tone={executiveKpis.healthCounts.overdue > 0 ? "critical" : "default"}
              icon={
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                  <line x1="12" y1="9" x2="12" y2="13" /><line x1="12" y1="17" x2="12.01" y2="17" />
                </svg>
              }
            />
            <StatCard
              label="Closed"
              value={executiveKpis.healthCounts.closed}
              accentTop="#64748b"
              hint={pctOfTotal(executiveKpis.healthCounts.closed)}
              tone="default"
              icon={
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 12l2 2 4-4" />
                </svg>
              }
            />
            <Link href="/pmt?view=ams" className="block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-navy-500">
              <StatCard
                label="AMS Projects"
                value={executiveKpis.ams.count}
                accentTop="#6366f1"
                hint={`${executiveKpis.ams.tickets} tickets →`}
                tone="default"
                className="h-full hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer"
                icon={
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 2L2 7l10 5 10-5-10-5z" /><path d="M2 17l10 5 10-5" /><path d="M2 12l10 5 10-5" />
                  </svg>
                }
              />
            </Link>
            <Link href="/pmt?view=incomplete" className="block rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-navy-500">
              <StatCard
                label="Incomplete Info"
                value={executiveKpis.incompleteCount}
                accentTop={executiveKpis.incompleteCount > 0 ? "#f97316" : "#10b981"}
                hint="Review missing fields →"
                tone={executiveKpis.incompleteCount > 0 ? "warning" : "positive"}
                className="h-full hover:-translate-y-0.5 hover:shadow-md transition-all cursor-pointer"
                icon={
                  <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="12" y1="18" x2="12" y2="12" /><line x1="12" y1="9" x2="12.01" y2="9" />
                  </svg>
                }
              />
            </Link>
          </div>

          {/* Visual Portfolio Health Distribution Strip */}
          {totalPortfolioProjects > 0 && (
            <div className="bg-white rounded-xl border border-navy-900/8 px-4 py-3 shadow-2xs flex flex-col sm:flex-row sm:items-center gap-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-navy-500 shrink-0">
                Overall Health Split ({totalPortfolioProjects})
              </span>
              <div className="flex-1 h-2.5 rounded-full bg-neutral-100 overflow-hidden flex">
                {executiveKpis.healthCounts.on_track > 0 && (
                  <div
                    className="bg-emerald-500 transition-all"
                    style={{ width: `${(executiveKpis.healthCounts.on_track / totalPortfolioProjects) * 100}%` }}
                    title={`On Track: ${executiveKpis.healthCounts.on_track}`}
                  />
                )}
                {executiveKpis.healthCounts.delayed > 0 && (
                  <div
                    className="bg-amber-400 transition-all"
                    style={{ width: `${(executiveKpis.healthCounts.delayed / totalPortfolioProjects) * 100}%` }}
                    title={`Delayed: ${executiveKpis.healthCounts.delayed}`}
                  />
                )}
                {executiveKpis.healthCounts.overdue > 0 && (
                  <div
                    className="bg-red-500 transition-all"
                    style={{ width: `${(executiveKpis.healthCounts.overdue / totalPortfolioProjects) * 100}%` }}
                    title={`Overdue: ${executiveKpis.healthCounts.overdue}`}
                  />
                )}
                {executiveKpis.healthCounts.closed > 0 && (
                  <div
                    className="bg-slate-400 transition-all"
                    style={{ width: `${(executiveKpis.healthCounts.closed / totalPortfolioProjects) * 100}%` }}
                    title={`Closed: ${executiveKpis.healthCounts.closed}`}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-navy-600 shrink-0">
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-500" /> On Track</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-amber-400" /> Delayed</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-red-500" /> Overdue</span>
                <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-slate-400" /> Closed</span>
              </div>
            </div>
          )}
        </section>
      )}

      {/* ── Band 2: Delivery & Financial Pulse ───────────────────── */}
      <section className="space-y-3">
        <SectionLabel>Delivery &amp; Financial Pulse</SectionLabel>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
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
                hint={`${milestones.filter((m) => m.status === "completed").length} completed`}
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
      </section>

      {/* ── Band 3: Company-wise & PM-wise Project Health ────────── */}
      {executiveKpis && (
        <section className="space-y-3">
          <SectionLabel>Delivery Health Breakdown</SectionLabel>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* Company-wise Health */}
            <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow flex flex-col overflow-hidden">
              <div className="px-5 py-4 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">Company-wise Project Health</h3>
                  <p className="text-[11px] text-navy-400 mt-0.5">
                    {executiveKpis.companyHealth.length} companies tracked
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    value={companyFilter}
                    onChange={(e) => setCompanyFilter(e.target.value)}
                    placeholder="Filter company..."
                    className="w-36 rounded-lg border border-navy-900/10 bg-neutral-50/60 px-2.5 py-1 text-xs text-navy-800 placeholder:text-navy-400 focus:border-navy-400 focus:bg-white focus:outline-none"
                  />
                  <Link href="/pmt" className="text-xs font-semibold text-navy-600 hover:text-navy-900 hover:underline whitespace-nowrap">
                    Projects →
                  </Link>
                </div>
              </div>
              <div className="max-h-[340px] overflow-y-auto px-5 pb-3">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white/95 backdrop-blur-xs z-10">
                    <tr className="text-[10px] uppercase tracking-wider text-navy-400 border-b border-neutral-100">
                      <th className="text-left py-2.5 font-semibold">Company</th>
                      <th className="text-right py-2.5 font-semibold">Total</th>
                      <th className="text-right py-2.5 font-semibold text-emerald-700">On Track</th>
                      <th className="text-right py-2.5 font-semibold text-amber-700">Delayed</th>
                      <th className="text-right py-2.5 font-semibold text-red-700">Overdue</th>
                      <th className="text-right py-2.5 font-semibold text-slate-600">Closed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {filteredCompanies.map((c) => (
                      <tr key={c.company} className="hover:bg-navy-50/40 transition-colors">
                        <td className="py-2.5 pr-2">
                          <div className="font-semibold text-navy-900 truncate max-w-[190px]" title={c.company}>
                            {c.company}
                          </div>
                          <HealthMiniBar row={c} />
                        </td>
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
                    {filteredCompanies.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-navy-400">
                          No matching companies
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* PM-wise Health */}
            <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow flex flex-col overflow-hidden">
              <div className="px-5 py-4 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">PM-wise Project Health</h3>
                  <p className="text-[11px] text-navy-400 mt-0.5">
                    Delivery health grouped by Project Manager
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="search"
                    value={pmFilter}
                    onChange={(e) => setPmFilter(e.target.value)}
                    placeholder="Filter PM..."
                    className="w-32 rounded-lg border border-navy-900/10 bg-neutral-50/60 px-2.5 py-1 text-xs text-navy-800 placeholder:text-navy-400 focus:border-navy-400 focus:bg-white focus:outline-none"
                  />
                  <Link href="/pmt?reset=1" className="text-xs font-semibold text-navy-600 hover:text-navy-900 hover:underline whitespace-nowrap">
                    View all →
                  </Link>
                </div>
              </div>
              <div className="max-h-[340px] overflow-y-auto px-5 pb-3">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-white/95 backdrop-blur-xs z-10">
                    <tr className="text-[10px] uppercase tracking-wider text-navy-400 border-b border-neutral-100">
                      <th className="text-left py-2.5 font-semibold">Project Manager</th>
                      <th className="text-right py-2.5 font-semibold">Total</th>
                      <th className="text-right py-2.5 font-semibold text-emerald-700">On Track</th>
                      <th className="text-right py-2.5 font-semibold text-amber-700">Delayed</th>
                      <th className="text-right py-2.5 font-semibold text-red-700">Overdue</th>
                      <th className="text-right py-2.5 font-semibold text-slate-600">Closed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {filteredPms.map((pm) => {
                      const pmQuery = `pm=${encodeURIComponent(pm.pmKey)}`;
                      return (
                        <tr key={pm.pmName} className="hover:bg-navy-50/40 transition-colors">
                          <td className="py-2.5 pr-2">
                            <Link
                              href={`/pmt?${pmQuery}`}
                              className="font-semibold text-navy-900 hover:text-blue-600 hover:underline truncate max-w-[190px] block"
                              title={`View all projects for ${pm.pmName}`}
                            >
                              {pm.pmName}
                            </Link>
                            <HealthMiniBar row={pm} />
                          </td>
                          <td className="py-2.5 text-right font-bold tabular-nums">
                            <Link
                              href={`/pmt?${pmQuery}`}
                              className="text-navy-800 hover:text-blue-600 hover:underline"
                              title={`View all ${pm.total} projects for ${pm.pmName}`}
                            >
                              {pm.total}
                            </Link>
                          </td>
                          <td className="py-2.5 text-right tabular-nums">
                            {pm.on_track > 0 ? (
                              <Link
                                href={`/pmt?${pmQuery}&health=on_track`}
                                className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 font-semibold hover:ring-1 hover:ring-emerald-400 transition"
                                title={`View ${pm.on_track} On Track projects for ${pm.pmName}`}
                              >
                                {pm.on_track}
                              </Link>
                            ) : <span className="text-navy-300">0</span>}
                          </td>
                          <td className="py-2.5 text-right tabular-nums">
                            {pm.delayed > 0 ? (
                              <Link
                                href={`/pmt?${pmQuery}&health=delayed`}
                                className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-700 font-semibold hover:ring-1 hover:ring-amber-400 transition"
                                title={`View ${pm.delayed} Delayed projects for ${pm.pmName}`}
                              >
                                {pm.delayed}
                              </Link>
                            ) : <span className="text-navy-300">0</span>}
                          </td>
                          <td className="py-2.5 text-right tabular-nums">
                            {pm.overdue > 0 ? (
                              <Link
                                href={`/pmt?${pmQuery}&health=overdue`}
                                className="inline-flex items-center justify-center min-w-[22px] px-1.5 py-0.5 rounded-full bg-red-50 text-red-700 font-bold hover:ring-1 hover:ring-red-400 transition"
                                title={`View ${pm.overdue} Overdue projects for ${pm.pmName}`}
                              >
                                {pm.overdue}
                              </Link>
                            ) : <span className="text-navy-300">0</span>}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-slate-500">
                            {pm.closed > 0 ? (
                              <Link
                                href={`/pmt?${pmQuery}&health=closed`}
                                className="hover:text-navy-900 hover:underline"
                                title={`View ${pm.closed} Closed projects for ${pm.pmName}`}
                              >
                                {pm.closed}
                              </Link>
                            ) : <span className="text-navy-300">0</span>}
                          </td>
                        </tr>
                      );
                    })}
                    {filteredPms.length === 0 && (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-navy-400">
                          No matching project managers
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ── Band 4: Analytics & Trends ───────────────────────────── */}
      <section className="space-y-4">
        <SectionLabel>Portfolio Analytics &amp; Service Desk</SectionLabel>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Projects by Phase */}
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-navy-900">Projects by Phase</h3>
                <p className="text-[11px] text-navy-400 mt-0.5">Active projects grouped by delivery phase</p>
              </div>
              <span className="rounded-full bg-navy-50 px-2.5 py-0.5 text-[11px] font-semibold text-navy-600">
                {phaseDistribution.reduce((s, x) => s + x.value, 0)} projects
              </span>
            </div>
            <div className="p-5">
              {phaseDistribution.length > 0 ? (
                <AccPieChart
                  data={phaseDistribution}
                  height={260}
                  innerRadius={52}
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
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-navy-900">Open Tickets by Priority</h3>
                <p className="text-[11px] text-navy-400 mt-0.5">ITSM service desk load distribution</p>
              </div>
              <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700">
                {ticketPriorityBreakdown.reduce((s, x) => s + x.value, 0)} open
              </span>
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

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Budget vs Actual Cost */}
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-100">
              <h3 className="text-sm font-bold text-navy-900">Budget vs Actual Cost</h3>
              <p className="text-[11px] text-navy-400 mt-0.5">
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
          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden">
            <div className="px-5 py-4 border-b border-neutral-100">
              <h3 className="text-sm font-bold text-navy-900">Ticket Volume Trend</h3>
              <p className="text-[11px] text-navy-400 mt-0.5">Created vs resolved tickets over recent months</p>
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
      </section>

      {/* ── Band 5: Cost Analysis + Upcoming Deliverables ────────── */}
      <section className="space-y-3">
        <SectionLabel>Cost Burn &amp; Deliverables</SectionLabel>
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          {/* Left Col: Project Cost Bars */}
          <div className="lg:col-span-2">
            <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden h-full">
              <div className="px-5 py-4 border-b border-neutral-100 flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-navy-900">Project Cost Analysis</h3>
                  <p className="text-[11px] text-navy-400 mt-0.5">
                    Actual cost (Timesheets) vs Planned Budget · {scopeNote.toLowerCase()}
                  </p>
                </div>
                <span className="text-xs font-semibold tabular-nums text-navy-600">
                  {costData.length} tracked
                </span>
              </div>
              <div className="p-5 space-y-5 max-h-[380px] overflow-y-auto">
                {costData.map((c) => (
                  <div key={c.projectId} className="space-y-1.5">
                    <div className="flex justify-between items-baseline gap-3">
                      <Link href={`/pmt/${c.code || c.projectId}`} className="font-semibold text-sm text-navy-900 hover:text-blue-600 transition-colors truncate">
                        <span className="font-mono text-xs text-navy-500 mr-1.5">{c.code}</span>
                        {c.name}
                      </Link>
                      <div className="text-right shrink-0 tabular-nums">
                        <span className={`text-xs font-bold ${c.consumedPercent > 100 ? "text-rose-600" : "text-navy-900"}`}>
                          {formatCurrency(c.actualCost)}
                        </span>
                        <span className="text-xs text-navy-400 mx-1">/</span>
                        <span className="text-xs text-navy-500">{formatCurrency(c.budget)}</span>
                        <span className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-neutral-100 text-navy-600">
                          {c.consumedPercent.toFixed(0)}%
                        </span>
                      </div>
                    </div>
                    <div className="w-full bg-navy-50 rounded-full h-2 overflow-hidden border border-navy-900/5">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          c.consumedPercent > 90 ? "bg-red-500" : c.consumedPercent > 75 ? "bg-amber-400" : "bg-emerald-500"
                        }`}
                        style={{ width: `${Math.min(c.consumedPercent, 100)}%` }}
                      />
                    </div>
                    {c.consumedPercent > 100 && (
                      <p className="text-[10px] text-red-600 font-bold uppercase tracking-wider text-right">
                        Budget Exceeded by {formatCurrency(c.actualCost - c.budget)}
                      </p>
                    )}
                  </div>
                ))}
                {costData.length === 0 && (
                  <p className="text-sm text-navy-500 text-center py-6">
                    {financeScope === "all"
                      ? "No active projects found."
                      : "You are not the named project manager on any active project. Budgets and costs are shown only to a project's own PM and to administrators."}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Right Col: Timeline */}
          <div>
            <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs hover:shadow-sm transition-shadow overflow-hidden flex flex-col h-full">
              <div className="px-5 py-4 border-b border-neutral-100">
                <h3 className="text-sm font-bold text-navy-900">Upcoming Deliverables</h3>
                <p className="text-[11px] text-navy-400 mt-0.5">Next 5 pending milestones</p>
              </div>
              <div className="p-5 flex-1 relative">
                {upcomingMilestones.length > 0 && (
                  <div className="absolute top-6 bottom-6 left-[27px] w-px bg-navy-900/10" />
                )}
                <div className="space-y-5 relative z-10">
                  {upcomingMilestones.map((m) => {
                    const proj = projects.find((p) => p.id === m.project_id);
                    const isOverdue = new Date(m.due_date) < new Date();
                    return (
                      <div key={m.id} className="flex gap-3.5">
                        <div className={`w-3.5 h-3.5 rounded-full mt-1 border-2 bg-white shrink-0 ${isOverdue ? "border-red-500" : "border-blue-500"}`} />
                        <div className="min-w-0">
                          <p className={`text-[11px] font-bold mb-0.5 ${isOverdue ? "text-red-600" : "text-blue-600"}`}>
                            {formatDate(m.due_date)} {isOverdue && "· Overdue"}
                          </p>
                          <h4 className="font-semibold text-sm text-navy-900 leading-snug">{m.name}</h4>
                          <Link href={`/pmt/${proj?.code || proj?.id}`} className="text-xs text-navy-500 hover:text-navy-900 transition-colors mt-0.5 inline-block font-mono">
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
      </section>

      {/* ── Band 6: Resource & Account Governance (Admin only) ───── */}
      {userRole === "admin" &&
        executiveKpis &&
        ((executiveKpis.benchResources && executiveKpis.benchResources.length > 0) ||
          (executiveKpis.underUtilisedResources && executiveKpis.underUtilisedResources.length > 0) ||
          (executiveKpis.fullyUtilisedResources && executiveKpis.fullyUtilisedResources.length > 0) ||
          (executiveKpis.overUtilisedResources && executiveKpis.overUtilisedResources.length > 0) ||
          executiveKpis.inactiveUsers.length > 0) && (() => {
          const overList = executiveKpis.overUtilisedResources ?? [];
          const fullList = executiveKpis.fullyUtilisedResources ?? [];
          const underList = executiveKpis.underUtilisedResources ?? [];
          const benchList = executiveKpis.benchResources ?? [];
          const allList = [...overList, ...fullList, ...underList, ...benchList];
          const activeUtilList =
            utilTab === "over"
              ? overList
              : utilTab === "full"
                ? fullList
                : utilTab === "under"
                  ? underList
                  : utilTab === "bench"
                    ? benchList
                    : allList;

          const qUtil = utilSearch.trim().toLowerCase();
          const filteredUtilList = qUtil
            ? activeUtilList.filter(
                (r) =>
                  r.fullName.toLowerCase().includes(qUtil) ||
                  r.employeeId.toLowerCase().includes(qUtil) ||
                  (r.department || "").toLowerCase().includes(qUtil)
              )
            : activeUtilList;

          return (
          <section className="space-y-3">
            <SectionLabel>Resource &amp; Account Governance</SectionLabel>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Resource Utilisation (Over, 100%, Under) */}
              {allList.length > 0 && (
                <div className="bg-white rounded-2xl border border-navy-900/10 p-5 shadow-xs hover:shadow-sm transition-shadow">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3 pb-3 border-b border-neutral-100">
                    <div>
                      <h3 className="text-sm font-bold text-navy-900">
                        Resource Utilisation
                      </h3>
                      <p className="text-[11px] text-navy-400 mt-0.5">
                        {executiveKpis?.utilAsOfDate ? `As of ${executiveKpis.utilAsOfDate} · ` : ""}
                        {executiveKpis?.avgUtilisation !== undefined ? `Avg ${executiveKpis.avgUtilisation}% · ` : ""}
                        Over-utilised, 100%, partly allocated, and bench
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <Link href="/pmt/allocation-report" className="text-xs font-semibold text-blue-700 hover:underline">
                        Full Report →
                      </Link>
                      <Link href="/admin/allocations" className="text-xs font-semibold text-navy-600 hover:underline">
                        Manage →
                      </Link>
                    </div>
                  </div>

                  {/* Filter pills + search */}
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setUtilTab("all")}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                          utilTab === "all"
                            ? "bg-navy-900 text-white"
                            : "bg-neutral-100 text-navy-600 hover:bg-neutral-200"
                        }`}
                      >
                        All ({allList.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setUtilTab("over")}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                          utilTab === "over"
                            ? "bg-red-600 text-white"
                            : "bg-red-50 text-red-700 hover:bg-red-100"
                        }`}
                      >
                        Over (&gt;100%) · {overList.length}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUtilTab("full")}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                          utilTab === "full"
                            ? "bg-emerald-600 text-white"
                            : "bg-emerald-50 text-emerald-700 hover:bg-emerald-100"
                        }`}
                      >
                        100% · {fullList.length}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUtilTab("under")}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                          utilTab === "under"
                            ? "bg-blue-600 text-white"
                            : "bg-blue-50 text-blue-700 hover:bg-blue-100"
                        }`}
                      >
                        Under (&lt;100%) · {underList.length}
                      </button>
                      <button
                        type="button"
                        onClick={() => setUtilTab("bench")}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold transition ${
                          utilTab === "bench"
                            ? "bg-amber-600 text-white"
                            : "bg-amber-50 text-amber-800 hover:bg-amber-100"
                        }`}
                      >
                        Bench (0%) · {benchList.length}
                      </button>
                    </div>
                    <input
                      type="search"
                      value={utilSearch}
                      onChange={(e) => setUtilSearch(e.target.value)}
                      placeholder="Search name or ID..."
                      className="h-7 w-full sm:w-44 rounded-lg border border-navy-900/15 px-2.5 text-[11px] text-navy-900 focus:border-navy-700 focus:outline-none"
                    />
                  </div>

                  <div className="max-h-72 overflow-y-auto divide-y divide-neutral-100 pr-1">
                    {filteredUtilList.map((r) => {
                      const hasProjects = Boolean(r.projects && r.projects.length > 0);
                      const isExpanded = expandedUtilIds.has(r.employeeId);
                      return (
                        <div key={`${r.employeeId}-${r.fullName}`} className="py-2">
                          <div
                            onClick={() => {
                              if (!hasProjects) return;
                              setExpandedUtilIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(r.employeeId)) next.delete(r.employeeId);
                                else next.add(r.employeeId);
                                return next;
                              });
                            }}
                            className={`flex items-center justify-between text-xs gap-3 ${hasProjects ? "cursor-pointer hover:bg-neutral-50/70 rounded px-1 -mx-1 py-0.5" : ""}`}
                          >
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
                              {hasProjects && (
                                <span className="text-[10px] text-navy-400 shrink-0">
                                  ({r.projects!.length} {r.projects!.length === 1 ? "proj" : "projs"} {isExpanded ? "▾" : "▸"})
                                </span>
                              )}
                            </div>
                            <span
                              className={
                                r.totalPercent > 100
                                  ? "text-[11px] font-bold text-red-700 bg-red-50 border border-red-200 px-2 py-0.5 rounded-full shrink-0"
                                  : r.totalPercent === 100
                                    ? "text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full shrink-0"
                                    : r.totalPercent === 0
                                      ? "text-[11px] font-bold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full shrink-0"
                                      : "text-[11px] font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded-full shrink-0"
                              }
                            >
                              {r.totalPercent > 100
                                ? `${r.totalPercent}% (Over)`
                                : r.totalPercent === 100
                                  ? "100% (Optimal)"
                                  : r.totalPercent === 0
                                    ? "0% (Bench)"
                                    : `${r.totalPercent}% allocated`}
                            </span>
                          </div>
                          {isExpanded && r.projects && r.projects.length > 0 && (
                            <div className="mt-1.5 ml-3 pl-3 border-l-2 border-navy-200 space-y-1">
                              {r.projects.map((p) => (
                                <div key={`${r.employeeId}-${p.projectId}`} className="flex items-center justify-between gap-2 text-[11px] text-navy-600">
                                  <Link href={`/pmt/${p.projectCode || p.projectId}?tab=team`} className="truncate hover:underline">
                                    <span className="font-mono font-semibold text-navy-800">{p.projectCode}</span>{" "}
                                    {p.projectName}
                                    {(p.startDate || p.endDate) && (
                                      <span className="text-navy-400 ml-1">
                                        ({p.startDate || "…"} → {p.endDate || "…"})
                                      </span>
                                    )}
                                  </Link>
                                  <span className="font-semibold text-navy-900 shrink-0">{p.allocationPercent}%</span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {filteredUtilList.length === 0 && (
                      <div className="py-8 text-center text-navy-400 text-xs">
                        No resources match this filter
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Inactive / Never Logged-in Users */}
              {executiveKpis.inactiveUsers.length > 0 && (
                <div className="bg-white rounded-2xl border border-navy-900/10 p-5 shadow-xs hover:shadow-sm transition-shadow">
                  <div className="flex items-center justify-between gap-2 mb-3 pb-3 border-b border-neutral-100">
                    <div>
                      <h3 className="text-sm font-bold text-navy-900">
                        Inactive Users (30+ Days or Never)
                      </h3>
                      <p className="text-[11px] text-navy-400 mt-0.5">
                        Active accounts with no recent sign-in activity
                      </p>
                    </div>
                    <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800 shrink-0">
                      {executiveKpis.inactiveUsers.length} users
                    </span>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-neutral-100 pr-1">
                    {executiveKpis.inactiveUsers.map((u) => (
                      <div key={u.id} className="flex items-center justify-between py-2 text-xs gap-3">
                        <div className="min-w-0">
                          <div className="font-semibold text-navy-900 truncate">{u.fullName}</div>
                          <div className="text-[11px] text-navy-400 truncate">{u.email}</div>
                        </div>
                        <span
                          className={
                            u.lastLoginAt
                              ? "text-[11px] font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full shrink-0"
                              : "text-[11px] font-semibold text-red-700 bg-red-50 px-2 py-0.5 rounded-full shrink-0"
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
          </section>
          );
        })()}
    </div>
  );
}
