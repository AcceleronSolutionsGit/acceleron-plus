"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { todayISO, toISODate, parseISODate } from "@/lib/dates";
import { cn, formatHoursMinutes, formatHoursColon, parseHoursMinutesInput } from "@/lib/utils";

// ═══════════════════════════════════════════════════════════════
// A week of time, across every project somebody is allocated to.
//
// A grid rather than a form: the question "what did I do on Tuesday?"
// is answered by looking down a column, and the gaps are what people
// actually need to see.
// ═══════════════════════════════════════════════════════════════

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * "Last week" rather than "2026-09-14 – 2026-09-20".
 *
 * Back-dating a timesheet means moving between weeks repeatedly, and a
 * pair of ISO dates gives you nothing to hold on to — you have to read
 * and subtract to work out where you are. Near weeks get a name; far
 * ones get a count, which is the thing you are actually tracking when
 * you are three weeks behind.
 */
function describeWeek(weekStart: string, todayStr: string): string {
  const start = parseISODate(weekStart);
  const today = parseISODate(todayStr);
  if (!start || !today) return weekStart;

  const thisMonday = new Date(today);
  const dow = thisMonday.getDay();
  thisMonday.setDate(thisMonday.getDate() + (dow === 0 ? -6 : 1 - dow));
  thisMonday.setHours(0, 0, 0, 0);

  const weeks = Math.round((start.getTime() - thisMonday.getTime()) / (7 * 86400000));
  if (weeks === 0) return "This week";
  if (weeks === -1) return "Last week";
  if (weeks === 1) return "Next week";
  if (weeks < 0) return `${Math.abs(weeks)} weeks ago`;
  return `${weeks} weeks ahead`;
}

