"use client";

import React, { useEffect, useId, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { ManagerField, type PickedManager } from "@/components/project/ManagerPicker";
import { cn, formatCurrency } from "@/lib/utils";
import { toDateInput, todayISO } from "@/lib/dates";
import { Project } from "@/lib/types";
import { PROJECT_TAXONOMY, getTypesForCategory, getCategoryForType, normalizeCategory } from "@/lib/project-types";
import { withBase } from "@/lib/base-path";

const PHASES = [
  "Discovery",
  "Design",
  "Build",
  "Execution",
  "Testing",
  "UAT",
  "Go-Live",
  "Hypercare",
  "Support",
  "Closure",
];

const STATUSES = [
  { value: "initiated", label: "Initiated" },
  { value: "planning", label: "Planning" },
  { value: "active", label: "Active" },
  { value: "on_hold", label: "On Hold" },
  { value: "closed", label: "Closed" },
  { value: "cancelled", label: "Cancelled" },
];

function lakhs(value: string): string | null {
  const n = Number(value);
  if (!value || !Number.isFinite(n) || n <= 0) return null;
  if (n >= 1e7) return `${(n / 1e7).toFixed(2).replace(/\.?0+$/, "")} crore`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(2).replace(/\.?0+$/, "")} lakh`;
  return null;
}

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("space-y-4", className)}>
      <h2 className="text-sm font-bold uppercase tracking-widest text-navy-400">{title}</h2>
      {children}
    </section>
  );
}

export function ProjectEditClient({ project, permissions }: { project: Project, permissions: any }) {
  const router = useRouter();

  const initialCategory = normalizeCategory(
    project.category || (project.projectType ? getCategoryForType(project.projectType) : null) || "SAP"
  );

  const [draft, setDraft] = useState({
    name: project.name,
    description: project.description || "",
    clientCompanyName: project.clientCompanyName || "",
    status: project.status,
    currentPhase: project.currentPhase || "Discovery",
    category: initialCategory,
    projectType: project.projectType || "",
    budgetInr: project.budgetInr ? String(project.budgetInr) : "",
    targetMarginPercent: project.targetMarginPercent !== undefined && project.targetMarginPercent !== null ? String(project.targetMarginPercent) : "",
    overheadPercent: project.overheadPercent !== undefined && project.overheadPercent !== null ? String(project.overheadPercent) : "0",
    startDate: toDateInput(project.startDate),
    plannedEndDate: toDateInput(project.plannedEndDate),
    actualEndDate: toDateInput(project.actualEndDate),
    classification: project.classification || "non_group",
    zohoSalesOrderRef: project.zohoSalesOrderRef || "",
    poDetails: project.poDetails || "",
  });

  const [managers, setManagers] = useState<PickedManager[]>(() => {
    if (project.projectManagerUserId) {
      return [{
        key: `user:${project.projectManagerUserId}`,
        fullName: project.projectManager?.fullName || "Assigned PM",
        jobLevel: project.projectManager?.jobLevel || null,
        employeeId: (project.projectManager as any)?.darwinboxRef || null,
        userId: project.projectManagerUserId,
      }];
    }
    return [];
  });
  const [deliveryManager, setDeliveryManager] = useState<PickedManager[]>(() => {
    if (project.deliveryManagerUserId) {
      return [{
        key: project.deliveryManagerUserId.startsWith("emp:") || project.deliveryManagerUserId.startsWith("user:")
          ? project.deliveryManagerUserId
          : `user:${project.deliveryManagerUserId}`,
        fullName: "Assigned Delivery Manager",
        jobLevel: null,
        employeeId: null,
        userId: project.deliveryManagerUserId,
      }];
    }
    return [];
  });
  
  const [submitting, setSubmitting] = useState(false);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [clientNames, setClientNames] = useState<string[]>([]);
  const clientListId = useId();
  const [taxonomy, setTaxonomy] = useState<{ code: string; name: string; label?: string; types: { name: string }[] }[]>(() =>
    PROJECT_TAXONOMY.map((item) => ({
      code: item.category,
      name: item.label || item.category,
      label: item.label || item.category,
      types: item.types.map((t) => ({ name: t })),
    }))
  );

  useEffect(() => {
    fetch("/api/pmt/taxonomy")
      .then((res) => res.json())
      .then((data) => {
        if (data?.success && data?.categories?.length > 0) {
          setTaxonomy(data.categories);
        }
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    fetch("/api/pmt/projects")
      .then((res) => res.json())
      .then((data) => {
        if (!data?.projects) return;
        const set = new Set<string>();
        for (const p of data.projects) {
          if (p.clientCompanyName) set.add(p.clientCompanyName);
        }
        setClientNames(Array.from(set).sort());
      })
      .catch(() => null);
  }, []);

  // Initialize managers if they already exist
  useEffect(() => {
    fetch("/api/pmt/people")
      .then((res) => res.json())
      .then((data) => {
        if (!data?.people) return;
        
        if (project.projectManagerUserId) {
          const pm = data.people.find((p: any) => p.userId === project.projectManagerUserId || p.key === project.projectManagerUserId || p.key === `user:${project.projectManagerUserId}`);
          if (pm) setManagers([pm]);
        }
        
        if (project.deliveryManagerUserId) {
          const dm = data.people.find((p: any) => p.userId === project.deliveryManagerUserId || p.key === project.deliveryManagerUserId || p.key === `user:${project.deliveryManagerUserId}`);
          if (dm) setDeliveryManager([dm]);
        }
      })
      .catch(() => null);
  }, [project.projectManagerUserId, project.deliveryManagerUserId]);

  const set = (key: keyof typeof draft, val: string) => {
    setDraft((d) => ({ ...d, [key]: val }));
    setTouched(true);
  };

  const show = (key: keyof typeof draft) => {
    if (!touched && !submitting) return undefined;
    if (key === "name" && !draft.name.trim()) return "Name is required";
    if (key === "startDate" && !draft.startDate) return "Start date is required";
    if (key === "plannedEndDate") {
      if (!draft.plannedEndDate) return "Planned end date is required";
      if (draft.startDate && draft.plannedEndDate < draft.startDate) {
        return "End date must be after start date";
      }
    }
    return undefined;
  };

  const isValid = !show("name") && !show("startDate") && !show("plannedEndDate");

  const submit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setTouched(true);
    if (!isValid) return;

    setSubmitting(true);
    setServerError(null);

    try {
      const payload: Record<string, any> = {
        name: draft.name.trim(),
        description: draft.description.trim() || null,
        clientCompanyName: draft.clientCompanyName.trim() || null,
        status: draft.status,
        currentPhase: draft.currentPhase,
        classification: draft.classification,
        category: draft.category || null,
        projectType: draft.projectType || null,
        zohoSalesOrderRef: draft.zohoSalesOrderRef.trim() || null,
        poDetails: draft.poDetails.trim() || null,
        startDate: draft.startDate || null,
        plannedEndDate: draft.plannedEndDate || null,
        actualEndDate: draft.status === "closed" ? (draft.actualEndDate || todayISO()) : (draft.actualEndDate || null),
      };

      if (permissions.canChangeProjectManager) {
        if (managers.length > 0) {
          payload.managers = managers.map((m) => m.key);
          payload.projectManagerUserId =
            managers[0]?.userId ||
            (managers[0]?.key?.startsWith("user:") ? managers[0].key.slice(5) : null) ||
            managers[0]?.key ||
            null;
        } else {
          payload.managers = [];
          payload.projectManagerUserId = null;
        }

        payload.deliveryManagerUserId =
          deliveryManager[0]?.userId ||
          deliveryManager[0]?.key ||
          null;
      }
      if (permissions.canViewFinancials) {
        payload.budgetInr = draft.budgetInr ? Number(draft.budgetInr) : null;
        payload.targetMarginPercent = draft.targetMarginPercent !== "" ? Number(draft.targetMarginPercent) : null;
        payload.overheadPercent = draft.overheadPercent !== "" ? Number(draft.overheadPercent) : 0;
      }

      const res = await fetch(`/api/pmt/projects/${project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || data?.error) {
        throw new Error(data?.error || "Could not save project");
      }

      router.refresh();
      window.location.href = withBase(`/pmt/${project.code || project.id}`);
    } catch (err: any) {
      setServerError(err.message || "A network error occurred.");
      setSubmitting(false);
    }
  };

  const budgetWords = lakhs(draft.budgetInr);
  const orderValueNum = Number(draft.budgetInr) || 0;
  const targetMarginNum = draft.targetMarginPercent !== "" ? Number(draft.targetMarginPercent) : null;
  const hasTargetMargin = targetMarginNum !== null && Number.isFinite(targetMarginNum);
  const targetCostNum = orderValueNum > 0 && hasTargetMargin
    ? Math.round(orderValueNum * (1 - targetMarginNum / 100))
    : 0;
  const targetMarginAmount = orderValueNum > 0 && hasTargetMargin ? Math.round(orderValueNum * (targetMarginNum / 100)) : 0;

  return (
    <div className="flex h-[calc(100vh-64px)] flex-col bg-surface-2 md:flex-row">
      <div className="flex-1 overflow-y-auto p-4 sm:p-8 md:p-12">
        <div className="mx-auto max-w-2xl">
          <div className="mb-8">
            <button
              onClick={() => router.back()}
              className="group mb-4 flex items-center gap-1.5 text-[13px] font-semibold text-navy-400 hover:text-navy-900 transition-colors"
            >
              <svg aria-hidden viewBox="0 0 16 16" className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-0.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M10 12L6 8l4-4" />
              </svg>
              Cancel edit
            </button>
            <h1 className="text-2xl font-bold tracking-tight text-navy-900">
              Edit Project: {project.code}
            </h1>
          </div>

          <form
            onSubmit={submit}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) submit();
            }}
            className="space-y-8"
            noValidate
          >
            {serverError && (
              <div role="alert" className="rounded-lg border border-danger/25 bg-danger-bg px-3.5 py-2.5 text-[13px] text-danger">
                {serverError}
              </div>
            )}

            <Section title="The project">
              <Input
                label="Project name"
                required
                value={draft.name}
                onChange={(e) => set("name", e.target.value)}
                error={show("name")}
                autoComplete="off"
                maxLength={200}
              />
              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label="Status"
                  value={draft.status}
                  onChange={(e) => {
                    const nextStatus = e.target.value;
                    set("status", nextStatus);
                    if (nextStatus === "closed" && !draft.actualEndDate) {
                      set("actualEndDate", todayISO());
                    }
                  }}
                >
                  {STATUSES.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Classification"
                  value={draft.classification}
                  onChange={(e) => set("classification", e.target.value)}
                >
                  <option value="group">Group</option>
                  <option value="non_group">Non-Group</option>
                </Select>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Select
                  label="Category"
                  value={draft.category}
                  onChange={(e) => {
                    const newCat = e.target.value;
                    const catObj = taxonomy.find((c) => c.code.toUpperCase() === newCat.toUpperCase());
                    const validTypes = catObj?.types?.map((t) => t.name) || getTypesForCategory(newCat);
                    setDraft((d) => ({
                      ...d,
                      category: newCat,
                      projectType: validTypes.includes(d.projectType) ? d.projectType : (validTypes[0] || ""),
                    }));
                    setTouched(true);
                  }}
                >
                  {taxonomy.map((item) => (
                    <option key={item.code} value={item.code}>
                      {item.label || item.name || item.code}
                    </option>
                  ))}
                </Select>
                <Select
                  label="Project Type"
                  value={draft.projectType}
                  onChange={(e) => {
                    const newType = e.target.value;
                    let inferredCat: string | null = null;
                    for (const cat of taxonomy) {
                      if (cat.types?.some((t) => t.name.toLowerCase() === newType.toLowerCase())) {
                        inferredCat = cat.code;
                        break;
                      }
                    }
                    if (!inferredCat) inferredCat = getCategoryForType(newType);

                    setDraft((d) => ({
                      ...d,
                      projectType: newType,
                      ...(inferredCat ? { category: inferredCat } : {}),
                    }));
                    setTouched(true);
                  }}
                >
                  <option value="">Select project type</option>
                  {(() => {
                    const activeCat = taxonomy.find((c) => c.code.toUpperCase() === draft.category.toUpperCase());
                    const validTypes = activeCat?.types?.map((t) => t.name) || getTypesForCategory(draft.category);
                    const list = [...validTypes];
                    if (draft.projectType && !list.includes(draft.projectType)) {
                      list.unshift(draft.projectType);
                    }
                    return list.map((type) => (
                      <option key={type} value={type}>
                        {type}
                      </option>
                    ));
                  })()}
                </Select>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Client company"
                  value={draft.clientCompanyName}
                  onChange={(e) => set("clientCompanyName", e.target.value)}
                  placeholder="Leave blank for internal work"
                  list={clientListId}
                  autoComplete="off"
                />
                <Select
                  label="Project phase"
                  value={draft.currentPhase}
                  onChange={(e) => set("currentPhase", e.target.value)}
                >
                  {PHASES.map((ph) => (
                    <option key={ph} value={ph}>
                      {ph}
                    </option>
                  ))}
                </Select>
              </div>
              <datalist id={clientListId}>
                {clientNames.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              <Textarea
                label="Description"
                value={draft.description}
                onChange={(e) => set("description", e.target.value)}
                placeholder="Goals, scope and the business value"
                rows={3}
              />
            </Section>

            <Section title="Commercial references">
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Zoho Sales Order No"
                  value={draft.zohoSalesOrderRef}
                  onChange={(e) => set("zohoSalesOrderRef", e.target.value)}
                  placeholder="e.g. SO-12345"
                  autoComplete="off"
                />
                <Input
                  label="PO Details"
                  value={draft.poDetails}
                  onChange={(e) => set("poDetails", e.target.value)}
                  placeholder="PO number or details"
                  autoComplete="off"
                />
              </div>
            </Section>

            <Section title="Ownership">
              <div className="grid gap-4 sm:grid-cols-2">
                {permissions.canChangeProjectManager ? (
                  <>
                    <ManagerField
                      label="Lead PM"
                      value={managers}
                      onChange={(m) => setManagers(m.slice(0, 1))}
                      hint="Select the lead project manager."
                    />
                    <ManagerField
                      label="Delivery manager"
                      value={deliveryManager}
                      onChange={(m) => setDeliveryManager(m.slice(0, 1))}
                      hint="Select the delivery manager."
                    />
                  </>
                ) : (
                  <>
                    <div>
                      <label className="block text-sm font-medium text-navy-700 mb-1">Lead PM</label>
                      <div className="px-3 py-2 border rounded bg-gray-50 text-gray-500 text-sm">
                        {project.projectManager?.fullName || "Unassigned"}
                      </div>
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-navy-700 mb-1">Delivery Manager</label>
                      <div className="px-3 py-2 border rounded bg-gray-50 text-gray-500 text-sm">
                        {project.deliveryManagerUserId ? "Assigned" : "Unassigned"}
                      </div>
                    </div>
                  </>
                )}
              </div>
            </Section>

            <Section title="Schedule & order value">
              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Start date"
                  type="date"
                  required
                  value={draft.startDate}
                  onChange={(e) => set("startDate", e.target.value)}
                  error={show("startDate")}
                />
                <Input
                  label="Planned end"
                  type="date"
                  required
                  value={draft.plannedEndDate}
                  min={draft.startDate || undefined}
                  onChange={(e) => set("plannedEndDate", e.target.value)}
                  error={show("plannedEndDate")}
                />
                {(draft.status === "closed" || draft.actualEndDate) && (
                  <Input
                    label="Actual end date"
                    type="date"
                    required={draft.status === "closed"}
                    value={draft.actualEndDate}
                    min={draft.startDate || undefined}
                    onChange={(e) => set("actualEndDate", e.target.value)}
                    hint="Captured when the project is closed (Planned End stays unchanged)."
                  />
                )}
              </div>
              {permissions.canViewFinancials ? (
                <div className="space-y-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Input
                      label="Order Value (Billable Value)"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={1000}
                      leading="₹"
                      value={draft.budgetInr}
                      onChange={(e) => set("budgetInr", e.target.value)}
                      placeholder="0"
                      error={show("budgetInr")}
                      hint={
                        draft.budgetInr && Number(draft.budgetInr) > 0
                          ? `${formatCurrency(Number(draft.budgetInr))}${budgetWords ? ` · ${budgetWords}` : ""}`
                          : "Total billable value of the order."
                      }
                    />
                    <Input
                      label="Target Margin (%)"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      step={0.5}
                      value={draft.targetMarginPercent}
                      onChange={(e) => set("targetMarginPercent", e.target.value)}
                      placeholder="e.g. 25"
                      hint={
                        targetMarginNum !== null && orderValueNum > 0
                          ? `Margin: ${formatCurrency(targetMarginAmount)} (${targetMarginNum}%)`
                          : "Target profitability margin %"
                      }
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    {/* System Calculated Target Cost */}
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-navy-500 mb-1">
                        Target Cost (Cost Ceiling)
                      </label>
                      <div className="flex flex-col justify-center rounded-xl border border-emerald-600/20 bg-emerald-50/50 p-3 min-h-[58px]">
                        <div className="flex items-center justify-between">
                          <span className="text-base font-bold text-emerald-950 tabular-nums">
                            {hasTargetMargin && orderValueNum > 0 ? formatCurrency(targetCostNum) : formatCurrency(0)}
                          </span>
                          <span className="px-2 py-0.5 rounded text-[10.5px] font-bold uppercase tracking-wider bg-emerald-100 text-emerald-800 border border-emerald-300">
                            {hasTargetMargin ? "Auto-Calculated" : "Unconfigured"}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-emerald-700">
                          {hasTargetMargin && orderValueNum > 0
                            ? `Order Value (₹${orderValueNum.toLocaleString()}) − ${targetMarginNum}% margin`
                            : "Not calculated (default ₹0) — configure Target Margin % to set Target Cost"}
                        </p>
                      </div>
                    </div>

                    <Input
                      label="Overhead Margin (%)"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      step={0.5}
                      value={draft.overheadPercent}
                      onChange={(e) => set("overheadPercent", e.target.value)}
                      placeholder="e.g. 10"
                      hint="Applied to labor costs for overhead loading."
                    />

                    {/* Remaining Balance */}
                    <div>
                      <label className="block text-xs font-semibold uppercase tracking-wider text-navy-500 mb-1">
                        Remaining Contract Balance
                      </label>
                      <div className="flex flex-col justify-center rounded-xl border border-navy-200 bg-surface-2 p-3 min-h-[58px]">
                        <div className="flex items-center justify-between">
                          <span className={cn(
                            "text-base font-bold tabular-nums",
                            project.balanceAmount !== undefined && Number(project.balanceAmount) < 0 ? "text-rose-600" : "text-navy-900"
                          )}>
                            {project.balanceAmount !== undefined && project.balanceAmount !== null
                              ? formatCurrency(Number(project.balanceAmount))
                              : "—"}
                          </span>
                          <span className="px-2 py-0.5 rounded text-[10.5px] font-bold uppercase tracking-wider bg-navy-100 text-navy-700 border border-navy-200">
                            {project.invoicedAmount ? `Billed: ${formatCurrency(Number(project.invoicedAmount))}` : "Unbilled"}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-navy-500">
                          Order Value − Invoiced Amount (from sales orders)
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-navy-700 mb-1">Order Value & Financials</label>
                  <div className="px-3 py-2 border rounded bg-gray-50 text-gray-500 text-sm">
                    Hidden (Restricted view)
                  </div>
                </div>
              )}
            </Section>

            <div className="flex items-center justify-end gap-3 border-t border-navy-900/10 pt-6">
              <Button type="button" variant="secondary" onClick={() => router.back()}>
                Cancel
              </Button>
              <Button type="submit" loading={submitting}>
                Save Changes
              </Button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
