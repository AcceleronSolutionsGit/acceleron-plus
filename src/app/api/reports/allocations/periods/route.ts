import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { requireCapabilityGlobally } from "@/lib/auth";
import { serverError } from "@/lib/route-helpers";
import { buildAllocationPeriodReport, type ProjectPeriodState } from "@/lib/allocations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function escapeCsv(val: unknown): string {
  if (val === null || val === undefined) return '""';
  return `"${String(val).replace(/"/g, '""')}"`;
}

function formatPeriodList(
  startDate: string | null,
  endDate: string | null,
  periods: Array<{ startDate: string; endDate: string; allocationPercent: number }> | null
): string {
  if (periods && periods.length > 0) {
    return periods.map((p) => `${p.startDate} to ${p.endDate} (${p.allocationPercent}%)`).join("; ");
  }
  return `${startDate || "—"} to ${endDate || "—"}`;
}

export async function GET(req: Request) {
  try {
    const auth = await requireCapabilityGlobally("report.allocations");
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const rawState = searchParams.get("projectState") || "all";
    const projectState: "all" | ProjectPeriodState =
      rawState === "active" || rawState === "delayed" || rawState === "closed" ? rawState : "all";
    const from = searchParams.get("from");
    const to = searchParams.get("to");
    const search = searchParams.get("search");
    const format = (searchParams.get("format") || "json").toLowerCase();

    const report = await buildAllocationPeriodReport({ projectState, from, to, search });

    if (format === "csv") {
      const headers = [
        "Employee ID",
        "Employee Name",
        "Department",
        "Project Code",
        "Project Name",
        "Client",
        "Project State",
        "Project Status",
        "Project Planned End",
        "Project Actual End",
        "Role",
        "Allocation Start",
        "Allocation End",
        "Allocation Periods",
        "Allocation %",
        "Extended Beyond Planned End",
      ];
      const lines = [
        headers.join(","),
        ...report.rows.map((r) =>
          [
            escapeCsv(r.employeeId),
            escapeCsv(r.fullName),
            escapeCsv(r.department || ""),
            escapeCsv(r.projectCode),
            escapeCsv(r.projectName),
            escapeCsv(r.clientCompanyName || ""),
            escapeCsv(r.projectState.toUpperCase()),
            escapeCsv(r.projectStatus),
            escapeCsv(r.projectPlannedEndDate || ""),
            escapeCsv(r.projectActualEndDate || ""),
            escapeCsv(r.roleInProject || ""),
            escapeCsv(r.startDate || ""),
            escapeCsv(r.endDate || ""),
            escapeCsv(formatPeriodList(r.startDate, r.endDate, r.allocationPeriods)),
            r.allocationPercent,
            escapeCsv(r.isExtendedBeyondPlannedEnd ? "Yes" : "No"),
          ].join(",")
        ),
      ];
      return new NextResponse(lines.join("\r\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="allocation_periods_${report.today}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (format === "xlsx") {
      const wb = new ExcelJS.Workbook();
      wb.creator = "Acceleron Plus";
      wb.created = new Date();

      const ws = wb.addWorksheet("Allocation Periods");
      ws.columns = [
        { header: "Employee ID", key: "emp_id", width: 14 },
        { header: "Employee Name", key: "full_name", width: 26 },
        { header: "Department", key: "department", width: 20 },
        { header: "Project Code", key: "proj_code", width: 14 },
        { header: "Project Name", key: "proj_name", width: 34 },
        { header: "Client", key: "client", width: 22 },
        { header: "Project State", key: "proj_state", width: 14 },
        { header: "Planned End Date", key: "planned_end", width: 16 },
        { header: "Actual End Date", key: "actual_end", width: 16 },
        { header: "Role", key: "role", width: 16 },
        { header: "Allocation Start", key: "alloc_start", width: 15 },
        { header: "Allocation End", key: "alloc_end", width: 15 },
        { header: "Allocation Periods", key: "periods", width: 36 },
        { header: "Allocation %", key: "alloc_pct", width: 14 },
        { header: "Extended Beyond Planned End", key: "extended", width: 24 },
      ];

      const hdr = ws.getRow(1);
      hdr.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hdr.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF212F60" } };
      hdr.height = 24;
      ws.views = [{ state: "frozen", ySplit: 1 }];
      ws.autoFilter = { from: "A1", to: "O1" };

      for (const r of report.rows) {
        const row = ws.addRow({
          emp_id: r.employeeId,
          full_name: r.fullName,
          department: r.department || "",
          proj_code: r.projectCode,
          proj_name: r.projectName,
          client: r.clientCompanyName || "",
          proj_state: r.projectState.charAt(0).toUpperCase() + r.projectState.slice(1),
          planned_end: r.projectPlannedEndDate || "",
          actual_end: r.projectActualEndDate || "",
          role: r.roleInProject || "",
          alloc_start: r.startDate || "",
          alloc_end: r.endDate || "",
          periods: formatPeriodList(r.startDate, r.endDate, r.allocationPeriods),
          alloc_pct: r.allocationPercent,
          extended: r.isExtendedBeyondPlannedEnd ? "Yes" : "No",
        });

        const fill =
          r.projectState === "delayed"
            ? "FFFFF8E1"
            : r.projectState === "closed"
              ? "FFF1F5F9"
              : null;
        if (fill) {
          row.eachCell({ includeEmpty: false }, (cell) => {
            cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: fill } };
          });
        }
      }

      const wsSummary = wb.addWorksheet("Summary");
      wsSummary.columns = [
        { header: "Metric", key: "metric", width: 34 },
        { header: "Value", key: "value", width: 22 },
      ];
      const sh = wsSummary.getRow(1);
      sh.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      sh.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF212F60" } };
      sh.height = 24;
      wsSummary.getColumn("metric").font = { bold: true };
      [
        ["Report Date", report.today],
        ["Project State Filter", projectState.toUpperCase()],
        ["Total Allocations", report.summary.totalAllocations],
        ["Active Projects", report.summary.activeProjects],
        ["Delayed Projects", report.summary.delayedProjects],
        ["Closed Projects", report.summary.closedProjects],
        ["Extended Beyond Planned End", report.summary.extendedCount],
      ].forEach(([metric, value]) => wsSummary.addRow({ metric, value }));

      const buffer = await wb.xlsx.writeBuffer();
      return new NextResponse(Buffer.from(buffer), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="allocation_periods_${report.today}.xlsx"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return NextResponse.json(
      { success: true, report },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate" } }
    );
  } catch (err) {
    return serverError("reports.allocations.periods", err);
  }
}
