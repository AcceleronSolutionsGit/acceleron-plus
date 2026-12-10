"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { StatCard } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Badge, CodeChip } from "@/components/ui/Badge";
import { cn } from "@/lib/utils";
import type {
  AllocationReport,
  AllocationState,
  AllocationPeriodReport,
  ProjectPeriodState,
} from "@/lib/allocations";

type Granularity = "daily" | "weekly" | "monthly" | "custom" | "all";
type StateFilter = "all" | "over" | "full" | "under" | "bench";
type SortKey = "employeeId" | "fullName" | "department" | "totalPercent";

const TIMELINE_TAG_META: Record<
  "past" | "upcoming" | "closed" | "inactive",
  { label: string; className: string }
> = {
  past: { label: "Past", className: "bg-neutral-100 text-neutral-600 border-neutral-200" },
  upcoming: { label: "Upcoming", className: "bg-blue-50 text-blue-700 border-blue-200" },
  closed: { label: "Closed", className: "bg-slate-100 text-slate-600 border-slate-200" },
  inactive: { label: "Inactive", className: "bg-amber-50 text-amber-700 border-amber-200" },
};

const STATE_BADGE: Record<
  AllocationState,
  { label: string; badge: "neutral" | "info" | "success" | "warning" | "critical" }
> = {
  bench: { label: "On Bench (0%)", badge: "warning" },
  under: { label: "Partly Allocated (<100%)", badge: "info" },
  full: { label: "100% Utilised", badge: "success" },
  over: { label: "Over-Allocated (>100%)", badge: "critical" },
};

function todayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function shiftDays(iso: string, delta: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function weekBounds(anchorIso: string): { from: string; to: string } {
  const [y, m, d] = anchorIso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dow = dt.getUTCDay();
  const mon = new Date(dt);
  mon.setUTCDate(mon.getUTCDate() + (dow === 0 ? -6 : 1 - dow));
  const sun = new Date(mon);
  sun.setUTCDate(sun.getUTCDate() + 6);
  return { from: mon.toISOString().slice(0, 10), to: sun.toISOString().slice(0, 10) };
}

function monthBounds(ym: string): { from: string; to: string } {
  const [y, m] = ym.split("-").map(Number);
  const start = new Date(Date.UTC(y, m - 1, 1));
  const end = new Date(Date.UTC(y, m, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function AllocationReportClient({ isAdmin = false }: { isAdmin?: boolean }) {
  const [reportTab, setReportTab] = useState<"utilisation" | "periods">("utilisation");
  const [granularity, setGranularity] = useState<Granularity>("daily");

  // Allocation Period Report state (Active / Delayed / Closed projects)
  const [periodReport, setPeriodReport] = useState<AllocationPeriodReport | null>(null);
  const [periodLoading, setPeriodLoading] = useState(false);
  const [periodError, setPeriodError] = useState("");
  const [periodStateFilter, setPeriodStateFilter] = useState<"all" | ProjectPeriodState>("all");
  const [periodFrom, setPeriodFrom] = useState("");
  const [periodTo, setPeriodTo] = useState("");
  const [periodSearch, setPeriodSearch] = useState("");
  const [exportingPeriods, setExportingPeriods] = useState<"xlsx" | "csv" | null>(null);
  const [exportingExcel, setExportingExcel] = useState(false);
  const [dayDate, setDayDate] = useState<string>(() => todayISO());
  const [weekAnchor, setWeekAnchor] = useState<string>(() => todayISO());
  const [monthValue, setMonthValue] = useState<string>(() => todayISO().slice(0, 7));
  const [customFrom, setCustomFrom] = useState<string>(() => todayISO().slice(0, 7) + "-01");
  const [customTo, setCustomTo] = useState<string>(() => todayISO());

  const [department, setDepartment] = useState("");
  const [location, setLocation] = useState("");
  const [search, setSearch] = useState("");
  const [stateFilter, setStateFilter] = useState<StateFilter>("all");
  const [sortKey, setSortKey] = useState<SortKey>("totalPercent");
  const [sortDesc, setSortDesc] = useState(true);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const [report, setReport] = useState<AllocationReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const activeRange = useMemo(() => {
    if (granularity === "daily") return { from: dayDate, to: dayDate };
    if (granularity === "weekly") return weekBounds(weekAnchor);
    if (granularity === "monthly") return monthBounds(monthValue);
    return {
      from: customFrom <= customTo ? customFrom : customTo,
      to: customFrom <= customTo ? customTo : customFrom,
    };
  }, [granularity, dayDate, weekAnchor, monthValue, customFrom, customTo]);

  const load = useCallback(async () => {
    if (granularity !== "all" && (!activeRange.from || !activeRange.to)) return;
    setLoading(true);
    setError("");
    try {
      const p = new URLSearchParams();
      if (granularity === "all") {
        p.set("allDates", "1");
      } else {
        p.set("from", activeRange.from);
        p.set("to", activeRange.to);
      }
      if (department) p.set("department", department);
      if (location) p.set("location", location);
      if (search.trim()) p.set("search", search.trim());

      const res = await fetch(`/api/reports/allocations?${p.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not load allocation report.");
        return;
      }
      setReport(data.report);
    } catch {
      setError("Failed to fetch allocation report.");
    } finally {
      setLoading(false);
    }
  }, [granularity, activeRange.from, activeRange.to, department, location, search]);

  useEffect(() => {
    const t = setTimeout(load, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, search]);

  const loadPeriods = useCallback(async () => {
    setPeriodLoading(true);
    setPeriodError("");
    try {
      const p = new URLSearchParams();
      if (periodStateFilter !== "all") p.set("projectState", periodStateFilter);
      if (periodFrom) p.set("from", periodFrom);
      if (periodTo) p.set("to", periodTo);
      if (periodSearch.trim()) p.set("search", periodSearch.trim());
      const res = await fetch(`/api/reports/allocations/periods?${p.toString()}`, { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPeriodError(data.error || "Could not load allocation period report.");
        return;
      }
      setPeriodReport(data.report);
    } catch {
      setPeriodError("Failed to fetch allocation period report.");
    } finally {
      setPeriodLoading(false);
    }
  }, [periodStateFilter, periodFrom, periodTo, periodSearch]);

  useEffect(() => {
    if (reportTab !== "periods") return;
    const t = setTimeout(loadPeriods, periodSearch ? 250 : 0);
    return () => clearTimeout(t);
  }, [reportTab, loadPeriods, periodSearch]);

  const exportPeriods = async (format: "xlsx" | "csv") => {
    setExportingPeriods(format);
    try {
      const p = new URLSearchParams({ format });
      if (periodStateFilter !== "all") p.set("projectState", periodStateFilter);
      if (periodFrom) p.set("from", periodFrom);
      if (periodTo) p.set("to", periodTo);
      if (periodSearch.trim()) p.set("search", periodSearch.trim());
      const res = await fetch(`/api/reports/allocations/periods?${p.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `allocation_periods_${todayISO()}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExportingPeriods(null);
    }
  };

  useEffect(() => {
    const onFocus = () => load();
    const onVisibility = () => {
      if (document.visibilityState === "visible") load();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [load]);

  const filteredRows = useMemo(() => {
    if (!report) return [];
    let list = report.rows;
    if (stateFilter !== "all") {
      list = list.filter((r) => r.state === stateFilter);
    }
    const dir = sortDesc ? -1 : 1;
    return [...list].sort((a, b) => {
      if (sortKey === "totalPercent") return (a.totalPercent - b.totalPercent) * dir;
      return String(a[sortKey] ?? "").localeCompare(String(b[sortKey] ?? "")) * dir;
    });
  }, [report, stateFilter, sortKey, sortDesc]);

  const stateCounts = useMemo(() => {
    const counts = { all: 0, over: 0, full: 0, under: 0, bench: 0 };
    if (!report) return counts;
    counts.all = report.rows.length;
    for (const r of report.rows) {
      counts[r.state] += 1;
    }
    return counts;
  }, [report]);

  const toggleExpand = (empId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(empId)) next.delete(empId);
      else next.add(empId);
      return next;
    });
  };

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) setSortDesc((d) => !d);
    else {
      setSortKey(key);
      setSortDesc(key === "totalPercent");
    }
  };

  const exportCsv = () => {
    if (!filteredRows.length) return;
    const header = [
      "Employee ID",
      "Full Name",
      "Department",
      "Location",
      "Designation",
      "From",
      "To",
      "Effective Allocation %",
      "Status",
      "Project Count",
      "Projects",
    ];
    const escape = (v: unknown) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      header.map(escape).join(","),
      ...filteredRows.map((r) =>
        [
          r.employeeId,
          r.fullName,
          r.department || "",
          r.location || "",
          r.designation || "",
          granularity === "all" ? "All Active" : activeRange.from,
          granularity === "all" ? "All Active" : activeRange.to,
          r.totalPercent,
          STATE_BADGE[r.state].label,
          r.projects.length,
          r.projects
            .map((p) => `${p.projectCode} (${p.allocationPercent}% · ${p.startDate || "?"} to ${p.endDate || "?"})`)
            .join("; "),
        ]
          .map(escape)
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download =
      granularity === "all"
        ? "allocation_report_all_active.csv"
        : `allocation_report_${activeRange.from}_to_${activeRange.to}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportExcel = async () => {
    setExportingExcel(true);
    try {
      const p = new URLSearchParams({ format: "xlsx" });
      if (granularity === "all") {
        p.set("allDates", "1");
      } else {
        p.set("from", activeRange.from);
        p.set("to", activeRange.to);
      }
      if (department) p.set("department", department);
      if (location) p.set("location", location);
      if (search.trim()) p.set("search", search.trim());

      const res = await fetch(`/api/reports/allocations/export?${p.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        granularity === "all"
          ? "allocation_report_all_active.xlsx"
          : `allocation_report_${activeRange.from}_to_${activeRange.to}.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } finally {
      setExportingExcel(false);
    }
  };

  return (
    <div className="space-y-6 pb-8">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-navy-900 font-[family-name:var(--font-league-spartan)]">
            Employee Allocation Report
          </h1>
          <p className="text-sm text-navy-500 mt-0.5">
            Time-accurate resource allocation across active projects — Daily, Weekly, Monthly, or Custom Date Range.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (
            <Link href="/admin/allocations/import">
              <Button variant="secondary" size="sm">
                Upload Allocations
              </Button>
            </Link>
          )}
          <Link href="/admin/allocations">
            <Button variant="secondary" size="sm">
              Directory View
            </Button>
          </Link>
          {reportTab === "utilisation" ? (
            <>
              <Button variant="secondary" size="sm" onClick={exportCsv} disabled={filteredRows.length === 0}>
                Export CSV
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void exportExcel()}
                disabled={filteredRows.length === 0 || exportingExcel}
              >
                {exportingExcel ? "Exporting…" : "Export Excel"}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void exportPeriods("csv")}
                disabled={exportingPeriods !== null}
              >
                {exportingPeriods === "csv" ? "Exporting…" : "Export CSV"}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => void exportPeriods("xlsx")}
                disabled={exportingPeriods !== null}
              >
                {exportingPeriods === "xlsx" ? "Exporting…" : "Export Excel"}
              </Button>
            </>
          )}
        </div>
      </div>

      {/* Report Mode Switcher */}
      <div className="inline-flex rounded-xl border border-navy-900/12 bg-white p-1 shadow-2xs">
        <button
          type="button"
          onClick={() => setReportTab("utilisation")}
          className={cn(
            "px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
            reportTab === "utilisation"
              ? "bg-navy-900 text-white shadow-2xs"
              : "text-navy-600 hover:bg-navy-50 hover:text-navy-900"
          )}
        >
          Employee Utilisation
        </button>
        <button
          type="button"
          onClick={() => setReportTab("periods")}
          className={cn(
            "px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
            reportTab === "periods"
              ? "bg-navy-900 text-white shadow-2xs"
              : "text-navy-600 hover:bg-navy-50 hover:text-navy-900"
          )}
        >
          Allocation Period Report (Active / Delayed / Closed)
        </button>
      </div>

      {reportTab === "periods" ? (
        <div className="space-y-5">
          {/* Period Report Filter Bar */}
          <div className="bg-white rounded-2xl border border-navy-900/10 p-4 shadow-xs flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-xl border border-navy-900/12 bg-neutral-50 p-1">
              {(
                [
                  { id: "all", label: "All Projects" },
                  { id: "active", label: "Active" },
                  { id: "delayed", label: "Delayed" },
                  { id: "closed", label: "Closed" },
                ] as const
              ).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setPeriodStateFilter(s.id)}
                  className={cn(
                    "px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
                    periodStateFilter === s.id
                      ? "bg-navy-900 text-white shadow-2xs"
                      : "text-navy-600 hover:bg-white hover:text-navy-900"
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-navy-900/14 bg-white px-2.5">
              <input
                type="date"
                value={periodFrom}
                onChange={(e) => setPeriodFrom(e.target.value)}
                aria-label="Period from date"
                className="h-7 bg-transparent text-xs text-navy-800 focus:outline-none"
              />
              <span className="text-xs text-navy-400">→</span>
              <input
                type="date"
                value={periodTo}
                min={periodFrom || undefined}
                onChange={(e) => setPeriodTo(e.target.value)}
                aria-label="Period to date"
                className="h-7 bg-transparent text-xs text-navy-800 focus:outline-none"
              />
              {(periodFrom || periodTo) && (
                <button
                  type="button"
                  onClick={() => {
                    setPeriodFrom("");
                    setPeriodTo("");
                  }}
                  className="text-xs text-navy-400 hover:text-navy-900 cursor-pointer"
                >
                  ✕
                </button>
              )}
            </div>

            <input
              type="text"
              value={periodSearch}
              onChange={(e) => setPeriodSearch(e.target.value)}
              placeholder="Search employee, project code/name, or client…"
              className="flex-1 min-w-[220px] h-9 rounded-lg border border-navy-900/14 px-3 text-xs text-navy-900 focus:border-navy-700 focus:outline-none"
            />
          </div>

          {/* Period Report KPI Strip */}
          {periodReport && (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <StatCard label="Total Allocations" value={periodReport.summary.totalAllocations} accentTop="#1e2b58" />
              <StatCard label="Active Projects" value={periodReport.summary.activeProjects} tone="positive" accentTop="#10b981" />
              <StatCard label="Delayed Projects" value={periodReport.summary.delayedProjects} accentTop="#f59e0b" />
              <StatCard label="Closed Projects" value={periodReport.summary.closedProjects} accentTop="#64748b" />
              <StatCard label="Extended Past Planned End" value={periodReport.summary.extendedCount} accentTop="#ef4444" />
            </div>
          )}

          {periodError && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-xs text-red-700">
              {periodError}
            </div>
          )}

          <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden">
            {periodLoading && !periodReport ? (
              <div className="p-12 text-center text-sm text-navy-400">Loading allocation period report…</div>
            ) : !periodReport || periodReport.rows.length === 0 ? (
              <div className="p-12 text-center text-sm text-navy-400">No allocations match the current filters.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-neutral-50/80 border-b border-neutral-100 text-[10px] uppercase tracking-wider text-navy-500">
                      <th className="text-left py-3 px-4 font-semibold">Employee</th>
                      <th className="text-left py-3 px-4 font-semibold">Project</th>
                      <th className="text-left py-3 px-4 font-semibold">Project State</th>
                      <th className="text-left py-3 px-4 font-semibold">Planned / Actual End</th>
                      <th className="text-left py-3 px-4 font-semibold">Allocation Period</th>
                      <th className="text-right py-3 px-4 font-semibold">Alloc %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {periodReport.rows.map((r) => (
                      <tr key={r.assignmentId} className="hover:bg-navy-50/30 transition-colors">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2">
                            <CodeChip>{r.employeeId}</CodeChip>
                            <div>
                              <div className="font-semibold text-navy-900">{r.fullName}</div>
                              {r.department && <div className="text-[11px] text-navy-400">{r.department}</div>}
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <Link
                            href={`/pmt/${r.projectCode || r.projectId}?tab=team`}
                            className="font-mono font-bold text-blue-700 hover:underline"
                          >
                            {r.projectCode}
                          </Link>
                          <div className="font-medium text-navy-900">{r.projectName}</div>
                          {r.clientCompanyName && (
                            <div className="text-[11px] text-navy-400">{r.clientCompanyName}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge
                            variant={
                              r.projectState === "delayed"
                                ? "warning"
                                : r.projectState === "closed"
                                  ? "neutral"
                                  : "success"
                            }
                          >
                            {r.projectState === "delayed"
                              ? "Delayed"
                              : r.projectState === "closed"
                                ? "Closed"
                                : "Active"}
                          </Badge>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap tabular-nums text-navy-600">
                          <div>Planned: <span className="font-medium text-navy-900">{r.projectPlannedEndDate || "—"}</span></div>
                          {r.projectActualEndDate && (
                            <div className="text-[11px] text-slate-600">
                              Actual: <span className="font-semibold text-slate-900">{r.projectActualEndDate}</span>
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 tabular-nums">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium text-navy-900">
                              {r.startDate || "—"} → {r.endDate || "—"}
                            </span>
                            {r.isExtendedBeyondPlannedEnd && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300">
                                Extended
                              </span>
                            )}
                          </div>
                          {r.allocationPeriods && r.allocationPeriods.length > 1 && (
                            <div className="text-[11px] text-navy-500 mt-0.5 space-y-0.5">
                              {r.allocationPeriods.map((p, idx) => (
                                <div key={idx}>
                                  {p.startDate} → {p.endDate}: {p.allocationPercent}%
                                </div>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-bold tabular-nums text-navy-900">
                          {r.allocationPercent}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <>
      {/* Granularity & Date Picker Bar */}
      <div className="bg-white rounded-2xl border border-navy-900/10 p-4 shadow-xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Granularity Switcher */}
          <div className="inline-flex rounded-xl border border-navy-900/12 bg-neutral-50 p-1">
            {(
              [
                { id: "daily", label: "Daily" },
                { id: "weekly", label: "Weekly" },
                { id: "monthly", label: "Monthly" },
                { id: "custom", label: "Custom Range" },
                { id: "all", label: "All Active" },
              ] as const
            ).map((g) => (
              <button
                key={g.id}
                type="button"
                onClick={() => setGranularity(g.id)}
                className={cn(
                  "px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer",
                  granularity === g.id
                    ? "bg-navy-900 text-white shadow-2xs"
                    : "text-navy-600 hover:bg-white hover:text-navy-900"
                )}
              >
                {g.label}
              </button>
            ))}
          </div>

          {/* Date Controls for Selected Granularity */}
          <div className="flex flex-wrap items-center gap-2">
            {granularity === "all" && (
              <span className="text-xs font-medium text-navy-600">
                Showing all active project allocations regardless of start/end dates
              </span>
            )}

            {granularity === "daily" && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setDayDate(shiftDays(dayDate, -1))}>
                  ← Prev Day
                </Button>
                <input
                  type="date"
                  value={dayDate}
                  onChange={(e) => e.target.value && setDayDate(e.target.value)}
                  className="h-9 rounded-lg border border-navy-900/15 px-2.5 text-xs font-medium text-navy-900"
                />
                <Button variant="secondary" size="sm" onClick={() => setDayDate(todayISO())}>
                  Today
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setDayDate(shiftDays(dayDate, 1))}>
                  Next Day →
                </Button>
              </>
            )}

            {granularity === "weekly" && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setWeekAnchor(shiftDays(weekAnchor, -7))}>
                  ← Prev Week
                </Button>
                <input
                  type="date"
                  value={weekAnchor}
                  onChange={(e) => e.target.value && setWeekAnchor(e.target.value)}
                  className="h-9 rounded-lg border border-navy-900/15 px-2.5 text-xs font-medium text-navy-900"
                />
                <span className="text-xs font-semibold text-navy-600 px-2">
                  {activeRange.from} → {activeRange.to}
                </span>
                <Button variant="secondary" size="sm" onClick={() => setWeekAnchor(todayISO())}>
                  This Week
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setWeekAnchor(shiftDays(weekAnchor, 7))}>
                  Next Week →
                </Button>
              </>
            )}

            {granularity === "monthly" && (
              <>
                <Button variant="secondary" size="sm" onClick={() => setMonthValue(shiftMonth(monthValue, -1))}>
                  ← Prev Month
                </Button>
                <input
                  type="month"
                  value={monthValue}
                  onChange={(e) => e.target.value && setMonthValue(e.target.value)}
                  className="h-9 rounded-lg border border-navy-900/15 px-2.5 text-xs font-medium text-navy-900"
                />
                <Button variant="secondary" size="sm" onClick={() => setMonthValue(todayISO().slice(0, 7))}>
                  This Month
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setMonthValue(shiftMonth(monthValue, 1))}>
                  Next Month →
                </Button>
              </>
            )}

            {granularity === "custom" && (
              <div className="flex flex-wrap items-center gap-2">
                <label className="text-xs font-semibold text-navy-600">From</label>
                <input
                  type="date"
                  value={customFrom}
                  onChange={(e) => e.target.value && setCustomFrom(e.target.value)}
                  className="h-9 rounded-lg border border-navy-900/15 px-2.5 text-xs font-medium text-navy-900"
                />
                <label className="text-xs font-semibold text-navy-600">To</label>
                <input
                  type="date"
                  value={customTo}
                  onChange={(e) => e.target.value && setCustomTo(e.target.value)}
                  className="h-9 rounded-lg border border-navy-900/15 px-2.5 text-xs font-medium text-navy-900"
                />
              </div>
            )}
          </div>
        </div>

        {/* Filters Row */}
        <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-neutral-100">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search employee name, ID, email, or designation..."
            className="h-9 flex-1 min-w-[220px] rounded-lg border border-navy-900/14 bg-neutral-50/50 px-3 text-xs text-navy-900 placeholder:text-navy-400 focus:bg-white focus:border-navy-600 focus:outline-none"
          />

          <select
            value={department}
            onChange={(e) => setDepartment(e.target.value)}
            className="h-9 rounded-lg border border-navy-900/14 bg-white px-2.5 text-xs text-navy-800"
          >
            <option value="">All Departments</option>
            {(report?.filters.departments ?? []).map((d) => (
              <option key={d} value={d}>{d}</option>
            ))}
          </select>

          <select
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            className="h-9 rounded-lg border border-navy-900/14 bg-white px-2.5 text-xs text-navy-800"
          >
            <option value="">All Locations</option>
            {(report?.filters.locations ?? []).map((l) => (
              <option key={l} value={l}>{l}</option>
            ))}
          </select>

          {/* State Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "all", label: `All (${stateCounts.all})` },
                { id: "over", label: `Over (${stateCounts.over})` },
                { id: "full", label: `100% (${stateCounts.full})` },
                { id: "under", label: `Under (${stateCounts.under})` },
                { id: "bench", label: `Bench (${stateCounts.bench})` },
              ] as const
            ).map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setStateFilter(s.id)}
                className={cn(
                  "px-2.5 py-1 rounded-full text-[11px] font-semibold transition-colors cursor-pointer",
                  stateFilter === s.id
                    ? "bg-navy-900 text-white"
                    : "bg-neutral-100 text-navy-600 hover:bg-neutral-200"
                )}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* KPI Cards */}
      {report && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3.5">
          <StatCard label="Headcount" value={report.summary.headcount} accentTop="#3b82f6" />
          <StatCard
            label="Over-Allocated"
            value={report.summary.overAllocated}
            tone={report.summary.overAllocated > 0 ? "critical" : "default"}
            accentTop="#ef4444"
          />
          <StatCard label="100% Utilised" value={stateCounts.full} tone="positive" accentTop="#10b981" />
          <StatCard label="Partly Allocated" value={stateCounts.under} accentTop="#6366f1" />
          <StatCard label="On Bench (0%)" value={report.summary.onBench} tone="warning" accentTop="#f59e0b" />
          <StatCard
            label="Avg Utilisation"
            value={`${report.summary.averageUtilisation}%`}
            hint={`${report.summary.committedFte} FTE`}
            accentTop="#06b6d4"
          />
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700">
          {error}
        </div>
      )}

      {/* Results Table */}
      <div className="bg-white rounded-2xl border border-navy-900/10 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-neutral-100 flex items-center justify-between text-xs text-navy-500">
          <span>
            Showing <strong className="text-navy-900">{filteredRows.length}</strong> employees for{" "}
            <strong className="text-navy-900">
              {granularity === "all"
                ? "All active dates"
                : activeRange.from === activeRange.to
                  ? activeRange.from
                  : `${activeRange.from} to ${activeRange.to}`}
            </strong>
          </span>
          <span>Click any row to inspect project allocations</span>
        </div>

        {loading ? (
          <div className="p-12 text-center text-sm text-navy-400">Loading allocation report...</div>
        ) : filteredRows.length === 0 ? (
          <div className="p-12 text-center text-sm text-navy-400">No employees match the current filters.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-neutral-50/80 border-b border-neutral-100 text-[10px] uppercase tracking-wider text-navy-500">
                  <th className="text-left py-3 px-4 font-semibold cursor-pointer" onClick={() => toggleSort("employeeId")}>
                    Emp ID {sortKey === "employeeId" ? (sortDesc ? "↓" : "↑") : ""}
                  </th>
                  <th className="text-left py-3 px-4 font-semibold cursor-pointer" onClick={() => toggleSort("fullName")}>
                    Employee {sortKey === "fullName" ? (sortDesc ? "↓" : "↑") : ""}
                  </th>
                  <th className="text-left py-3 px-4 font-semibold cursor-pointer" onClick={() => toggleSort("department")}>
                    Department {sortKey === "department" ? (sortDesc ? "↓" : "↑") : ""}
                  </th>
                  <th className="text-right py-3 px-4 font-semibold">Projects</th>
                  <th className="text-right py-3 px-4 font-semibold cursor-pointer" onClick={() => toggleSort("totalPercent")}>
                    Allocation % {sortKey === "totalPercent" ? (sortDesc ? "↓" : "↑") : ""}
                  </th>
                  <th className="text-left py-3 px-4 font-semibold">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {filteredRows.map((row) => {
                  const isOpen = expandedIds.has(row.employeeId);
                  const sb = STATE_BADGE[row.state];
                  return (
                    <React.Fragment key={row.employeeId}>
                      <tr
                        onClick={() => toggleExpand(row.employeeId)}
                        className="hover:bg-navy-50/40 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-4 whitespace-nowrap">
                          <CodeChip>{row.employeeId}</CodeChip>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-semibold text-navy-900">{row.fullName}</div>
                          {row.designation && (
                            <div className="text-[11px] text-navy-400">{row.designation}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-navy-600">{row.department || "—"}</td>
                        <td className="py-3 px-4 text-right font-semibold tabular-nums text-navy-800">
                          {row.projects.length}
                          {(row.otherProjects?.length ?? 0) > 0 && (
                            <span className="ml-1 text-[10px] font-normal text-navy-400">
                              (+{row.otherProjects!.length} other)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-bold tabular-nums">
                          <span
                            className={
                              row.totalPercent > 100
                                ? "text-red-600"
                                : row.totalPercent === 100
                                  ? "text-emerald-700"
                                  : row.totalPercent === 0
                                    ? "text-amber-700"
                                    : "text-blue-700"
                            }
                          >
                            {row.totalPercent}%
                          </span>
                        </td>
                        <td className="py-3 px-4 whitespace-nowrap">
                          <Badge variant={sb.badge}>{sb.label}</Badge>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-neutral-50/60">
                          <td colSpan={6} className="px-6 py-3 space-y-3">
                            <div>
                              {(row.otherProjects?.length ?? 0) > 0 && (
                                <div className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-navy-500">
                                  Current Allocation ({row.projects.length})
                                </div>
                              )}
                              {row.projects.length === 0 ? (
                                <p className="text-xs text-navy-400 italic">No active project allocations in this period.</p>
                              ) : (
                                <div className="space-y-1.5">
                                  {row.projects.map((p, idx) => (
                                    <div
                                      key={`${p.projectId}-${idx}`}
                                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white border border-navy-900/8 px-3 py-2 text-xs"
                                    >
                                      <div className="flex items-center gap-2 min-w-0">
                                        <Link
                                          href={`/pmt/${p.projectCode || p.projectId}`}
                                          onClick={(e) => e.stopPropagation()}
                                          className="font-mono font-bold text-blue-700 hover:underline shrink-0"
                                        >
                                          {p.projectCode}
                                        </Link>
                                        <span className="font-semibold text-navy-900 truncate">{p.projectName}</span>
                                        {p.roleInProject && (
                                          <span className="text-[11px] text-navy-500">· {p.roleInProject}</span>
                                        )}
                                      </div>
                                      <div className="flex items-center gap-3 shrink-0 tabular-nums">
                                        <span className="text-[11px] text-navy-500">
                                          {p.startDate || "—"} → {p.endDate || "—"}
                                        </span>
                                        <span className="font-bold text-navy-900 bg-navy-50 px-2 py-0.5 rounded-full">
                                          {p.allocationPercent}%
                                        </span>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>

                            {row.otherProjects && row.otherProjects.length > 0 && (
                              <div className="pt-2 border-t border-navy-900/8">
                                <div className="mb-1.5 flex items-center justify-between gap-2">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-navy-500">
                                    Other Projects — Timeline ({row.otherProjects.length})
                                  </span>
                                  <span className="text-[10px] text-navy-400">
                                    Not included in current allocation %
                                  </span>
                                </div>
                                <div className="space-y-1.5">
                                  {row.otherProjects.map((p, idx) => {
                                    const tag = TIMELINE_TAG_META[p.timelineTag ?? "past"];
                                    return (
                                      <div
                                        key={`other-${p.projectId}-${p.startDate ?? ""}-${p.endDate ?? ""}-${idx}`}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white/70 border border-navy-900/8 px-3 py-2 text-xs text-navy-600"
                                      >
                                        <div className="flex items-center gap-2 min-w-0">
                                          <Link
                                            href={`/pmt/${p.projectCode || p.projectId}`}
                                            onClick={(e) => e.stopPropagation()}
                                            className="font-mono font-bold text-navy-700 hover:text-blue-700 hover:underline shrink-0"
                                          >
                                            {p.projectCode}
                                          </Link>
                                          <span className="font-medium text-navy-800 truncate">{p.projectName}</span>
                                          {p.roleInProject && (
                                            <span className="text-[11px] text-navy-400">· {p.roleInProject}</span>
                                          )}
                                          <span
                                            className={cn(
                                              "text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0",
                                              tag.className
                                            )}
                                          >
                                            {tag.label}
                                          </span>
                                        </div>
                                        <div className="flex items-center gap-3 shrink-0 tabular-nums">
                                          <span className="text-[11px] text-navy-500">
                                            {p.startDate || "—"} → {p.endDate || "—"}
                                          </span>
                                          <span
                                            className="font-semibold text-neutral-600 bg-neutral-100 px-2 py-0.5 rounded-full"
                                            title="Historical/non-current allocation (excluded from current %)"
                                          >
                                            {p.allocationPercent}%
                                          </span>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
        </>
      )}
    </div>
  );
}
