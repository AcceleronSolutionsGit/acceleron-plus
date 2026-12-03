import { NextResponse } from "next/server";
import { getProjects } from "@/lib/api";
import { projectDb, itsmDb } from "@/lib/db";
import { requireSession, requireCapabilityGlobally, projectsManagedBy, projectsAllocatedTo } from "@/lib/auth";
import { notifyAsync, events } from "@/lib/notifications";
import { canSeeProjectFinancials, redactProjectFinancials } from "@/lib/permissions";
import { setProjectManagers, ManagerInputError } from "@/lib/project-managers";
import { computeProjectHealth, computeIncompleteReasons } from "@/lib/project-health";

export async function GET() {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;

    const projects = await getProjects();
    // Budgets only on the projects this person manages (all of them for
    // an admin). The key is removed rather than blanked.
    const viewer = { role: auth.session.role, userId: auth.session.userId };
    const isDmOrPm =
      auth.session.role === "pm" ||
      auth.session.roleCode === "delivery_manager" ||
      Boolean(auth.session.additionalRoleCodes?.some((c: string) => /delivery.?manager/i.test(c)));
    const [managed, allocated] = await Promise.all([
      projectsManagedBy(auth.session.userId, isDmOrPm),
      projectsAllocatedTo(auth.session.userId),
    ]);
    const isAdmin = auth.session.role === "admin" || Boolean(auth.session.additionalRoles?.includes("admin"));
    const targetProjects = isAdmin
      ? projects
      : projects.filter((p) => managed.has(p.id) || allocated.has(p.id));

    // Enrich with health, completeness, AMS ticket/MSR counts
    const targetIds = targetProjects.map((p) => p.id);
    const [teamRows, invoiceRows, docRows, ticketRows] = targetIds.length > 0
      ? await Promise.all([
          projectDb("project_team_members")
            .whereIn("project_id", targetIds)
            .andWhere(function () {
              this.where("is_active", true).orWhereNull("is_active");
            })
            .select("project_id", "user_id", "role_in_project", "allocation_percent")
            .catch(() => []),
          projectDb("project_invoices")
            .whereIn("project_id", targetIds)
            .select("project_id")
            .count("id as cnt")
            .groupBy("project_id")
            .catch(() => []),
          projectDb("project_documents")
            .whereIn("project_id", targetIds)
            .select("project_id")
            .count("id as cnt")
            .groupBy("project_id")
            .catch(() => []),
          itsmDb("tickets")
            .whereIn("project_id", targetIds)
            .select("project_id")
            .count("id as cnt")
            .groupBy("project_id")
            .catch(() => []),
        ])
      : [[], [], [], []];

    const invCountMap = new Map<string, number>();
    for (const r of invoiceRows as Record<string, unknown>[]) {
      invCountMap.set(String(r.project_id), Number(r.cnt ?? 0));
    }
    const docCountMap = new Map<string, number>();
    for (const r of docRows as Record<string, unknown>[]) {
      docCountMap.set(String(r.project_id), Number(r.cnt ?? 0));
    }
    const ticketCountMap = new Map<string, number>();
    for (const r of ticketRows as Record<string, unknown>[]) {
      ticketCountMap.set(String(r.project_id), Number(r.cnt ?? 0));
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

    const visible = targetProjects.map((project) => {
      const base = canSeeProjectFinancials(viewer, project, managed)
        ? project
        : redactProjectFinancials(project);
      const tStats = teamStatsMap.get(project.id) ?? { nonPm: 0, unsetAlloc: 0 };
      const health = computeProjectHealth(project);
      const incompleteReasons = computeIncompleteReasons({
        budgetInr: project.budgetInr != null ? Number(project.budgetInr) : null,
        salesOrderNumber: project.zohoSalesOrderRef,
        targetMarginPercent: project.targetMarginPercent,
        targetCostInr: project.targetCostInr,
        nonPmMemberCount: tStats.nonPm,
        unsetAllocationCount: tStats.unsetAlloc,
        invoiceCount: invCountMap.get(project.id) ?? 0,
      });
      return {
        ...base,
        health,
        incompleteReasons,
        ticketCount: ticketCountMap.get(project.id) ?? 0,
        msrCount: docCountMap.get(project.id) ?? 0,
      };
    });
    return NextResponse.json({ projects: visible }, { status: 200 });
  } catch (error) {
    console.error("Failed to fetch projects:", error);
    return NextResponse.json({ error: "Failed to fetch projects" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireCapabilityGlobally("project.create");
    if (!auth.ok) return auth.response;

    const body = await req.json();

    if (!body?.name || typeof body.name !== "string" || !body.name.trim()) {
      return NextResponse.json({ error: "Project name is required" }, { status: 400 });
    }
    if (!body?.startDate || !body?.plannedEndDate) {
      return NextResponse.json({ error: "Project start date and planned end date are required" }, { status: 400 });
    }
    if (String(body.plannedEndDate) < String(body.startDate)) {
      return NextResponse.json({ error: "Planned end date cannot be before start date" }, { status: 400 });
    }

    // Generate sequential project code
    // The highest PRJ number, not the newest row — imported projects are
    // not created in code order, and "newest + 1" can land on a code that
    // already exists.
    const lastProject = await projectDb("projects")
      .whereRaw("code ~ '^PRJ-[0-9]+$'")
      .orderByRaw("cast(substring(code from 5) as integer) desc")
      .first("code");
    const lastNum = lastProject?.code ? parseInt(lastProject.code.replace("PRJ-", "")) || 0 : 0;
    const projectCode = `PRJ-${String(lastNum + 1).padStart(4, "0")}`;

    // ── 1. Create project in project_db ────────────────────────────
    const [newProject] = await projectDb("projects")
      .insert({
        tenant_id:   body.tenantId ?? "acceleron",
        name:        body.name,
        description: body.description ?? null,
        code:        projectCode,
        status:      "initiated",
        lead_id:     body.leadId ?? null,
        client_company_name: body.clientCompanyName ?? null,
        project_manager_user_id: body.projectManagerUserId ?? null,
        delivery_manager_user_id: body.deliveryManagerUserId ?? null,
        sponsor_user_id: body.sponsorUserId ?? null,
        category:    body.category ?? null,
        project_type: body.projectType ?? body.project_type ?? null,
        classification: body.classification ?? null,
        start_date:  body.startDate ?? null,
        planned_end_date: body.plannedEndDate ?? null,
        budget_inr:  body.budgetInr ?? null,
      })
      .returning("*");

    // ── 2. Auto-create ITSM project context (bidirectional sync) ───
    let itsmContextId: string | null = null;
    try {
      const [ctx] = await itsmDb("project_contexts").insert({
        tenant_id:           newProject.tenant_id,
        project_db_id:       newProject.id,
        project_code:        newProject.code,
        project_name:        newProject.name,
        client_company_name: newProject.client_company_name ?? null,
        pm_user_id:          newProject.project_manager_user_id ?? null,
        status:              "active",
        current_phase:       body.currentPhase ?? body.phase ?? "Discovery",
        is_active:           true,
      }).returning("id");
      itsmContextId = ctx.id;

      // ── 3. Write itsm_context_id back to project ────────────────
      await projectDb("projects")
        .where("id", newProject.id)
        .update({ itsm_context_id: itsmContextId });

      newProject.itsm_context_id = itsmContextId;
    } catch (itsmErr) {
      // Non-fatal: project is created, ITSM sync can be retried
      console.warn("ITSM project context sync failed (non-fatal):", itsmErr);
    }

    // PMs picked in the New Project dialog — the first is the lead. The
    // project exists either way; a bad pick is reported, not fatal.
    let managersError: string | null = null;
    if (Array.isArray(body.managers) && body.managers.length > 0) {
      try {
        await setProjectManagers(newProject.id, body.managers);
        const refreshed = await projectDb("projects").where("id", newProject.id).first("project_manager_user_id");
        newProject.project_manager_user_id = refreshed?.project_manager_user_id ?? null;
      } catch (err) {
        if (!(err instanceof ManagerInputError)) throw err;
        managersError = err.message;
      }
    }

    // Tell the PM and sponsor the project (and its ITSM context) now exists.
    notifyAsync(
      events.projectCreated(newProject.id, newProject.name, newProject.code, auth.session.userId)
    );

    return NextResponse.json({
      project: newProject,
      itsmContextId,
      itsmSynced: itsmContextId !== null,
      managersError,
    }, { status: 201 });
  } catch (error) {
    console.error("Failed to create project:", error);
    return NextResponse.json({ error: "Failed to create project" }, { status: 500 });
  }
}
