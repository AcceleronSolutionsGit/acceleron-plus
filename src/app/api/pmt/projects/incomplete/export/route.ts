import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { getProjects } from "@/lib/api";
import { projectDb } from "@/lib/db";
import { requireSession, projectsManagedBy, projectsAllocatedTo } from "@/lib/auth";
import { canSeeProjectFinancials, redactProjectFinancials } from "@/lib/permissions";
import { computeProjectHealth, computeIncompleteReasons, HEALTH_META } from "@/lib/project-health";

export const runtime = "nodejs";

const NAVY = "FF212F60";
const AMBER_FILL = "FFFFF8E1";
const RED_FILL = "FFFFEBEE";

const STATUS_GROUPS: Record<string, string[]> = {
  all: [],
  active: ["active"],
  pipeline: ["initiated", "planning"],
  on_hold: ["on_hold"],
  closed: ["closed", "cancelled"],
};

function marginTier(marginPercent: number | null | undefined): string {
  if (marginPercent === null || marginPercent === undefined || !Number.isFinite(Number(marginPercent))) {
    return "none";
  }
  const m = Number(marginPercent);
  if (m >= 25) return "green";
  if (m >= 15) return "yellow";
  if (m >= 5) return "orange";
  return "red";
}

function escapeCsv(val: unknown): string {
  if (val === null || val === undefined) return '""';
  const str = String(val).replace(/"/g, '""');
  return `"${str}"`;
}

function fmtDate(val: unknown): string {
  if (!val) return "";
  const s = String(val).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-");
    return `${d}/${m}/${y}`;
  }
  return String(val);
}

