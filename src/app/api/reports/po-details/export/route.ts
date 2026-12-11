import { NextResponse } from "next/server";
import ExcelJS from "exceljs";
import { requireRole } from "@/lib/auth";
import { projectDb } from "@/lib/db";
import { serverError } from "@/lib/route-helpers";
import { toDateInput } from "@/lib/dates";
import { todayIST } from "@/lib/allocations";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NAVY = "FF212F60";

function escapeCsv(val: unknown): string {
  if (val === null || val === undefined) return '""';
  return `"${String(val).replace(/"/g, '""')}"`;
}

function isPoDoc(doc: Record<string, unknown>): boolean {
  const cat = String(doc.category ?? "").toLowerCase();
  const title = String(doc.title ?? "").toLowerCase();
  const file = String(doc.file_name ?? doc.original_filename ?? "").toLowerCase();
  return (
    cat.includes("po") ||
    cat.includes("purchase") ||
    cat.includes("order") ||
    cat.includes("contract") ||
    cat.includes("sow") ||
    /\bpo\b|purchase.?order|sales.?order/i.test(title) ||
    /\bpo\b|purchase.?order|sales.?order/i.test(file)
  );
}

/**
 * GET /api/reports/po-details/export?format=xlsx|csv
 *
 * Exports all PO details uploaded across the system:
 *  - Sheet 1: Project PO Details (projects with PO details / sales order refs / PO docs)
 *  - Sheet 2: Uploaded Sales & PO Sheet (all persisted sales_orders rows)
 *  - Sheet 3: Uploaded PO Documents (all uploaded PO/contract documents in project_documents)
 */