/** "15 – 21 Sept 2026", collapsing the month when both ends share it. */
function describeRange(days: string[]): string {
  if (days.length < 7) return "";
  const a = parseISODate(days[0]);
  const b = parseISODate(days[6]);
  if (!a || !b) return "";
  const month = (d: Date) => d.toLocaleDateString("en-IN", { month: "short" });
  const sameMonth = a.getMonth() === b.getMonth();
  const left = sameMonth ? String(a.getDate()) : `${a.getDate()} ${month(a)}`;
  return `${left} – ${b.getDate()} ${month(b)} ${b.getFullYear()}`;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

interface Task {
  id: string;
  code: string | null;
  name: string;
  plannedHours?: number | null;
  loggedHours?: number;
}

interface ChangeRequestRef {
  id: string;
  crNumber: string;
  title: string;
  plannedHours: number;
}

interface Project {
  id: string;
  code: string;
  name: string;
  clientName?: string | null;
  roleInProject: string | null;
  allocationPercent: number;
  dailyAllocatedHours: number;
  weeklyAllocatedHours: number;
  plannedDays?: number | null;
  tasks: Task[];
  changeRequests?: ChangeRequestRef[];
}

interface Entry {
  id: string;
  projectId: string;
  wbsItemId: string | null;
  changeRequestId?: string | null;
  logDate: string;
  hours: number;
  activityType: string;
  status: string;
  notes: string | null;
  extraHoursReason?: string | null;
}

const EXTRA_HOURS_START_DATE = "2026-11-25";

interface ExtraHourPromptState {
  project: Project;
  task: Task | null;
  changeRequest?: ChangeRequestRef | null;
  day: string;
  hours: number;
  activityType?: string;
  existingReason: string;
  allocatedDaily: number;
}

export function MyTimesheetClient() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // The week being looked at lives in the URL. Without it a reload, a
  // back button or a shared link all snap to the current week — which
  // is exactly the wrong moment to lose your place when you are
  // working through a month of back-dated time.
  const anchorParam = searchParams.get("week");

  const [week, setWeek] = useState<string | null>(null);
  const [days, setDays] = useState<string[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [totals, setTotals] = useState<{ byDay: Record<string, number>; week: number } | null>(null);
  const [activityTypes, setActivityTypes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async (anchor?: string) => {
    try {
      const res = await fetch(`/api/pmt/my-timesheet${anchor ? `?week=${anchor}` : ""}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Could not load your timesheet.");
        return;
      }
      setWeek(data.weekStart);
      setDays(data.days ?? []);
      setProjects(data.projects ?? []);
      setEntries(data.entries ?? []);
      setTotals(data.totals ?? null);
      setActivityTypes(data.activityTypes ?? []);
      setError("");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setLoading(true);
    void load(anchorParam ?? undefined);
  }, [load, anchorParam]);

  /** Change the week by changing the URL; the effect above reloads. */
  const goToWeek = useCallback(
    (anchor: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (anchor) params.set("week", anchor);
      else params.delete("week");
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [router, pathname, searchParams]
  );

  const shiftWeek = (weeks: number) => {
    if (!week) return;
    const d = parseISODate(week);
    if (!d) return;
    d.setDate(d.getDate() + weeks * 7);
    goToWeek(toISODate(d));
  };

  // One row per project / task / assigned change request combination somebody might book against.
  const rows = useMemo(() => {
    const out: { key: string; project: Project; task: Task | null; changeRequest: ChangeRequestRef | null }[] = [];
    for (const project of projects) {
      out.push({ key: `${project.id}:none`, project, task: null, changeRequest: null });
      for (const task of project.tasks) {
        if (!task.id) continue;
        out.push({ key: `${project.id}:${task.id}`, project, task, changeRequest: null });
      }
      for (const cr of project.changeRequests ?? []) {
        if (!cr.id) continue;
        out.push({ key: `${project.id}:cr:${cr.id}`, project, task: null, changeRequest: cr });
      }
    }
    return out;
  }, [projects]);

  const find = (projectId: string, wbsItemId: string | null, day: string, changeRequestId: string | null = null) =>
    entries.find(
      (e) =>
        e.projectId === projectId &&
        (e.wbsItemId ?? null) === wbsItemId &&
        (e.changeRequestId ?? null) === changeRequestId &&
        e.logDate === day
    );

  const [extraPrompt, setExtraPrompt] = useState<ExtraHourPromptState | null>(null);
  const [promptReason, setPromptReason] = useState("");
  const [inputResetKey, setInputResetKey] = useState(0);

  const openExtraPrompt = (state: ExtraHourPromptState) => {
    setExtraPrompt(state);
    setPromptReason(state.existingReason || "");
  };

  const log = async (
    project: Project,
    task: Task | null,
    day: string,
    value: string,
    activityType?: string,
    extraHoursReason?: string | null,
    changeRequest?: ChangeRequestRef | null
  ) => {
    const hours = value === "" ? 0 : Number(value);
    if (!Number.isFinite(hours) || hours < 0 || hours > 24) {
      setError("Hours must be between 0 and 24.");
      return;
    }
    const crId = changeRequest?.id ?? null;
    const key = `${project.id}:${crId ? `cr:${crId}` : task?.id ?? "none"}:${day}`;
    setSaving(key);
    setError("");
    setHint("");
    try {
      const res = await fetch("/api/pmt/my-timesheet", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId: project.id,
          wbsItemId: task?.id ?? null,
          changeRequestId: crId,
          logDate: day,
          hours,
          activityType: activityType ?? find(project.id, task?.id ?? null, day, crId)?.activityType,
          extraHoursReason,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError((data.errors ?? [data.error]).filter(Boolean).join(" ") || "Not saved.");
        return;
      }
      await load(week ?? undefined);
    } finally {
      setSaving(null);
    }
  };

  const handleCellBlur = (
    project: Project,
    task: Task | null,
    day: string,
    nextVal: string,
    changeRequest: ChangeRequestRef | null = null
  ) => {
    const crId = changeRequest?.id ?? null;
    const currentEntry = find(project.id, task?.id ?? null, day, crId);
    const currentHours = currentEntry?.hours ?? 0;
    const nextHours = parseHoursMinutesInput(nextVal);
    if (nextHours === null) {
      setError("Enter time as H:MM (e.g. 1:30), Xh YYm, or hours between 0 and 24.");
      setInputResetKey((k) => k + 1);
      return;
    }
    if (Math.round(nextHours * 60) === Math.round(currentHours * 60)) return;

    if (nextHours === 0) {
      void log(project, task, day, "0", undefined, null, changeRequest);
      return;
    }

    const dailyAlloc = project.dailyAllocatedHours ?? 8;
    const isEffectiveDate = day >= EXTRA_HOURS_START_DATE;
    const isExceedingDaily = isEffectiveDate && nextHours > dailyAlloc;

    if (isExceedingDaily) {
      if (!currentEntry?.extraHoursReason) {
        openExtraPrompt({
          project,
          task,
          changeRequest,
          day,
          hours: nextHours,
          activityType: currentEntry?.activityType,
          existingReason: "",
          allocatedDaily: dailyAlloc,
        });
        return;
      }
    }

    void log(project, task, day, String(nextHours), undefined, currentEntry?.extraHoursReason ?? null, changeRequest);
  };

  const submitWeek = async () => {
    const draft = entries.filter((e) => e.status === "draft");
    if (draft.length === 0) {
      setHint("Nothing to submit — every entry this week is already in.");
      return;
    }

    // Enforce one-liner reason strictly on draft entries exceeding daily allocation from today (2026-11-25) onwards
    const missingReason = draft.find((entry) => {
      if (entry.logDate < EXTRA_HOURS_START_DATE) return false;
      const proj = projects.find((p) => p.id === entry.projectId);
      const dailyAlloc = proj?.dailyAllocatedHours ?? 8;
      return entry.hours > dailyAlloc && !entry.extraHoursReason?.trim();
    });

    if (missingReason) {
      const proj = projects.find((p) => p.id === missingReason.projectId);
      if (proj) {
        const t = proj.tasks.find((tk) => tk.id === missingReason.wbsItemId) ?? null;
        openExtraPrompt({
          project: proj,
          task: t,
          day: missingReason.logDate,
          hours: missingReason.hours,
          activityType: missingReason.activityType,
          existingReason: "",
          allocatedDaily: proj.dailyAllocatedHours ?? 8,
        });
      }
      setError("Please write a one-liner to define what was being done in the extra hour(s) before submitting.");
      return;
    }

    if (!window.confirm(`Submit ${draft.length} entries for approval?`)) return;

    setSaving("week");
    try {
      for (const entry of draft) {
        await fetch("/api/pmt/my-timesheet", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: entry.projectId,
            wbsItemId: entry.wbsItemId,
            changeRequestId: entry.changeRequestId ?? null,
            logDate: entry.logDate,
            hours: entry.hours,
            activityType: entry.activityType,
            extraHoursReason: entry.extraHoursReason ?? null,
            submit: true,
          }),
        });
      }
      setHint(`Submitted ${draft.length} ${draft.length === 1 ? "entry" : "entries"}.`);
      await load(week ?? undefined);
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return <div className="p-8 text-center text-sm text-navy-500">Loading your week…</div>;
  }

  const today = todayISO();
  const isThisWeek = days.length > 0 && days[0] <= today && today <= days[6];
  const weekName = week ? describeWeek(week, today) : "";
  const draftCount = entries.filter((e) => e.status === "draft").length;
  const submittedCount = entries.filter((e) => e.status === "submitted").length;
  const approvedCount = entries.filter((e) => e.status === "approved").length;

  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-navy-900 font-[family-name:var(--font-league-spartan)]">
            My timesheet
          </h1>
          <p className="text-sm text-navy-500 mt-1">
            Only the projects you are allocated to, and the work packages allotted to you.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Jump to any week at all, rather than clicking Previous
              eight times to reach something two months back. */}
          <input
            type="date"
            value={week ?? ""}
            onChange={(e) => e.target.value && goToWeek(e.target.value)}
            aria-label="Jump to the week containing this date"
            title="Jump to any week"
            className={cn(
              "h-9 rounded-lg border border-navy-900/14 bg-surface px-2.5 text-[13px] text-navy-700 shadow-xs",
              "transition-[border-color,box-shadow] duration-200",
              "hover:border-navy-900/25 focus:border-navy-700 focus:outline-none",
              "focus:shadow-[0_0_0_3px_rgb(33_47_96_/_0.12)]"
            )}
          />

          <div className="flex items-center rounded-lg border border-navy-900/12 bg-surface shadow-xs">
            <button
              onClick={() => shiftWeek(-1)}
              aria-label="The week before"
              className="cursor-pointer rounded-l-lg px-2.5 py-2 text-navy-500 transition-colors hover:bg-navy-900/6 hover:text-navy-900"
            >
              <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="m9.5 4-4 4 4 4" />
              </svg>
            </button>

            <span className="min-w-[164px] border-x border-navy-900/10 px-3 py-1 text-center">
              <span className="block text-[13px] font-semibold leading-tight text-navy-900">
                {weekName}
              </span>
              <span className="block text-[11px] leading-tight text-navy-400">
                {describeRange(days)}
              </span>
            </span>

            <button
              onClick={() => shiftWeek(1)}
              aria-label="The week after"
              className="cursor-pointer rounded-r-lg px-2.5 py-2 text-navy-500 transition-colors hover:bg-navy-900/6 hover:text-navy-900"
            >
              <svg className="h-4 w-4" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="m6.5 4 4 4-4 4" />
              </svg>
            </button>
          </div>

          {/* Only offered when it would do something. */}
          {!isThisWeek && (
            <Button variant="secondary" onClick={() => goToWeek(null)}>
              This week
            </Button>
          )}

          <Button
            data-guide="timesheet:submit"
            onClick={submitWeek}
            loading={saving === "week"}
            disabled={draftCount === 0}
            title={draftCount === 0 ? "Nothing in draft this week" : undefined}
          >
            {draftCount > 0 ? `Submit ${draftCount}` : "Submit week"}
          </Button>
        </div>
      </div>

      {totals && (
        <div className="flex gap-6 flex-wrap">
          <div>
            {/* Follows the week being looked at. It said "This week"
                over somebody's back-dated total, which is the one
                number on the page you must not mislabel. */}
            <p className="text-[10px] uppercase tracking-wider text-navy-500 font-semibold">
              {weekName || "This week"}
            </p>
            <p
              className={`text-xl font-bold ${
                totals.week > 45 ? "text-amber-700" : "text-navy-900"
              }`}
            >
              {formatHoursMinutes(totals.week)}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-navy-500 font-semibold">
              Projects
            </p>
            <p className="text-xl font-bold text-navy-900">{projects.length}</p>
          </div>
        </div>
      )}

      {error && (
        <div role="alert" className="bg-red-600/5 border border-red-600/20 text-red-600 text-sm rounded-lg px-4 py-3">
          {error}
        </div>
      )}
      {hint && (
        <div className="bg-emerald-500/5 border border-emerald-500/20 text-emerald-700 text-sm rounded-lg px-4 py-3">
          {hint}
        </div>
      )}

      {projects.length === 0 ? (
        <Card>
          <div className="p-12 text-center">
            <p className="text-sm font-medium text-navy-700">
              You are not allocated to any projects.
            </p>
            <p className="text-xs text-navy-500 mt-1.5 max-w-sm mx-auto">
              Time can only be booked against a project you are staffed on — that is what keeps the
              hours reconcilable. A project manager adds you under Team &amp; Resources.
            </p>
          </div>
        </Card>
      ) : (
        <>
          {/* Mobile Card View (< md) */}
          <div className="space-y-3 md:hidden">
            {rows.map(({ key, project, task, changeRequest }) => {
              const crId = changeRequest?.id ?? null;
              const rowTotal = days.reduce(
                (sum, day) => sum + (find(project.id, task?.id ?? null, day, crId)?.hours ?? 0),
                0
              );
              const dailyAlloc = project.dailyAllocatedHours ?? 8;
              return (
                <Card key={`mob-${key}`} className="p-3.5 space-y-2.5">
                  <div className="flex items-start justify-between gap-2 pb-2 border-b border-neutral-100">
                    <div className="min-w-0">
                      {changeRequest ? (
                        <>
                          <div className="text-xs font-semibold text-navy-900 truncate flex items-center gap-1.5">
                            <span className="px-1.5 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 font-mono text-[10px] shrink-0">
                              {changeRequest.crNumber}
                            </span>
                            <span className="truncate">{changeRequest.title}</span>
                          </div>
                          <div className="text-[11px] text-navy-400 truncate">
                            {project.code}{project.clientName ? ` · ${project.clientName}` : ""} · Change Request
                          </div>
                        </>
                      ) : task ? (
                        <>
                          <div className="text-xs font-semibold text-navy-900 truncate">
                            {task.code && <span className="font-mono text-[10px] text-navy-500 mr-1">{task.code}</span>}
                            {task.name}
                          </div>
                          <div className="text-[11px] text-navy-400 truncate">
                            {project.code} · {project.name}{project.clientName ? ` · ${project.clientName}` : ""}
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="text-sm font-semibold text-navy-900 truncate">
                            <span className="font-mono text-[10px] text-navy-500 mr-1">{project.code}</span>
                            {project.name}
                          </div>
                          {project.clientName && (
                            <div className="text-[11px] text-navy-500 truncate">{project.clientName}</div>
                          )}
                          <span className="inline-flex items-center text-[10px] font-semibold text-navy-600 bg-navy-100/80 px-1.5 py-0.5 rounded mt-0.5">
                            {project.allocationPercent}% · {formatHoursMinutes(dailyAlloc)}/day
                          </span>
                        </>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <span className="text-[10px] uppercase tracking-wider text-navy-400 block">Total</span>
                      <span className="text-sm font-bold text-navy-900">{rowTotal > 0 ? formatHoursMinutes(rowTotal) : "—"}</span>
                    </div>
                  </div>

                  <div className="divide-y divide-neutral-100">
                    {days.map((day, i) => {
                      const entry = find(project.id, task?.id ?? null, day, crId);
                      const locked = entry?.status === "approved";
                      const isFuture = day > today;
                      const isToday = day === today;
                      const cellKey = `${project.id}:${crId ? `cr:${crId}` : task?.id ?? "none"}:${day}`;
                      const isEffectiveDate = day >= EXTRA_HOURS_START_DATE;
                      const isDailyExtra = isEffectiveDate && (entry?.hours ?? 0) > dailyAlloc;
                      return (
                        <div
                          key={day}
                          className={cn(
                            "flex items-center justify-between gap-2 py-2 px-1.5 rounded-lg",
                            isToday && "bg-navy-900/[0.03]"
                          )}
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={cn("text-xs font-semibold w-9 shrink-0", isFuture ? "text-navy-300" : "text-navy-700")}>
                              {DAY_NAMES[i]}
                            </span>
                            {isToday ? (
                              <span className="rounded-full bg-red-600 px-1.5 py-px text-[10px] font-semibold text-white">today</span>
                            ) : (
                              <span className={cn("text-[11px]", isFuture ? "text-navy-300" : "text-navy-400")}>
                                {day.slice(8)}/{day.slice(5, 7)}
                              </span>
                            )}
                            {entry?.status === "approved" && (
                              <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">Approved</span>
                            )}
                            {entry?.status === "submitted" && (
                              <span className="text-[10px] font-semibold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">Submitted</span>
                            )}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {entry && entry.extraHoursReason ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openExtraPrompt({
                                    project,
                                    task,
                                    day,
                                    hours: entry.hours,
                                    activityType: entry.activityType,
                                    existingReason: entry.extraHoursReason || "",
                                    allocatedDaily: dailyAlloc,
                                  })
                                }
                                className="max-w-[110px] px-1.5 py-1 rounded bg-amber-50 text-[10px] font-medium text-amber-800 border border-amber-200 truncate"
                              >
                                📝 {entry.extraHoursReason}
                              </button>
                            ) : entry && isDailyExtra ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openExtraPrompt({
                                    project,
                                    task,
                                    day,
                                    hours: entry.hours,
                                    activityType: entry.activityType,
                                    existingReason: "",
                                    allocatedDaily: dailyAlloc,
                                  })
                                }
                                className="px-1.5 py-1 rounded bg-red-50 text-[10px] font-semibold text-red-700 border border-red-200 whitespace-nowrap"
                              >
                                ⚠️ Reason
                              </button>
                            ) : null}

                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                inputMode="decimal"
                                placeholder="0:00"
                                key={`mob-${cellKey}:${entry?.hours ?? ""}:${inputResetKey}`}
                                defaultValue={formatHoursColon(entry?.hours)}
                                disabled={locked || isFuture || saving === cellKey}
                                onBlur={(e) => handleCellBlur(project, task, day, e.target.value, changeRequest)}
                                className={cn(
                                  "w-14 h-9 rounded-lg border px-1.5 text-center text-sm font-medium",
                                  isFuture
                                    ? "cursor-not-allowed border-transparent bg-neutral-50 text-navy-200"
                                    : locked
                                      ? "border-neutral-200 bg-neutral-100 text-navy-500"
                                      : isDailyExtra
                                        ? "border-amber-400 bg-amber-50/50 text-amber-900"
                                        : "border-neutral-200 focus:border-navy-700 focus:outline-none"
                                )}
                              />
                              <span className={cn("text-xs font-semibold whitespace-nowrap", isDailyExtra ? "text-amber-700" : "text-navy-400")}>
                                / {formatHoursMinutes(dailyAlloc)}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              );
            })}
          </div>

          {/* Desktop Table View (>= md) */}
          <Card className="hidden md:block">
            <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-neutral-50 border-b border-neutral-100">
                  <th className="text-left px-4 py-2.5 text-[10px] uppercase tracking-wider text-navy-500 font-semibold min-w-[240px]">
                    Project / work package
                  </th>
                  {days.map((day, i) => {
                    const isToday = day === today;
                    const isFuture = day > today;
                    const isWeekend = i >= 5;
                    return (
                      <th
                        key={day}
                        className={cn(
                          "w-28 min-w-[96px] px-2 py-2.5 text-[10px] font-semibold uppercase tracking-wider",
                          isToday && "bg-navy-900/[0.05] text-navy-900",
                          !isToday && isFuture && "text-navy-300",
                          !isToday && !isFuture && isWeekend && "bg-navy-900/[0.02] text-navy-400",
                          !isToday && !isFuture && !isWeekend && "text-navy-500"
                        )}
                      >
                        {DAY_NAMES[i]}
                        <span className="mt-0.5 block text-[10px] font-normal normal-case">
                          {isToday ? (
                            <span className="rounded-full bg-red-600 px-1.5 py-px font-semibold text-white">
                              today
                            </span>
                          ) : (
                            <span className={isFuture ? "text-navy-300" : "text-navy-400"}>
                              {day.slice(8)}/{day.slice(5, 7)}
                            </span>
                          )}
                        </span>
                      </th>
                    );
                  })}
                  <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-navy-500 font-semibold w-16 text-center">
                    Total
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-100">
                {rows.map(({ key, project, task, changeRequest }) => {
                  const crId = changeRequest?.id ?? null;
                  const rowTotal = days.reduce(
                    (sum, day) => sum + (find(project.id, task?.id ?? null, day, crId)?.hours ?? 0),
                    0
                  );
                  const dailyAlloc = project.dailyAllocatedHours ?? 8;
                  return (
                    <tr key={key} className={task || changeRequest ? "" : "bg-neutral-50/40"}>
                      <td className="px-4 py-2">
                        {changeRequest ? (
                          <div className="pl-4">
                            <span className="text-sm text-navy-900 inline-flex items-center gap-1.5">
                              <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200">
                                {changeRequest.crNumber}
                              </span>
                              <span>{changeRequest.title}</span>
                            </span>
                            <span className="block text-[10px] text-navy-400 mt-0.5">
                              Change Request · Planned: {formatHoursMinutes(changeRequest.plannedHours)}
                            </span>
                          </div>
                        ) : task ? (
                          <div className="pl-4">
                            <span className="text-sm text-navy-900">
                              {task.code && (
                                <span className="font-mono text-[10px] text-navy-500 mr-1.5">
                                  {task.code}
                                </span>
                              )}
                              {task.name}
                            </span>
                            {task.plannedHours != null && (
                              <span className="block text-[10px] text-navy-400 mt-0.5">
                                Planned: {formatHoursMinutes(task.plannedHours)}
                                {task.loggedHours != null ? ` · Logged: ${formatHoursMinutes(task.loggedHours)}` : ""}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div>
                            <span className="text-sm font-medium text-navy-900">
                              <span className="font-mono text-[10px] text-navy-500 mr-1.5">
                                {project.code}
                              </span>
                              {project.name}
                              {project.clientName && (
                                <span className="text-[11px] font-normal text-navy-500 ml-1.5">
                                  · {project.clientName}
                                </span>
                              )}
                              <span className="text-[10px] text-navy-500 font-normal ml-1.5">
                                general
                              </span>
                            </span>
                            <div className="flex items-center gap-1.5 mt-0.5">
                              <span className="inline-flex items-center text-[10px] font-semibold text-navy-600 bg-navy-100/80 px-1.5 py-0.5 rounded">
                                {project.allocationPercent}% · {formatHoursMinutes(dailyAlloc)}/day
                              </span>
                            </div>
                          </div>
                        )}
                      </td>

                      {days.map((day, i) => {
                        const entry = find(project.id, task?.id ?? null, day, crId);
                        const locked = entry?.status === "approved";
                        const isFuture = day > today;
                        const isToday = day === today;
                        const isWeekend = i >= 5;
                        const cellKey = `${project.id}:${crId ? `cr:${crId}` : task?.id ?? "none"}:${day}`;
                        const isEffectiveDate = day >= EXTRA_HOURS_START_DATE;
                        const isDailyExtra = isEffectiveDate && (entry?.hours ?? 0) > dailyAlloc;
                        return (
                          <td
                            key={day}
                            className={cn(
                              "px-1 py-1.5 text-center align-top",
                              isToday && "bg-navy-900/[0.035]",
                              !isToday && isWeekend && !isFuture && "bg-navy-900/[0.015]"
                            )}
                          >
                            <div className="flex flex-col items-center justify-center">
                              <div className="flex items-center justify-center gap-1.5">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  placeholder="0:00"
                                  key={`${cellKey}:${entry?.hours ?? ""}:${inputResetKey}`}
                                  defaultValue={formatHoursColon(entry?.hours)}
                                  disabled={locked || isFuture || saving === cellKey}
                                  title={
                                    isFuture
                                      ? "Not yet — you cannot book time against a day that has not happened."
                                      : locked
                                        ? "Approved — ask your PM to reopen it"
                                        : entry?.status === "submitted"
                                          ? "Submitted for approval"
                                          : `Allocated: ${formatHoursMinutes(dailyAlloc)}/day (enter H:MM like 1:30)`
                                  }
                                  onBlur={(e) => {
                                    handleCellBlur(project, task, day, e.target.value, changeRequest);
                                  }}
                                  className={cn(
                                    "w-14 rounded border px-1 py-1.5 text-center text-sm font-medium",
                                    "transition-[border-color,box-shadow,background] duration-150",
                                    isFuture
                                      ? "cursor-not-allowed border-transparent bg-transparent text-navy-200"
                                      : locked
                                        ? "border-neutral-200 bg-neutral-100 text-navy-500"
                                        : entry?.status === "submitted"
                                          ? "border-info/30 bg-info-bg/60"
                                          : isDailyExtra
                                            ? "border-amber-400 bg-amber-50/50 text-amber-900 focus:border-amber-600 focus:outline-none"
                                            : "border-neutral-200 focus:border-navy-700 focus:outline-none focus:shadow-[0_0_0_3px_rgb(33_47_96_/_0.1)]"
                                  )}
                                />
                                <span
                                  className={cn(
                                    "text-[11px] font-semibold select-none whitespace-nowrap",
                                    isDailyExtra ? "text-amber-700 font-bold" : "text-navy-400"
                                  )}
                                  title={`Daily allocated: ${formatHoursMinutes(dailyAlloc)}`}
                                >
                                  / {formatHoursMinutes(dailyAlloc)}
                                </span>
                              </div>

                              {/* Daily Extra Hours Reason indicator & prompt trigger */}
                              {entry && entry.extraHoursReason ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openExtraPrompt({
                                      project,
                                      task,
                                      day,
                                      hours: entry.hours,
                                      activityType: entry.activityType,
                                      existingReason: entry.extraHoursReason || "",
                                      allocatedDaily: dailyAlloc,
                                    })
                                  }
                                  className="mt-1 flex items-center gap-0.5 max-w-[80px] px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-[9px] font-medium text-amber-800 border border-amber-200/90 cursor-pointer shadow-2xs"
                                  title={`Extra hour note: "${entry.extraHoursReason}" (click to edit)`}
                                >
                                  <span>📝</span>
                                  <span className="truncate">{entry.extraHoursReason}</span>
                                </button>
                              ) : entry && isDailyExtra ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openExtraPrompt({
                                      project,
                                      task,
                                      day,
                                      hours: entry.hours,
                                      activityType: entry.activityType,
                                      existingReason: "",
                                      allocatedDaily: dailyAlloc,
                                    })
                                  }
                                  className="mt-1 px-1.5 py-0.5 rounded bg-red-50 hover:bg-red-100 text-[9px] font-semibold text-red-700 border border-red-200 cursor-pointer whitespace-nowrap shadow-2xs"
                                  title="Define what was done in the extra hour"
                                >
                                  ⚠️ Add reason
                                </button>
                              ) : null}
                            </div>
                          </td>
                        );
                      })}

                      <td className="px-3 py-2 text-center align-middle font-medium text-navy-900 whitespace-nowrap">
                        {rowTotal > 0 ? formatHoursMinutes(rowTotal) : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-neutral-50 border-t-2 border-neutral-200">
                  <td className="px-4 py-2.5 text-[10px] uppercase tracking-wider text-navy-500 font-semibold">
                    Day total
                  </td>
                  {days.map((day) => {
                    const dayTotal = totals?.byDay[day] ?? 0;
                    return (
                      <td
                        key={day}
                        className={`px-2 py-2.5 text-center text-xs sm:text-sm font-bold whitespace-nowrap ${
                          dayTotal > 12
                            ? "text-amber-700"
                            : dayTotal > 0
                              ? "text-navy-900"
                              : "text-navy-500/50"
                        }`}
                      >
                        {dayTotal > 0 ? formatHoursMinutes(dayTotal) : "—"}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2.5 text-center text-sm font-bold text-navy-900 whitespace-nowrap">
                    {formatHoursMinutes(totals?.week ?? 0)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-neutral-100 px-4 py-3 text-[11px] text-navy-500">
            <span>
              Enter time as <code className="font-mono">H:MM</code> (e.g. <code className="font-mono">1:30</code>), <code className="font-mono">1h 30m</code>, or decimal hours and click away to save. Daily time exceeding allocation requires a one-liner justification.
            </span>
            {(draftCount > 0 || submittedCount > 0 || approvedCount > 0) && (
              <span className="flex items-center gap-3">
                {draftCount > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm border border-neutral-300 bg-white" />
                    {draftCount} draft
                  </span>
                )}
                {submittedCount > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm border border-info/40 bg-info-bg" />
                    {submittedCount} submitted
                  </span>
                )}
                {approvedCount > 0 && (
                  <span className="flex items-center gap-1.5">
                    <span className="h-2 w-2 rounded-sm border border-neutral-300 bg-neutral-200" />
                    {approvedCount} approved · locked
                  </span>
                )}
              </span>
            )}
            {activityTypes.length > 0 && (
              <> Entries default to <span className="font-medium">{activityTypes[0]}</span>.</>
            )}
          </div>
        </Card>
        </>
      )}

      {/* ── Extra Hours Justification Modal ────────────────────── */}
      {extraPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy-900/40 backdrop-blur-xs p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-navy-900/10 space-y-4 animate-in fade-in zoom-in-95 duration-150">
            <div>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold mb-2">
                <span>⚠️ Extra Daily Hours Logged</span>
              </div>
              <h2 className="text-lg font-bold text-navy-900">
                Define what was done in the extra hour(s)
              </h2>
              <p className="text-xs text-navy-500 mt-1">
                You logged <strong className="text-navy-900">{formatHoursMinutes(extraPrompt.hours)}</strong> on{" "}
                <strong className="text-navy-900">{extraPrompt.day}</strong> for{" "}
                <strong className="text-navy-900">{extraPrompt.project.name}</strong>. This exceeds your daily allocation of{" "}
                <strong className="text-navy-900">{formatHoursMinutes(extraPrompt.allocatedDaily)}/day</strong>.
              </p>
            </div>

            <div>
              <label className="block text-xs font-semibold text-navy-700 mb-1.5">
                One-liner justification <span className="text-red-500">*</span>
              </label>
              <textarea
                rows={3}
                autoFocus
                value={promptReason}
                onChange={(e) => setPromptReason(e.target.value)}
                placeholder="e.g. Critical release testing / Emergency client bug resolution"
                className="w-full rounded-lg border border-navy-900/20 px-3 py-2 text-xs text-navy-900 placeholder:text-navy-400 focus:border-navy-700 focus:outline-none focus:ring-1 focus:ring-navy-700"
              />
              <p className="text-[11px] text-navy-400 mt-1">
                Your Project Manager &amp; Approver will review this note on your daily timesheet entry.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-100">
              <Button
                variant="secondary"
                onClick={() => {
                  setExtraPrompt(null);
                  setInputResetKey((k) => k + 1);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!promptReason.trim()}
                onClick={() => {
                  if (!promptReason.trim()) return;
                  void log(
                    extraPrompt.project,
                    extraPrompt.task,
                    extraPrompt.day,
                    String(extraPrompt.hours),
                    extraPrompt.activityType,
                    promptReason.trim(),
                    extraPrompt.changeRequest
                  );
                  setExtraPrompt(null);
                }}
              >
                Save Justification
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
