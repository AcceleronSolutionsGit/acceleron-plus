import { NextResponse } from "next/server";
import { projectDb } from "@/lib/db";
import { requireSession, projectsStrictlyManagedBy } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;

    const body = await req.json().catch(() => ({}));
    const projectIds: string[] = Array.isArray(body.projectIds)
      ? body.projectIds.map(String).filter(Boolean)
      : body.projectId
      ? [String(body.projectId)]
      : [];
    const isAms = body.isAms !== false;

    if (projectIds.length === 0) {
      return NextResponse.json({ error: "No project IDs provided" }, { status: 400 });
    }

    const isAdmin =
      auth.session.role === "admin" ||
      Boolean(auth.session.additionalRoles?.includes("admin"));

    if (!isAdmin) {
      // Allow a Project Manager to toggle AMS status for their own strictly managed project(s)
      const managed = await projectsStrictlyManagedBy(auth.session.userId);
      const unauthorized = projectIds.some((pid) => !managed.has(pid));
      if (unauthorized) {
        return NextResponse.json(
          { error: "Only administrators or the project's manager can transfer projects to AMS." },
          { status: 403 }
        );
      }
    }

    let hasIsAms = await projectDb.schema.hasColumn("projects", "is_ams").catch(() => false);
    if (!hasIsAms) {
      try {
        await projectDb.raw("ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_ams boolean NOT NULL DEFAULT false");
        hasIsAms = true;
      } catch (ddlErr) {
        console.error("[pmt.projects.ams] Failed to add is_ams column:", ddlErr);
      }
      if (!hasIsAms) {
        hasIsAms = await projectDb.schema.hasColumn("projects", "is_ams").catch(() => false);
      }
      if (!hasIsAms) {
        return NextResponse.json(
          {
            error:
              "Database column projects.is_ams is missing and could not be created automatically. Please run deploy migrations (--migrate).",
          },
          { status: 500 }
        );
      }
    }

    const updatedCount = await projectDb("projects")
      .whereIn("id", projectIds)
      .update({ is_ams: isAms, updated_at: new Date() });

    return NextResponse.json({ success: true, count: updatedCount, isAms });
  } catch (err) {
    console.error("[pmt.projects.ams] Failed:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to update AMS status" },
      { status: 500 }
    );
  }
}
