export type ProjectHealth = "on_track" | "delayed" | "overdue" | "closed" | "cancelled";

export const HEALTH_META: Record<
  ProjectHealth,
  { label: string; badgeClass: string; dotClass: string; color: string }
> = {
  on_track: {
    label: "On Track",
    badgeClass: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-600/20",
    dotClass: "bg-emerald-500",
    color: "emerald",
  },
  delayed: {
    label: "Delayed",
    badgeClass: "bg-amber-50 text-amber-800 ring-1 ring-amber-600/25",
    dotClass: "bg-amber-500",
    color: "amber",
  },
  overdue: {
    label: "Overdue",
    badgeClass: "bg-red-50 text-red-700 ring-1 ring-red-600/25",
    dotClass: "bg-red-600",
    color: "red",
  },
  closed: {
    label: "Closed",
    badgeClass: "bg-slate-100 text-slate-700 ring-1 ring-slate-400/30",
    dotClass: "bg-slate-500",
    color: "slate",
  },
  cancelled: {
    label: "Cancelled",
    badgeClass: "bg-neutral-100 text-neutral-500 ring-1 ring-neutral-300",
    dotClass: "bg-neutral-400",
    color: "neutral",
  },
};

export function computeProjectHealth(
  p: {
    status?: string | null;
    currentPhase?: string | null;
    targetEndDate?: string | null;
    plannedEndDate?: string | null;
  },
  todayIso?: string
): ProjectHealth {
  const status = String(p.status ?? "").trim().toLowerCase();
  if (status === "closed") return "closed";
  if (status === "cancelled") return "cancelled";

  // Projects in Closure phase are wrapping up and should not be marked overdue.
  const phase = String(p.currentPhase ?? "").trim().toLowerCase();
  if (phase === "closure") {
    return status === "on_hold" ? "delayed" : "on_track";
  }

  const today = todayIso ?? new Date().toISOString().slice(0, 10);
  const targetEnd = p.targetEndDate ? String(p.targetEndDate).slice(0, 10) : null;
  const plannedEnd = p.plannedEndDate ? String(p.plannedEndDate).slice(0, 10) : null;

  if (targetEnd && targetEnd < today) return "overdue";
  if ((plannedEnd && plannedEnd < today) || status === "on_hold") return "delayed";
  return "on_track";
}

export interface ProjectCompletenessInput {
  budgetInr?: number | null;
  salesOrderNumber?: string | null;
  targetMarginPercent?: number | null;
  targetCostInr?: number | null;
  nonPmMemberCount?: number;
  unsetAllocationCount?: number;
  invoiceCount?: number;
}

export function computeIncompleteReasons(p: ProjectCompletenessInput): string[] {
  const reasons: string[] = [];
  const hasOrderValue = p.budgetInr != null && Number(p.budgetInr) > 0;
  const hasInvoices = (p.invoiceCount ?? 0) > 0;
  if (!hasOrderValue && !p.salesOrderNumber && !hasInvoices) {
    reasons.push("No Invoicing Details");
  }
  if ((p.nonPmMemberCount ?? 0) === 0) {
    reasons.push("No Non-PM Resources");
  }
  if ((p.unsetAllocationCount ?? 0) > 0) {
    reasons.push("Allocation Not Set");
  }
  if (
    (p.targetMarginPercent == null || !Number.isFinite(Number(p.targetMarginPercent))) &&
    (p.targetCostInr == null || Number(p.targetCostInr) <= 0)
  ) {
    reasons.push("No Target Margin");
  }
  return reasons;
}