export async function GET(req: Request) {
  try {
    const auth = await requireRole(["admin", "pm", "finance"]);
    if (!auth.ok) return auth.response;

    const { searchParams } = new URL(req.url);
    const format = (searchParams.get("format") || "xlsx").toLowerCase();
    const today = todayIST();

    const [projects, salesOrders, projectDocs] = await Promise.all([
      projectDb("projects")
        .whereNull("scrapped_at")
        .select(
          "id",
          "code",
          "name",
          "client_company_name",
          "status",
          "po_details",
          "zoho_sales_order_ref",
          "budget_inr",
          "start_date",
          "planned_end_date",
          "actual_end_date"
        )
        .orderBy("code", "asc")
        .catch(() => [] as Record<string, unknown>[]),
      projectDb("sales_orders")
        .leftJoin("projects", "sales_orders.project_id", "projects.id")
        .select(
          "sales_orders.*",
          "projects.code as linked_project_code",
          "projects.name as linked_project_name"
        )
        .orderBy("sales_orders.created_at", "desc")
        .catch(() => [] as Record<string, unknown>[]),
      projectDb("project_documents as d")
        .leftJoin("projects as p", "d.project_id", "p.id")
        .select(
          "d.*",
          "p.code as project_code",
          "p.name as project_name",
          "p.client_company_name"
        )
        .orderBy("d.created_at", "desc")
        .catch(() => [] as Record<string, unknown>[]),
    ]);

    const poDocs = projectDocs.filter(isPoDoc);

    const poDocsByProject = new Map<string, Record<string, unknown>[]>();
    for (const d of poDocs) {
      const pid = String(d.project_id ?? "");
      if (!pid) continue;
      const list = poDocsByProject.get(pid) ?? [];
      list.push(d);
      poDocsByProject.set(pid, list);
    }

    const salesOrdersByProject = new Map<string, Record<string, unknown>[]>();
    for (const so of salesOrders) {
      const pid = String(so.project_id ?? "");
      if (!pid) continue;
      const list = salesOrdersByProject.get(pid) ?? [];
      list.push(so);
      salesOrdersByProject.set(pid, list);
    }

    // Projects that have any PO details, sales order ref, linked sales order, or uploaded PO doc
    const projectsWithPo = projects.filter((p) => {
      const pid = String(p.id);
      return (
        Boolean(p.po_details && String(p.po_details).trim()) ||
        Boolean(p.zoho_sales_order_ref && String(p.zoho_sales_order_ref).trim()) ||
        (poDocsByProject.get(pid)?.length ?? 0) > 0 ||
        (salesOrdersByProject.get(pid)?.length ?? 0) > 0
      );
    });

    if (format === "csv") {
      const headers = [
        "Source",
        "Project Code",
        "Project Name",
        "Client / Customer",
        "Status",
        "PO Details / Number",
        "Sales Order Ref",
        "Currency",
        "Order Value",
        "Invoiced Amount",
        "Balance Amount",
        "Order / Start Date",
        "Planned End",
        "Actual End",
        "Uploaded PO Documents",
      ];
      const lines: string[] = [headers.join(",")];

      for (const p of projectsWithPo) {
        const pid = String(p.id);
        const docs = poDocsByProject.get(pid) ?? [];
        const docNames = docs
          .map((d) => String(d.file_name || d.original_filename || d.title || ""))
          .filter(Boolean)
          .join("; ");
        lines.push(
          [
            escapeCsv("Project"),
            escapeCsv(p.code || ""),
            escapeCsv(p.name || ""),
            escapeCsv(p.client_company_name || ""),
            escapeCsv(p.status || ""),
            escapeCsv(p.po_details || ""),
            escapeCsv(p.zoho_sales_order_ref || ""),
            escapeCsv("INR"),
            p.budget_inr != null ? Number(p.budget_inr) : "",
            "",
            "",
            escapeCsv(toDateInput(p.start_date as string)),
            escapeCsv(toDateInput(p.planned_end_date as string)),
            escapeCsv(toDateInput(p.actual_end_date as string)),
            escapeCsv(docNames),
          ].join(",")
        );
      }

      for (const so of salesOrders) {
        lines.push(
          [
            escapeCsv("Uploaded Sales Order"),
            escapeCsv(so.linked_project_code || so.project_code || ""),
            escapeCsv(so.linked_project_name || so.product_name || ""),
            escapeCsv(so.customer_name || ""),
            escapeCsv(so.order_status || ""),
            escapeCsv(so.purchase_order || ""),
            escapeCsv(so.sales_order_number || ""),
            escapeCsv(so.currency || "INR"),
            Number(so.amount ?? 0),
            Number(so.invoiced_amount ?? 0),
            Number(so.balance_amount ?? 0),
            escapeCsv(toDateInput(so.order_date as string)),
            "",
            "",
            "",
          ].join(",")
        );
      }

      return new NextResponse(`\uFEFF${lines.join("\r\n")}`, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="all_po_details_${today}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    // ── Excel (.xlsx) ──────────────────────────────────────────────
    const wb = new ExcelJS.Workbook();
    wb.creator = "Acceleron Plus";
    wb.created = new Date();

    const styleHeader = (ws: ExcelJS.Worksheet, colEnd: string) => {
      const hdr = ws.getRow(1);
      hdr.font = { bold: true, color: { argb: "FFFFFFFF" }, size: 11 };
      hdr.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } };
      hdr.height = 24;
      ws.views = [{ state: "frozen", ySplit: 1 }];
      ws.autoFilter = { from: "A1", to: `${colEnd}1` };
    };

    // Sheet 1: Project PO Details
    const wsProj = wb.addWorksheet("Project PO Details");
    wsProj.columns = [
      { header: "Project Code", key: "code", width: 15 },
      { header: "Project Name", key: "name", width: 34 },
      { header: "Client", key: "client", width: 24 },
      { header: "Status", key: "status", width: 14 },
      { header: "PO Details", key: "po_details", width: 28 },
      { header: "Sales Order Ref", key: "so_ref", width: 20 },
      { header: "Order Value (INR)", key: "budget", width: 18 },
      { header: "Start Date", key: "start_date", width: 14 },
      { header: "Planned End", key: "planned_end", width: 14 },
      { header: "Actual End", key: "actual_end", width: 14 },
      { header: "PO Docs Count", key: "doc_count", width: 14 },
      { header: "Uploaded PO Documents", key: "doc_names", width: 38 },
    ];
    styleHeader(wsProj, "L");

    for (const p of projectsWithPo) {
      const pid = String(p.id);
      const docs = poDocsByProject.get(pid) ?? [];
      const docNames = docs
        .map((d) => String(d.file_name || d.original_filename || d.title || ""))
        .filter(Boolean)
        .join("; ");
      const row = wsProj.addRow({
        code: String(p.code ?? ""),
        name: String(p.name ?? ""),
        client: p.client_company_name ? String(p.client_company_name) : "",
        status: p.status ? String(p.status) : "",
        po_details: p.po_details ? String(p.po_details) : "",
        so_ref: p.zoho_sales_order_ref ? String(p.zoho_sales_order_ref) : "",
        budget: p.budget_inr != null ? Number(p.budget_inr) : null,
        start_date: toDateInput(p.start_date as string),
        planned_end: toDateInput(p.planned_end_date as string),
        actual_end: toDateInput(p.actual_end_date as string),
        doc_count: docs.length,
        doc_names: docNames,
      });
      if (p.budget_inr != null) row.getCell("budget").numFmt = "#,##0";
    }

    // Sheet 2: Uploaded Sales & PO Sheet
    const wsSo = wb.addWorksheet("Uploaded Sales & PO Sheet");
    wsSo.columns = [
      { header: "Purchase Order", key: "po", width: 24 },
      { header: "Sales Order", key: "so", width: 20 },
      { header: "Customer Name", key: "customer", width: 28 },
      { header: "Classification", key: "classification", width: 14 },
      { header: "Category", key: "category", width: 16 },
      { header: "Product / Description", key: "product", width: 32 },
      { header: "Order Date", key: "order_date", width: 14 },
      { header: "Order Status", key: "order_status", width: 14 },
      { header: "Currency", key: "currency", width: 10 },
      { header: "Order Amount", key: "amount", width: 16 },
      { header: "Invoiced Amount", key: "invoiced", width: 16 },
      { header: "Balance Amount", key: "balance", width: 16 },
      { header: "Invoiced Status", key: "invoiced_status", width: 16 },
      { header: "Linked Project Code", key: "proj_code", width: 18 },
      { header: "Linked Project Name", key: "proj_name", width: 32 },
    ];
    styleHeader(wsSo, "O");

    for (const so of salesOrders) {
      const row = wsSo.addRow({
        po: so.purchase_order ? String(so.purchase_order) : "",
        so: so.sales_order_number ? String(so.sales_order_number) : "",
        customer: so.customer_name ? String(so.customer_name) : "",
        classification: String(so.classification || "non_group").toLowerCase() === "group" ? "Group" : "Non-Group",
        category: so.category ? String(so.category) : "",
        product: so.product_name ? String(so.product_name) : so.material_info ? String(so.material_info) : "",
        order_date: toDateInput(so.order_date as string),
        order_status: so.order_status ? String(so.order_status) : "",
        currency: so.currency ? String(so.currency) : "INR",
        amount: Number(so.amount ?? 0),
        invoiced: Number(so.invoiced_amount ?? 0),
        balance: Number(so.balance_amount ?? 0),
        invoiced_status: so.invoiced_status ? String(so.invoiced_status) : "",
        proj_code: so.linked_project_code ? String(so.linked_project_code) : so.project_code ? String(so.project_code) : "",
        proj_name: so.linked_project_name ? String(so.linked_project_name) : "",
      });
      row.getCell("amount").numFmt = "#,##0.00";
      row.getCell("invoiced").numFmt = "#,##0.00";
      row.getCell("balance").numFmt = "#,##0.00";
    }

    // Sheet 3: Uploaded PO Documents
    const wsDocs = wb.addWorksheet("Uploaded PO Documents");
    wsDocs.columns = [
      { header: "Project Code", key: "proj_code", width: 15 },
      { header: "Project Name", key: "proj_name", width: 32 },
      { header: "Client", key: "client", width: 24 },
      { header: "Document Title", key: "title", width: 30 },
      { header: "File Name", key: "file_name", width: 34 },
      { header: "Category", key: "category", width: 16 },
      { header: "Uploaded By", key: "uploaded_by", width: 22 },
      { header: "Uploaded Date", key: "uploaded_at", width: 16 },
    ];
    styleHeader(wsDocs, "H");

    for (const d of poDocs) {
      wsDocs.addRow({
        proj_code: d.project_code ? String(d.project_code) : "",
        proj_name: d.project_name ? String(d.project_name) : "",
        client: d.client_company_name ? String(d.client_company_name) : "",
        title: d.title ? String(d.title) : "",
        file_name: String(d.file_name || d.original_filename || ""),
        category: d.category ? String(d.category) : "",
        uploaded_by: d.uploaded_by_name ? String(d.uploaded_by_name) : "",
        uploaded_at: d.created_at ? toDateInput(String(d.created_at)) : "",
      });
    }

    const buffer = await wb.xlsx.writeBuffer();
    return new NextResponse(Buffer.from(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="all_po_details_${today}.xlsx"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return serverError("reports.po-details.export", err);
  }
}
