import { NextResponse } from "next/server";
import { projectDb } from "@/lib/db";
import { requireSession } from "@/lib/auth";

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const auth = await requireSession();
    if (!auth.ok) return auth.response;

    const isAdmin =
      auth.session.role === "admin" ||
      Boolean(auth.session.additionalRoles?.includes("admin"));
    if (!isAdmin) {
      return NextResponse.json({ error: "Admin access required" }, { status: 403 });
    }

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

    await projectDb
      .raw("ALTER TABLE projects ADD COLUMN IF NOT EXISTS is_ams boolean DEFAULT false")
      .catch(() => {});

    await projectDb("projects")
      .whereIn("id", projectIds)
      .update({ is_ams: isAms, updated_at: new Date() });

    return NextResponse.json({ success: true, count: projectIds.length, isAms });
  } catch (err) {
    console.error("[pmt.projects.ams] Failed:", err);
    return NextResponse.json({ error: "Failed to update AMS status" }, { status: 500 });
  }
}
