// ═══════════════════════════════════════════════════════════════
// Who is on what, and how much of them is left.
//
// One row per person in the employee master — including the people on
// nothing at all, because a resourcing report that only lists busy
// people cannot answer the question it exists to answer. Somebody
// sitting idle is the most important row on the sheet, and if they are
// simply absent they read the same as not existing.
//
// The people live in identity_db and the allocations live in
// project_db, which are separate databases: there is no join to write.
// The two sides are fetched independently and stitched together in
// memory on employee_id.
// ═══════════════════════════════════════════════════════════════

import { identityDb, projectDb } from "./db";
import { toDateInput } from "./dates";
import { parseAllocationPeriods, workingDaysBetween, type AllocationPeriod } from "./staffing-calc";

export function todayIST(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** A person's share of one project. */
export interface AllocationEntry {
  projectId: string;
  projectCode: string;
  projectName: string;
  clientCompanyName: string | null;
  roleInProject: string | null;
  allocationPercent: number;
  startDate: string | null;
  endDate: string | null;
  status: string | null;
  allocationPeriods?: AllocationPeriod[] | null;
  timelineTag?: "past" | "upcoming" | "closed" | "inactive";
}

export type AllocationState = "bench" | "under" | "full" | "over";

export interface AllocationRow {
  employeeId: string;
  fullName: string;
  email: string | null;
  designation: string | null;
  department: string | null;
  location: string | null;
  grade: string | null;
  /** Ordered by allocation, largest first — so "Project 1" is their main one. */
  projects: AllocationEntry[];
  /** Past, upcoming, closed, or inactive assignments shown for timeline context only. */
  otherProjects?: AllocationEntry[];
  totalPercent: number;
  state: AllocationState;
}

export interface AllocationReport {
  generatedAt: string;
  asOf: string | null;
  from: string | null;
  to: string | null;
  rows: AllocationRow[];
  /** How many positional columns the widest row needs. */
  maxProjects: number;
  filters: {
    departments: string[];
    locations: string[];
  };
  summary: {
    headcount: number;
    onBench: number;
    allocated: number;
    overAllocated: number;
    /** Mean total allocation across everyone, bench included. */
    averageUtilisation: number;
    /** Sum of every allocation percent, as whole people. */
    committedFte: number;
  };
}

export interface AllocationQuery {
  /** Only count allocations live on this date. Defaults to today (IST) unless from/to or allDates is set. */
  asOf?: string | null;
  /** Optional range start (YYYY-MM-DD) for daily/weekly/monthly/custom reports. */
  from?: string | null;
  /** Optional range end (YYYY-MM-DD) for daily/weekly/monthly/custom reports. */
  to?: string | null;
  /** When true and no date/range is given, includes all allocations regardless of dates. */
  allDates?: boolean;
  department?: string | null;
  location?: string | null;
  /** Matches employee id, name, email or designation. */
  search?: string | null;
  /** Include people marked inactive in the master. Off by default. */
  includeInactive?: boolean;
}

/**
 * Projects that are closed or cancelled are not a claim on anybody's
 * time. Counting them would show people as busy months after the work
 * ended — the same rule `commitmentsFor` applies when it warns about
 * over-allocation, and the two must agree or the warning and the report
 * will contradict each other.
 */
const DEAD_STATUSES = ["closed", "cancelled", "scrapped"];

function liveOn(asOf: string | null, start: string | null, end: string | null): boolean {
  if (!asOf) return true;
  if (start && start > asOf) return false;
  if (end && end < asOf) return false;
  return true;
}

function overlapsRange(from: string, to: string, start: string | null, end: string | null): boolean {
  if (start && start > to) return false;
  if (end && end < from) return false;
  return true;
}

function calendarDaysBetween(a: string, b: string): number {
  const ms = new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime();
  return Math.max(1, Math.floor(ms / 86_400_000) + 1);
}

/**
 * Computes effective allocation % for a single team-member row on a given date
 * (`asOf`) or averaged across a date range (`[from, to]`).
 * Returns `null` if the assignment is not active during that date/window.
 */
export function effectiveAllocationPercent(
  row: {
    allocation_percent?: unknown;
    start_date?: unknown;
    end_date?: unknown;
    allocation_periods?: unknown;
    project_start_date?: unknown;
    project_planned_end_date?: unknown;
  },
  opts: { asOf?: string | null; from?: string | null; to?: string | null }
): number | null {
  const rowStart = toDateInput(row.start_date as string) || null;
  const rowEnd = toDateInput(row.end_date as string) || null;
  // Bound allocation dates by the member row's own start/end dates (matching
  // `commitmentsFor` in staffing.ts). Do not expire an active member allocation
  // just because an active/delayed project's planned_end_date has passed.
  const start = rowStart;
  const end = rowEnd;
  const rawPeriods = parseAllocationPeriods(row.allocation_periods);
  const basePct = Number(row.allocation_percent ?? 0);

  // Ignore stale allocation_periods if the row's own start_date/end_date/allocation_percent
  // was updated without rewriting allocation_periods.
  let periods = rawPeriods;
  if (periods && periods.length > 0 && rowStart && rowEnd) {
    const pMinStart = periods.reduce((min, p) => (p.startDate < min ? p.startDate : min), periods[0].startDate);
    const pMaxEnd = periods.reduce((max, p) => (p.endDate > max ? p.endDate : max), periods[0].endDate);
    if (
      periods.length === 1 &&
      (periods[0].startDate !== rowStart ||
        periods[0].endDate !== rowEnd ||
        Number(periods[0].allocationPercent) !== basePct)
    ) {
      periods = null;
    } else if (!periods.some((p) => overlapsRange(rowStart, rowEnd, p.startDate, p.endDate))) {
      periods = null;
    } else if (
      opts.asOf &&
      liveOn(opts.asOf, rowStart, rowEnd) &&
      (pMinStart > rowStart || pMaxEnd < rowEnd) &&
      !periods.some((p) => liveOn(opts.asOf!, p.startDate, p.endDate))
    ) {
      periods = null;
    }
  }

  // Range mode (from..to)
  if (opts.from && opts.to) {
    const from = opts.from;
    const to = opts.to;
    if (from === to) {
      return effectiveAllocationPercent(row, { asOf: from });
    }

    const totalWorkDays = workingDaysBetween(from, to);
    const useCalendar = totalWorkDays === 0;
    const totalWindowDays = useCalendar ? calendarDaysBetween(from, to) : totalWorkDays;

    if (periods && periods.length > 0) {
      let weightedSum = 0;
      let anyOverlap = false;
      for (const p of periods) {
        if (!overlapsRange(from, to, p.startDate, p.endDate)) continue;
        anyOverlap = true;
        const cStart = p.startDate > from ? p.startDate : from;
        const cEnd = p.endDate < to ? p.endDate : to;
        const days = useCalendar ? calendarDaysBetween(cStart, cEnd) : workingDaysBetween(cStart, cEnd);
        weightedSum += days * Number(p.allocationPercent ?? 0);
      }
      if (!anyOverlap) return null;
      return Math.round(weightedSum / Math.max(1, totalWindowDays));
    }

    if (!overlapsRange(from, to, start, end)) return null;
    const cStart = start && start > from ? start : from;
    const cEnd = end && end < to ? end : to;
    const overlapDays = useCalendar ? calendarDaysBetween(cStart, cEnd) : workingDaysBetween(cStart, cEnd);
    return Math.round((overlapDays * basePct) / Math.max(1, totalWindowDays));
  }

  // Single-date mode (asOf)
  const asOf = opts.asOf ?? null;
  if (periods && periods.length > 0) {
    if (!asOf) {
      // No date filter at all: use base allocation_percent
      return basePct;
    }
    const matching = periods.filter((p) => liveOn(asOf, p.startDate, p.endDate));
    if (matching.length === 0) return null;
    return matching.reduce((sum, p) => sum + Number(p.allocationPercent ?? 0), 0);
  }

  if (!liveOn(asOf, start, end)) return null;
  return basePct;
}

function normalizeEmployeeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Builds a resolver that maps any `project_team_members` row (`employee_id`,
 * `user_id`, or `user_name`) to a single canonical `employee_master.employee_id`.
 * Prevents partial-match bugs where one assignment has `employee_id` set and
 * other assignments for the same person only have `user_id` or `user_name`.
 */
export function buildEmployeeResolver(
  employees: Array<{
    employee_id?: unknown;
    full_name?: unknown;
    company_email_id?: unknown;
  }>,
  users: Array<{
    id?: unknown;
    darwinbox_ref?: unknown;
    email?: unknown;
    full_name?: unknown;
  }> = [],
  assignments: Array<{
    employee_id?: unknown;
    user_id?: unknown;
  }> = []
) {
  const empByIdLower = new Map<string, string>();
  const empByEmailLower = new Map<string, string>();
  const empByNameLower = new Map<string, string | null>();

  for (const e of employees) {
    const empId = e.employee_id ? String(e.employee_id).trim() : "";
    if (!empId) continue;
    empByIdLower.set(empId.toLowerCase(), empId);

    const email = e.company_email_id ? String(e.company_email_id).trim().toLowerCase() : "";
    if (email) empByEmailLower.set(email, empId);

    const name = e.full_name ? normalizeEmployeeName(String(e.full_name)) : "";
    if (name) {
      if (!empByNameLower.has(name)) {
        empByNameLower.set(name, empId);
      } else if (empByNameLower.get(name) !== empId) {
        // Ambiguous duplicate name: only match via employee_id / user_id
        empByNameLower.set(name, null);
      }
    }
  }

  const userIdToEmpId = new Map<string, string>();
  for (const u of users) {
    const uid = u.id ? String(u.id).trim() : "";
    if (!uid) continue;

    const ref = u.darwinbox_ref ? String(u.darwinbox_ref).trim().toLowerCase() : "";
    const email = u.email ? String(u.email).trim().toLowerCase() : "";
    const name = u.full_name ? normalizeEmployeeName(String(u.full_name)) : "";

    const resolved =
      (ref ? empByIdLower.get(ref) : undefined) ??
      (email ? empByEmailLower.get(email) : undefined) ??
      (name ? empByNameLower.get(name) ?? undefined : undefined);

    if (resolved) {
      userIdToEmpId.set(uid, resolved);
    }
  }

  // Self-seed (user_id -> employee_id) from any team-member row that carries both,
  // so sibling rows that only carry user_id resolve cleanly even if email/name differ.
  for (const a of assignments) {
    const uid = a.user_id ? String(a.user_id).trim() : "";
    const empRaw = a.employee_id ? String(a.employee_id).trim().toLowerCase() : "";
    if (!uid || !empRaw || userIdToEmpId.has(uid)) continue;
    const canonical = empByIdLower.get(empRaw);
    if (canonical) {
      userIdToEmpId.set(uid, canonical);
    }
  }

  return function resolveEmployeeId(row: {
    employee_id?: unknown;
    user_id?: unknown;
    user_name?: unknown;
  }): string | null {
    if (row.employee_id) {
      const empRaw = String(row.employee_id).trim();
      const matched = empByIdLower.get(empRaw.toLowerCase()) ?? userIdToEmpId.get(empRaw);
      if (matched) return matched;
    }
    if (row.user_id) {
      const uid = String(row.user_id).trim();
      const matched = userIdToEmpId.get(uid) ?? empByIdLower.get(uid.toLowerCase());
      if (matched) return matched;
    }
    if (row.user_name) {
      const nameKey = normalizeEmployeeName(String(row.user_name));
      const matched = empByNameLower.get(nameKey);
      if (matched) return matched;
    }
    return null;
  };
}

function stateFor(total: number, projectCount: number): AllocationState {
  if (projectCount === 0 || total === 0) return "bench";
  if (total > 100) return "over";
  if (total === 100) return "full";
  return "under";
}

export async function buildAllocationReport(
  query: AllocationQuery = {}
): Promise<AllocationReport> {
  const from = query.from ? toDateInput(query.from) || null : null;
  const to = query.to ? toDateInput(query.to) || null : null;
  const hasRange = Boolean(from && to);
  const asOf = hasRange
    ? null
    : query.allDates
    ? null
    : (query.asOf ? toDateInput(query.asOf) || todayIST() : todayIST());

  // ── The people ────────────────────────────────────────────────
  let people = identityDb("employee_master").select(
    "employee_id",
    "full_name",
    "company_email_id",
    "designation",
    "department",
    "office_location",
    "job_level",
    "employee_status",
    "is_active"
  );

  if (!query.includeInactive) {
    people = people.where("is_active", true);
  }

  if (query.department) people = people.where("department", query.department);
  if (query.location) people = people.where("office_location", query.location);

  if (query.search) {
    const term = `%${query.search.trim().toLowerCase()}%`;
    people = people.where((b) =>
      b
        .whereRaw("lower(employee_id) like ?", [term])
        .orWhereRaw("lower(full_name) like ?", [term])
        .orWhereRaw("lower(coalesce(company_email_id, '')) like ?", [term])
        .orWhereRaw("lower(coalesce(designation, '')) like ?", [term])
    );
  }

  const employees = (await people.orderBy("employee_id")) as Record<string, unknown>[];

  // The filter dropdowns are built from the whole master, not from the
  // filtered set — otherwise choosing Kolkata removes every other
  // location from the list and you cannot get back.
  const [departmentRows, locationRows] = await Promise.all([
    identityDb("employee_master")
      .distinct("department")
      .whereNotNull("department")
      .andWhereNot("department", "")
      .orderBy("department"),
    identityDb("employee_master")
      .distinct("office_location")
      .whereNotNull("office_location")
      .andWhereNot("office_location", "")
      .orderBy("office_location"),
  ]);

  // ── Their allocations ─────────────────────────────────────────
  const employeeIds = employees.map((e) => String(e.employee_id)).filter(Boolean);

  const allocationsByEmployee = new Map<string, AllocationEntry[]>();
  const otherProjectsByEmployee = new Map<string, AllocationEntry[]>();

  if (employeeIds.length > 0) {
    const [allUsers, assignments] = await Promise.all([
      identityDb("users")
        .select("id", "darwinbox_ref", "email", "full_name")
        .catch(() => [] as Record<string, unknown>[]),
      projectDb("project_team_members as ptm")
        .join("projects as p", "p.id", "ptm.project_id")
        .whereNull("p.scrapped_at")
        .andWhere(function () {
          this.whereNull("p.status").orWhereNotIn("p.status", ["cancelled", "scrapped"]);
        })
        .select(
          "ptm.employee_id",
          "ptm.user_id",
          "ptm.user_name",
          "ptm.project_id",
          "ptm.role_in_project",
          "ptm.allocation_percent",
          "ptm.start_date",
          "ptm.end_date",
          "ptm.allocation_periods",
          "ptm.is_active",
          "p.code",
          "p.name",
          "p.status",
          "p.client_company_name",
          "p.start_date as project_start_date",
          "p.planned_end_date as project_planned_end_date"
        )
        .catch(() => [] as Record<string, unknown>[]),
    ]);

    const resolveEmployeeId = buildEmployeeResolver(employees, allUsers, assignments);

    for (const row of assignments) {
      const employeeId = resolveEmployeeId(row);
      if (!employeeId) continue;

      const isActiveRow =
        row.is_active === true || row.is_active === null || row.is_active === undefined;
      const statusLower = String(row.status ?? "").toLowerCase();
      const isLiveProject = !DEAD_STATUSES.includes(statusLower);

      const effectivePct =
        isActiveRow && isLiveProject
          ? effectiveAllocationPercent(row, { asOf, from, to })
          : null;

      const start = toDateInput(row.start_date as string) || toDateInput(row.project_start_date as string) || null;
      const end = toDateInput(row.end_date as string) || toDateInput(row.project_planned_end_date as string) || null;

      if (effectivePct !== null) {
        const list = allocationsByEmployee.get(employeeId) ?? [];
        list.push({
          projectId: String(row.project_id),
          projectCode: String(row.code ?? ""),
          projectName: String(row.name ?? ""),
          clientCompanyName: row.client_company_name ? String(row.client_company_name) : null,
          roleInProject: row.role_in_project ? String(row.role_in_project) : null,
          allocationPercent: effectivePct,
          startDate: start,
          endDate: end,
          status: row.status ? String(row.status) : null,
          allocationPeriods: parseAllocationPeriods(row.allocation_periods),
        });
        allocationsByEmployee.set(employeeId, list);
      } else {
        const cutoffDate = to || asOf;
        let timelineTag: "past" | "upcoming" | "closed" | "inactive" = "past";
        if (statusLower === "closed") {
          timelineTag = "closed";
        } else if (!isActiveRow) {
          timelineTag = "inactive";
        } else if (cutoffDate && start && start > cutoffDate) {
          timelineTag = "upcoming";
        }

        const otherList = otherProjectsByEmployee.get(employeeId) ?? [];
        otherList.push({
          projectId: String(row.project_id),
          projectCode: String(row.code ?? ""),
          projectName: String(row.name ?? ""),
          clientCompanyName: row.client_company_name ? String(row.client_company_name) : null,
          roleInProject: row.role_in_project ? String(row.role_in_project) : null,
          allocationPercent: Number(row.allocation_percent ?? 0),
          startDate: start,
          endDate: end,
          status: row.status ? String(row.status) : null,
          allocationPeriods: parseAllocationPeriods(row.allocation_periods),
          timelineTag,
        });
        otherProjectsByEmployee.set(employeeId, otherList);
      }
    }
  }

  // ── Stitch ────────────────────────────────────────────────────
  const rows: AllocationRow[] = employees.map((e) => {
    const employeeId = String(e.employee_id);
    const projects = (allocationsByEmployee.get(employeeId) ?? []).sort(
      // Biggest commitment first, so "Project 1" is the one they are
      // mostly doing. Ties break on code, so the order is stable
      // between two runs and a diff of two exports means something.
      (a, b) =>
        b.allocationPercent - a.allocationPercent ||
        a.projectCode.localeCompare(b.projectCode)
    );

    const otherProjects = (otherProjectsByEmployee.get(employeeId) ?? []).sort(
      (a, b) =>
        (b.endDate || b.startDate || "").localeCompare(a.endDate || a.startDate || "") ||
        (b.startDate || "").localeCompare(a.startDate || "") ||
        a.projectCode.localeCompare(b.projectCode)
    );

    const totalPercent = projects.reduce((sum, p) => sum + p.allocationPercent, 0);

    return {
      employeeId,
      fullName: String(e.full_name ?? ""),
      email: e.company_email_id ? String(e.company_email_id) : null,
      designation: e.designation ? String(e.designation) : null,
      department: e.department ? String(e.department) : null,
      location: e.office_location ? String(e.office_location) : null,
      grade: e.job_level ? String(e.job_level) : null,
      projects,
      otherProjects,
      totalPercent,
      state: stateFor(totalPercent, projects.length),
    };
  });

  const headcount = rows.length;
  const onBench = rows.filter((r) => r.state === "bench").length;
  const overAllocated = rows.filter((r) => r.state === "over").length;
  const totalPercentSum = rows.reduce((sum, r) => sum + r.totalPercent, 0);

  return {
    generatedAt: new Date().toISOString(),
    asOf,
    from,
    to,
    rows,
    maxProjects: rows.reduce((max, r) => Math.max(max, r.projects.length), 0),
    filters: {
      departments: departmentRows.map((r: Record<string, unknown>) => String(r.department)),
      locations: locationRows.map((r: Record<string, unknown>) => String(r.office_location)),
    },
    summary: {
      headcount,
      onBench,
      allocated: headcount - onBench,
      overAllocated,
      // Rounded for display only — every figure it is derived from is
      // kept whole, so the export and the screen never disagree.
      averageUtilisation: headcount === 0 ? 0 : Math.round(totalPercentSum / headcount),
      committedFte: Math.round((totalPercentSum / 100) * 10) / 10,
    },
  };
}

/**
 * The report as a rectangle: a header row and body rows, with the
 * positional Project N columns already flattened.
 *
 * Both exporters and the on-screen table read this, so a column can
 * never appear in the spreadsheet and not on the page.
 */
export function toMatrix(report: AllocationReport): {
  header: string[];
  rows: (string | number)[][];
} {
  const slots = Math.max(1, report.maxProjects);

  const header = ["Emp Code", "Name", "Department", "Location"];
  for (let i = 1; i <= slots; i += 1) {
    header.push(`Project ${i}`, `Project ${i} Allocation %`);
  }
  header.push("Total Allocation %", "Status");

  const STATE_LABEL: Record<AllocationState, string> = {
    bench: "On bench",
    under: "Partly allocated",
    full: "Fully allocated",
    over: "Over-allocated",
  };

  const rows = report.rows.map((r) => {
    const cells: (string | number)[] = [
      r.employeeId,
      r.fullName,
      r.department ?? "",
      r.location ?? "",
    ];
    for (let i = 0; i < slots; i += 1) {
      const p = r.projects[i];
      let projectDesc = "";
      if (p) {
        const client = p.clientCompanyName ? ` (${p.clientCompanyName})` : "";
        let dates = "";
        if (p.allocationPeriods && p.allocationPeriods.length > 0) {
          dates = " [" + p.allocationPeriods.map((pr) => `${pr.startDate} to ${pr.endDate}: ${pr.allocationPercent}%`).join("; ") + "]";
        } else if (p.startDate || p.endDate) {
          dates = ` [${p.startDate ?? ""} to ${p.endDate ?? ""}]`;
        }
        projectDesc = `${p.projectCode} — ${p.projectName}${client}${dates}`;
      }
      cells.push(projectDesc, p ? p.allocationPercent : "");
    }
    cells.push(r.totalPercent, STATE_LABEL[r.state]);
    return cells;
  });

  return { header, rows };
}

// ═══════════════════════════════════════════════════════════════
// Allocation Period Report — every resource assignment with its
// allocation period across Active, Delayed, and Closed projects.
// ═══════════════════════════════════════════════════════════════

export type ProjectPeriodState = "active" | "delayed" | "closed";

export interface AllocationPeriodReportRow {
  assignmentId: string;
  employeeId: string;
  fullName: string;
  department: string | null;
  designation: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  clientCompanyName: string | null;
  projectStatus: string;
  projectState: ProjectPeriodState;
  projectStartDate: string | null;
  projectPlannedEndDate: string | null;
  projectActualEndDate: string | null;
  roleInProject: string | null;
  allocationPercent: number;
  startDate: string | null;
  endDate: string | null;
  allocationPeriods: AllocationPeriod[] | null;
  isExtendedBeyondPlannedEnd: boolean;
  isActiveRow: boolean;
}

export interface AllocationPeriodReport {
  generatedAt: string;
  today: string;
  rows: AllocationPeriodReportRow[];
  summary: {
    totalAllocations: number;
    activeProjects: number;
    delayedProjects: number;
    closedProjects: number;
    extendedCount: number;
  };
}

export interface AllocationPeriodQuery {
  projectState?: "all" | ProjectPeriodState | null;
  from?: string | null;
  to?: string | null;
  search?: string | null;
}

export async function buildAllocationPeriodReport(
  query: AllocationPeriodQuery = {}
): Promise<AllocationPeriodReport> {
  const today = todayIST();
  const from = query.from ? toDateInput(query.from) || null : null;
  const to = query.to ? toDateInput(query.to) || null : null;
  const stateFilter = query.projectState && query.projectState !== "all" ? query.projectState : null;
  const searchTerm = (query.search || "").trim().toLowerCase();

  const [employees, allUsers, assignments] = await Promise.all([
    identityDb("employee_master")
      .select("employee_id", "full_name", "company_email_id", "designation", "department")
      .catch(() => [] as Record<string, unknown>[]),
    identityDb("users")
      .select("id", "darwinbox_ref", "email", "full_name")
      .catch(() => [] as Record<string, unknown>[]),
    projectDb("project_team_members as ptm")
      .join("projects as p", "p.id", "ptm.project_id")
      .whereNull("p.scrapped_at")
      .andWhere(function () {
        this.whereNull("p.status").orWhereNotIn("p.status", ["cancelled", "scrapped"]);
      })
      .select(
        "ptm.id as assignment_id",
        "ptm.employee_id",
        "ptm.user_id",
        "ptm.user_name",
        "ptm.project_id",
        "ptm.role_in_project",
        "ptm.allocation_percent",
        "ptm.start_date",
        "ptm.end_date",
        "ptm.allocation_periods",
        "ptm.is_active",
        "p.code",
        "p.name",
        "p.status",
        "p.client_company_name",
        "p.start_date as project_start_date",
        "p.planned_end_date as project_planned_end_date",
        "p.actual_end_date as project_actual_end_date"
      )
      .orderBy([{ column: "p.code", order: "asc" }, { column: "ptm.user_name", order: "asc" }])
      .catch(() => [] as Record<string, unknown>[]),
  ]);

  const empById = new Map<string, Record<string, unknown>>();
  for (const e of employees) {
    if (e.employee_id) empById.set(String(e.employee_id).trim(), e);
  }
  const resolveEmployeeId = buildEmployeeResolver(employees, allUsers, assignments);

  const rows: AllocationPeriodReportRow[] = [];
  const activeProjSet = new Set<string>();
  const delayedProjSet = new Set<string>();
  const closedProjSet = new Set<string>();

  for (const r of assignments) {
    const resolvedEmpId = resolveEmployeeId(r) || (r.employee_id ? String(r.employee_id).trim() : "");
    const emp = resolvedEmpId ? empById.get(resolvedEmpId) : undefined;
    const fullName = String(emp?.full_name || r.user_name || "Unknown");
    const department = emp?.department ? String(emp.department) : null;
    const designation = emp?.designation ? String(emp.designation) : null;

    const statusLower = String(r.status ?? "active").trim().toLowerCase();
    const projectStartDate = toDateInput(r.project_start_date as string) || null;
    const projectPlannedEndDate = toDateInput(r.project_planned_end_date as string) || null;
    const projectActualEndDate = toDateInput(r.project_actual_end_date as string) || null;

    let projectState: ProjectPeriodState = "active";
    if (statusLower === "closed") {
      projectState = "closed";
    } else if ((projectPlannedEndDate && projectPlannedEndDate < today) || statusLower === "on_hold") {
      projectState = "delayed";
    }

    const startDate = toDateInput(r.start_date as string) || projectStartDate || null;
    const endDate = toDateInput(r.end_date as string) || projectPlannedEndDate || null;
    const periods = parseAllocationPeriods(r.allocation_periods);
    const isExtendedBeyondPlannedEnd = Boolean(
      projectPlannedEndDate &&
        ((endDate && endDate > projectPlannedEndDate) ||
          (periods && periods.some((p) => p.endDate > projectPlannedEndDate)))
    );

    if (stateFilter && projectState !== stateFilter) continue;

    if (from || to) {
      const f = from || "0000-01-01";
      const t = to || "9999-12-31";
      if (!overlapsRange(f, t, startDate, endDate)) continue;
    }

    const projectCode = String(r.code ?? "");
    const projectName = String(r.name ?? "");
    const clientCompanyName = r.client_company_name ? String(r.client_company_name) : null;

    if (searchTerm) {
      const hay = `${resolvedEmpId} ${fullName} ${department ?? ""} ${projectCode} ${projectName} ${clientCompanyName ?? ""}`.toLowerCase();
      if (!hay.includes(searchTerm)) continue;
    }

    const pid = String(r.project_id);
    if (projectState === "closed") closedProjSet.add(pid);
    else if (projectState === "delayed") delayedProjSet.add(pid);
    else activeProjSet.add(pid);

    rows.push({
      assignmentId: String(r.assignment_id ?? `${pid}-${resolvedEmpId || fullName}`),
      employeeId: resolvedEmpId || "—",
      fullName,
      department,
      designation,
      projectId: pid,
      projectCode,
      projectName,
      clientCompanyName,
      projectStatus: statusLower,
      projectState,
      projectStartDate,
      projectPlannedEndDate,
      projectActualEndDate,
      roleInProject: r.role_in_project ? String(r.role_in_project) : null,
      allocationPercent: Number(r.allocation_percent ?? 0),
      startDate,
      endDate,
      allocationPeriods: periods,
      isExtendedBeyondPlannedEnd,
      isActiveRow: r.is_active === true || r.is_active === null || r.is_active === undefined,
    });
  }

  // Sort: Delayed first, then Active, then Closed; within each by projectCode & fullName
  const stateRank: Record<ProjectPeriodState, number> = { delayed: 0, active: 1, closed: 2 };
  rows.sort(
    (a, b) =>
      stateRank[a.projectState] - stateRank[b.projectState] ||
      a.projectCode.localeCompare(b.projectCode) ||
      a.fullName.localeCompare(b.fullName)
  );

  return {
    generatedAt: new Date().toISOString(),
    today,
    rows,
    summary: {
      totalAllocations: rows.length,
      activeProjects: activeProjSet.size,
      delayedProjects: delayedProjSet.size,
      closedProjects: closedProjSet.size,
      extendedCount: rows.filter((r) => r.isExtendedBeyondPlannedEnd).length,
    },
  };
}
