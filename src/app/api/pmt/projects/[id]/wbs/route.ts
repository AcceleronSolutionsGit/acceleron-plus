import { NextResponse } from "next/server";
import { getProjectWBS } from "@/lib/api";
import { projectDb } from "@/lib/db";
import { requireProjectCapability } from "@/lib/auth";
import { notifyAsync, events } from "@/lib/notifications";
import { WBS_FIELDS } from "@/lib/pmt-fields";
import {
  coerceFields,
  validationError,
  readJson,
  serverError,
} from "@/lib/route-helpers";

export const runtime = "nodejs";

export async function GET(_req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const guard = await requireProjectCapability(id, "plan.view");
    if (!guard.ok) return guard.response;

    const wbs = await getProjectWBS(guard.project.id);
    return NextResponse.json({ success: true, wbs }, { status: 200 });
  } catch (err) {
    return serverError("wbs.GET", err);
  }
}

export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await context.params;
    const guard = await requireProjectCapability(id, "plan.create");
    if (!guard.ok) return guard.response;
    const { project, session } = guard;

    const parsed = await readJson(req);
    if (!parsed.ok) return parsed.response;

    const { values, errors } = coerceFields(parsed.body, WBS_FIELDS, "create");
    if (errors.length > 0) return validationError(errors);

    // A parent must belong to this project — otherwise the tree could be
    // grafted onto someone else's plan.
    if (values.parent_wbs_id) {
      const parent = await projectDb("wbs_items")
        .where({ id: values.parent_wbs_id as string, project_id: project.id })
        .first();
      if (!parent) {
        return validationError(["The parent work package does not belong to this project."]);
      }
    }

    // PATCH validated this; POST was relying on the database check
    // constraint, which surfaced as an opaque 500.
    if (
      values.start_date &&
      values.end_date &&
      new Date(values.end_date as Date) < new Date(values.start_date as Date)
    ) {
      return validationError(["The end date cannot fall before the start date."]);
    }

    // Default sequence: place sub-parts immediately after their parent's
    // existing subtree (shifting subsequent items down by 1); top-level
    // items append to the end.
    if (values.sequence === undefined) {
      if (values.parent_wbs_id) {
        const allItems = await projectDb("wbs_items")
          .where("project_id", project.id)
          .select("id", "parent_wbs_id", "sequence")
          .orderBy("sequence", "asc");

        const subtreeIds = new Set<string>([values.parent_wbs_id as string]);
        let added = true;
        while (added) {
          added = false;
          for (const row of allItems) {
            if (row.parent_wbs_id && subtreeIds.has(row.parent_wbs_id) && !subtreeIds.has(row.id)) {
              subtreeIds.add(row.id);
              added = true;
            }
          }
        }

        let maxSubtreeSeq = 0;
        for (const row of allItems) {
          if (subtreeIds.has(row.id) && Number(row.sequence ?? 0) > maxSubtreeSeq) {
            maxSubtreeSeq = Number(row.sequence ?? 0);
          }
        }

        const insertSeq = maxSubtreeSeq + 1;
        values.sequence = insertSeq;
        await projectDb("wbs_items")
          .where("project_id", project.id)
          .andWhere("sequence", ">=", insertSeq)
          .increment("sequence", 1);
      } else {
        const last = await projectDb("wbs_items")
          .where("project_id", project.id)
          .max("sequence as max")
          .first<{ max: number | null }>();
        values.sequence = (last?.max ?? 0) + 1;
      }
    }

    if (values.progress_percent !== undefined) {
      if (values.progress_percent === null || !Number.isFinite(Number(values.progress_percent))) {
        values.progress_percent = 0;
      } else {
        values.progress_percent = Math.max(0, Math.min(100, Math.round(Number(values.progress_percent))));
      }
    } else {
      values.progress_percent = 0;
    }

    if (values.parent_wbs_id === "" || values.parent_wbs_id === "none") {
      values.parent_wbs_id = null;
    }
    if (values.sprint_id === "" || values.sprint_id === "none") {
      values.sprint_id = null;
    }

    const existingCodeRows = (await projectDb("wbs_items")
      .where("project_id", project.id)
      .select("code")) as Array<{ code: string | null }>;
    const existingCodesLower = new Set(
      existingCodeRows.map((r) => String(r.code ?? "").trim().toLowerCase()).filter(Boolean)
    );

    const pickNextCode = (): string => {
      let maxNum = 0;
      for (const r of existingCodeRows) {
        const m = /^wbs-(\d+)$/i.exec(String(r.code ?? "").trim());
        if (m) {
          const n = parseInt(m[1], 10);
          if (n > maxNum) maxNum = n;
        }
      }
      let nextNum = maxNum + 1;
      let candidate = `WBS-${String(nextNum).padStart(3, "0")}`;
      while (existingCodesLower.has(candidate.toLowerCase())) {
        nextNum += 1;
        candidate = `WBS-${String(nextNum).padStart(3, "0")}`;
      }
      existingCodesLower.add(candidate.toLowerCase());
      return candidate;
    };

    const userSuppliedCode = Boolean(values.code && String(values.code).trim());
    if (userSuppliedCode) {
      const trimmed = String(values.code).trim();
      if (existingCodesLower.has(trimmed.toLowerCase())) {
        return validationError([`WBS code "${trimmed}" already exists in this project.`]);
      }
      values.code = trimmed;
    } else {
      values.code = pickNextCode();
    }

    let newItem: Record<string, any>;
    try {
      [newItem] = await projectDb("wbs_items")
        .insert({
          ...values,
          project_id: project.id,
          created_at: new Date(),
          updated_at: new Date(),
        })
        .returning("*");
    } catch (insertErr: any) {
      if (insertErr?.code === "23505" && insertErr?.constraint === "uq_wbs_project_code") {
        if (userSuppliedCode) {
          return validationError([`WBS code "${values.code}" already exists in this project.`]);
        }
        // Concurrent auto-code collision: re-pick a fresh unused code and retry once
        const freshRows = (await projectDb("wbs_items")
          .where("project_id", project.id)
          .select("code")) as Array<{ code: string | null }>;
        existingCodeRows.length = 0;
        existingCodeRows.push(...freshRows);
        existingCodesLower.clear();
        for (const r of freshRows) {
          if (r.code) existingCodesLower.add(String(r.code).trim().toLowerCase());
        }
        values.code = pickNextCode();
        [newItem] = await projectDb("wbs_items")
          .insert({
            ...values,
            project_id: project.id,
            created_at: new Date(),
            updated_at: new Date(),
          })
          .returning("*");
      } else {
        throw insertErr;
      }
    }

    if (newItem.status && newItem.status !== "not_started") {
      notifyAsync(
        events.wbsStatusChanged(
          project.id,
          newItem.id,
          newItem.name,
          newItem.status,
          session.userId
        )
      );
    }

    return NextResponse.json({ success: true, wbsItem: newItem }, { status: 201 });
  } catch (err) {
    return serverError("wbs.POST", err);
  }
}
