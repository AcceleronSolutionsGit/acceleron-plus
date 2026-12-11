import React from "react";
import { notFound } from "next/navigation";
import {
  getProject,
  getProjectWBS,
  getProjectMilestones,
  getProjectRisks,
  getProjectGovernanceReviews,
  getTickets,
} from "@/lib/api";
import { getSession, getProjectAccess } from "@/lib/auth";
import { can, describeAccess, redactProjectFinancials } from "@/lib/permissions";
import { getPreDeliveryStages } from "@/lib/lifecycle";
import { projectDb } from "@/lib/db";
import { ProjectDetailClient } from "./ProjectDetailClient";

export const dynamic = "force-dynamic";

export default async function ProjectDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = await getProject(id);
  if (!project) notFound();

  const session = await getSession();
  const isAdmin = session?.role === "admin" || Boolean(session?.additionalRoles?.includes("admin"));
  const isFinance = session?.role === "finance" || Boolean(session?.additionalRoles?.includes("finance"));
  const access = await getProjectAccess(project.id, session);

  // Non-admins (PM, DM, members) may only view projects they are allocated to; Finance & Accounts has access to all projects
  if (!isAdmin && !isFinance && !access.isProjectManager && !access.isProjectOwner && !access.projectRole) {
    notFound();
  }

  // Allocated PMs, delivery managers, leads, and admins get the admin view on this project;
  const isAdminView = isAdmin || access.isProjectManager || access.isProjectOwner;
  const userRole = isAdminView ? "admin" : isFinance ? "finance" : (session?.role === "client" ? "client" : "member");
  const permissions = {
    canReschedule: can(access, "plan.reschedule"),
    canCreatePlan: can(access, "plan.create"),
    canEditPlan: can(access, "plan.edit"),
    canUpdateProgress: can(access, "plan.updateProgress"),
    canExportFinancials: can(access, "export.financials"),
    // Budget, cost, margin and invoices: the project's named PM and
    // admins only. Decided here and on every API behind those tabs.
    canViewFinancials: can(access, "financials.view"),
    canManageInvoices: can(access, "invoice.manage"),
    // Naming the PM is what unlocks the money, so only an admin or the
    // outgoing PM may change it (the PATCH route enforces the same).
    canChangeProjectManager: access.role === "admin" || access.isProjectManager === true,
    summary: describeAccess(access),
  };

  const [wbsItems, milestones, risks, reviews, tickets, preDelivery, sprints, requirementsRaw, testCasesRaw] = await Promise.all([
    getProjectWBS(project.id),
    getProjectMilestones(project.id),
    getProjectRisks(project.id),
    getProjectGovernanceReviews(project.id),
    getTickets({ projectCode: project.code }),
    getPreDeliveryStages(project),
    projectDb("sprints").where("project_id", project.id).orderBy("created_at", "asc").catch(() => []),
    projectDb("requirements").where("project_id", project.id).orderBy("created_at", "asc").catch(() => []),
    projectDb("test_cases").where("project_id", project.id).orderBy("created_at", "asc").catch(() => []),
  ]);

  const requirements = requirementsRaw; // To cast or process as needed
  const reqFolders = await projectDb("requirement_folders").where("project_id", project.id).orderBy("name", "asc").catch(() => []);
  const testCases = testCasesRaw;
  const testSuites = await projectDb("test_suites").where("project_id", project.id).orderBy("name", "asc").catch(() => []);

  // A project can have several PMs: the one named on the project, and
  // everyone holding the PM role on its team. The header lists them all.
  const teamPmNames = (await projectDb("project_team_members")
    .where("project_id", project.id)
    .andWhere(function () {
      this.where("is_active", true).orWhereNull("is_active");
    })
    .whereRaw("lower(role_in_project) IN ('pm', 'project_manager')")
    .orderBy("user_name")
    .pluck("user_name")
    .catch(() => [])) as (string | null)[];
  const projectManagers = [
    ...new Set(
      [project.projectManager?.fullName, ...teamPmNames].filter((n): n is string => Boolean(n))
    ),
  ];

  // The project is serialised into the page, so the money has to be
  // removed here — hiding it in the component would still ship it.
  const visibleProject = permissions.canViewFinancials ? project : redactProjectFinancials(project);

  return (
    <ProjectDetailClient
      project={visibleProject}
      preDelivery={preDelivery}
      projectManagers={projectManagers}
      wbsItems={wbsItems}
      milestones={milestones}
      risks={risks}
      reviews={reviews}
      tickets={tickets}
      sprints={sprints}
      requirements={requirements}
      reqFolders={reqFolders}
      testCases={testCases}
      testSuites={testSuites}
      userRole={userRole}
      permissions={permissions}
    />
  );
}