export async function GET(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;

    const url = new URL(req.url);
    const format = (url.searchParams.get("format") || "xlsx").toLowerCase();
    const qParam = (url.searchParams.get("q") || "").trim().toLowerCase();
    const statusParam = url.searchParams.get("status") || "all";
    const phaseParam = url.searchParams.get("phase") || "all";
    const categoryParam = url.searchParams.get("category") || "all";
    const projectTypeParam = url.searchParams.get("projectType") || "all";
    const classificationParam = url.searchParams.get("classification") || "all";
    const clientParam = url.searchParams.get("client") || "all";
    const managerParam = url.searchParams.get("manager") || "all";
    const marginParam = url.searchParams.get("margin") || "all";
    const healthParam = url.searchParams.get("health") || "all";

    const projects = await getProjects();
    const viewer = { role: auth.session.role, userId: auth.session.userId };
    const isDmOrPm =
      auth.session.role === "pm" ||
      auth.session.roleCode === "delivery_manager" ||
      Boolean(auth.session.additionalRoleCodes?.some((c: string) => /delivery.?manager/i.test(c)));
    const [managed, allocated] = await Promise.all([
      projectsManagedBy(auth.session.userId, isDmOrPm),
      projectsAllocatedTo(auth.session.userId),
    ]);
    const isAdmin =
      auth.session.role === "admin" ||
      Boolean(auth.session.additionalRoles?.includes("admin"));
    const targetProjects = isAdmin
      ? projects
      : projects.filter((p) => managed.has(p.id) || allocated.has(p.id));

    const targetIds = targetProjects.map((p) => p.id);
    const [teamRows, invoiceRows] =
      targetIds.length > 0
        ? await Promise.all([
            projectDb("project_team_members")
              .whereIn("project_id", targetIds)
              .andWhere(function () {
                this.where("is_active", true).orWhereNull("is_active");
              })
              .select("project_id", "role_in_project", "allocation_percent")
              .catch(() => []),
            projectDb("project_invoices")
              .whereIn("project_id", targetIds)
              .select("project_id")
              .count("id as cnt")
              .groupBy("project_id")
              .catch(() => []),
          ])
        : [[], []];

    const invCountMap = new Map<string, number>();
    for (const r of invoiceRows as Record<string, unknown>[]) {
      invCountMap.set(String(r.project_id), Number(r.cnt ?? 0));
    }

    const teamStatsMap = new Map<string, { nonPm: number; unsetAlloc: number }>();
    for (const r of teamRows as Record<string, unknown>[]) {
      const pid = String(r.project_id);
      const roleStr = String(r.role_in_project ?? "").toLowerCase();
      const isPmRole = roleStr.includes("project manager") || roleStr === "pm";
      const cur = teamStatsMap.get(pid) ?? { nonPm: 0, unsetAlloc: 0 };
      if (!isPmRole) cur.nonPm += 1;
      if (r.allocation_percent == null || Number(r.allocation_percent) <= 0) {
        cur.unsetAlloc += 1;
      }
      teamStatsMap.set(pid, cur);
    }

    const terms = qParam.split(/\s+/).filter(Boolean);

    const rows = targetProjects
      .map((project) => {
        const canSeeMoney = canSeeProjectFinancials(viewer, project, managed);
        const base = canSeeMoney ? project : redactProjectFinancials(project);
        const tStats = teamStatsMap.get(project.id) ?? { nonPm: 0, unsetAlloc: 0 };
        const invoiceCount = invCountMap.get(project.id) ?? 0;
        const health = computeProjectHealth(project);
        const incompleteReasons = computeIncompleteReasons({
          budgetInr: project.budgetInr != null ? Number(project.budgetInr) : null,
          salesOrderNumber: project.zohoSalesOrderRef,
          targetMarginPercent: project.targetMarginPercent,
          targetCostInr: project.targetCostInr,
          nonPmMemberCount: tStats.nonPm,
          unsetAllocationCount: tStats.unsetAlloc,
          invoiceCount,
        });
        return {
          ...base,
          canSeeMoney,
          health,
          incompleteReasons,
          nonPmMemberCount: tStats.nonPm,
          unsetAllocationCount: tStats.unsetAlloc,
          invoiceCount,
        };
      })
      .filter((p) => {
        if (p.incompleteReasons.length === 0) return false;
        if (statusParam !== "all" && STATUS_GROUPS[statusParam] && !STATUS_GROUPS[statusParam].includes(p.status)) {
          return false;
        }
        if (phaseParam !== "all" && (p.currentPhase || "Discovery") !== phaseParam) return false;
        if (categoryParam !== "all" && (p.category || "Uncategorized").toLowerCase() !== categoryParam.toLowerCase()) {
          return false;
        }
        if (projectTypeParam !== "all" && (p.projectType || "").toLowerCase() !== projectTypeParam.toLowerCase()) {
          return false;
        }
        if (classificationParam !== "all" && (p.classification || "non_group") !== classificationParam) {
          return false;
        }
        if (clientParam !== "all" && (p.clientCompanyName || "Internal") !== clientParam) return false;
        if (healthParam !== "all" && p.health !== healthParam) return false;
        if (marginParam !== "all" && marginTier(p.targetMarginPercent) !== marginParam) return false;
        const managers = p.managers ?? [];
        if (managerParam === "none" && managers.length > 0) return false;
        if (managerParam !== "all" && managerParam !== "none" && !managers.some((m) => m.key === managerParam)) {
          return false;
        }
        if (terms.length > 0) {
          const hay = [
            p.code,
            p.name,
            p.clientCompanyName,
            p.description,
            p.zohoSalesOrderRef,
            p.poDetails,
            ...managers.map((m) => m.fullName),
          ]
            .filter(Boolean)
            .join(" ")
            .toLowerCase();
          if (!terms.every((t) => hay.includes(t))) return false;
        }
        return true;
      })
      .sort((a, b) => b.incompleteReasons.length - a.incompleteReasons.length || a.code.localeCompare(b.code));

    const dateTag = new Date().toISOString().slice(0, 10);

    // ── CSV Export ──────────────────────────────────────────────────
    if (format === "csv") {
      const headers = [
        "Project Code",
        "Project Name",
        "Client / Company",
        "Classification",
        "Category",
        "Project Type",
        "AMS",
        "Status",
        "Phase",
        "Health",
        "Project Managers",
        "Zoho Sales Order Ref",
        "PO Details",
        "Order Value (INR)",
        "Target Margin %",
        "Target Cost (INR)",
        "Start Date",
        "Planned End Date",
        "Actual End Date",
        "Non-PM Resources",
        "Unset Allocations",
        "Invoices",
        "Missing Info Count",
        "Missing Info Details",
      ];

      const lines = [headers.join(",")];
      for (const p of rows) {
        const pmNames = (p.managers ?? []).map((m) => m.fullName).join("; ");
        const healthLabel = HEALTH_META[p.health]?.label ?? p.health;
        lines.push(
          [
            escapeCsv(p.code),
            escapeCsv(p.name),
            escapeCsv(p.clientCompanyName || "Internal"),
            escapeCsv(p.classification === "group" ? "Group" : "Non-Group"),
            escapeCsv(p.category || ""),
            escapeCsv(p.projectType || ""),
            escapeCsv(p.isAms ? "Yes" : "No"),
            escapeCsv(p.status),
            escapeCsv(p.currentPhase || "Discovery"),
            escapeCsv(healthLabel),
            escapeCsv(pmNames || "Unassigned"),
            escapeCsv(p.zohoSalesOrderRef || ""),
            escapeCsv(p.poDetails || ""),
            p.canSeeMoney ? (p.budgetInr ?? "") : '"Restricted"',
            p.canSeeMoney ? (p.targetMarginPercent ?? "") : '"Restricted"',
            p.canSeeMoney ? (p.targetCostInr ?? "") : '"Restricted"',
            escapeCsv(fmtDate(p.startDate)),
            escapeCsv(fmtDate(p.plannedEndDate)),
            escapeCsv(fmtDate(p.actualEndDate)),
            p.nonPmMemberCount,
            p.unsetAllocationCount,
            p.invoiceCount,
            p.incompleteReasons.length,
            escapeCsv(p.incompleteReasons.join("; ")),
          ].join(",")
        );
      }

      const csv = "\uFEFF" + lines.join("\r\n");
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="incomplete_projects_${dateTag}.csv"`,
        },
      });
    }

    // ── Excel (.xlsx) Export ────────────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Acceleron Plus";
    wb.created = new Date();

    const ws = wb.addWorksheet("Incomplete Projects");
    ws.columns = [
      { header: "Project Code", key: "code", width: 14 },
      { header: "Project Name", key: "name", width: 38 },
      { header: "Client / Company", key: "client", width: 32 },
      { header: "Classification", key: "classification", width: 14 },
      { header: "Category", key: "category", width: 16 },
      { header: "Project Type", key: "projectType", width: 18 },
      { header: "AMS", key: "isAms", width: 8 },
      { header: "Status", key: "status", width: 12 },
      { header: "Phase", key: "phase", width: 14 },
      { header: "Health", key: "health", width: 12 },
      { header: "Project Managers", key: "managers", width: 28 },
      { header: "Zoho SO Ref", key: "soRef", width: 18 },
      { header: "PO Details", key: "po", width: 22 },
      { header: "Order Value (INR)", key: "orderValue", width: 18 },
      { header: "Target Margin %", key: "margin", width: 15 },
      { header: "Target Cost (INR)", key: "targetCost", width: 18 },
      { header: "Start Date", key: "startDate", width: 13 },
      { header: "Planned End", key: "plannedEnd", width: 13 },
      { header: "Actual End", key: "actualEnd", width: 13 },
      { header: "Non-PM Team", key: "nonPm", width: 13 },
      { header: "Unset Alloc", key: "unsetAlloc", width: 13 },
      { header: "Invoices", key: "invoices", width: 10 },
      { header: "Missing Count", key: "missingCount", width: 14 },
      { header: "Missing Info Details", key: "missingDetails", width: 48 },
    ];

    const headerRow = ws.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11, name: "Calibri" };
    headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    headerRow.alignment = { vertical: "middle", horizontal: "center" };
    headerRow.height = 24;
    ws.views = [{ state: "frozen", ySplit: 1 }];
    ws.autoFilter = { from: "A1", to: "X1" };

    for (const p of rows) {
      const pmNames = (p.managers ?? []).map((m) => m.fullName).join(", ");
      const healthLabel = HEALTH_META[p.health]?.label ?? p.health;
      const r = ws.addRow({
        code: p.code,
        name: p.name,
        client: p.clientCompanyName || "Internal",
        classification: p.classification === "group" ? "Group" : "Non-Group",
        category: p.category || "",
        projectType: p.projectType || "",
        isAms: p.isAms ? "Yes" : "No",
        status: p.status,
        phase: p.currentPhase || "Discovery",
        health: healthLabel,
        managers: pmNames || "Unassigned",
        soRef: p.zohoSalesOrderRef || "",
        po: p.poDetails || "",
        orderValue: p.canSeeMoney ? (p.budgetInr != null ? Number(p.budgetInr) : null) : "Restricted",
        margin: p.canSeeMoney ? (p.targetMarginPercent != null ? Number(p.targetMarginPercent) : null) : "Restricted",
        targetCost: p.canSeeMoney ? (p.targetCostInr != null ? Number(p.targetCostInr) : null) : "Restricted",
        startDate: fmtDate(p.startDate),
        plannedEnd: fmtDate(p.plannedEndDate),
        actualEnd: fmtDate(p.actualEndDate),
        nonPm: p.nonPmMemberCount,
        unsetAlloc: p.unsetAllocationCount,
        invoices: p.invoiceCount,
        missingCount: p.incompleteReasons.length,
        missingDetails: p.incompleteReasons.join("; "),
      });

      r.alignment = { vertical: "middle", wrapText: true };
      const fillArgb = p.incompleteReasons.length >= 3 ? RED_FILL : AMBER_FILL;
      r.getCell("missingCount").fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
      r.getCell("missingCount").font = { bold: true };
      r.getCell("missingDetails").fill = { type: "pattern", pattern: "solid", fgColor: { argb: fillArgb } };
    }

    // Sheet 2: Summary by Missing Reason
    const summaryWs = wb.addWorksheet("Summary");
    summaryWs.columns = [
      { header: "Missing Information Category", key: "reason", width: 34 },
      { header: "Project Count", key: "count", width: 16 },
    ];
    const sumHeader = summaryWs.getRow(1);
    sumHeader.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11, name: "Calibri" };
    sumHeader.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
    sumHeader.height = 24;

    const reasonCounts = new Map<string, number>();
    for (const p of rows) {
      for (const reason of p.incompleteReasons) {
        reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
      }
    }
    summaryWs.addRow({ reason: "Total Incomplete Projects", count: rows.length }).font = { bold: true };
    for (const [reason, count] of [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])) {
      summaryWs.addRow({ reason, count });
    }

    const buffer = await wb.xlsx.writeBuffer();
    return new NextResponse(buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="incomplete_projects_${dateTag}.xlsx"`,
      },
    });
  } catch (err) {
    console.error("[pmt.projects.incomplete.export] failed:", err);
    return NextResponse.json({ error: "Failed to export incomplete projects." }, { status: 500 });
  }
}
