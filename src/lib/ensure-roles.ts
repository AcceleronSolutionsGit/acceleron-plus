import { identityDb } from "@/lib/db";

let ensured = false;

/**
 * Ensures built-in system roles added after initial DB setup (such as
 * `finance`) exist and are active in `identity_db.roles`.
 *
 * Uses a lookup-then-insert pattern (rather than `ON CONFLICT (code)`) because
 * `roles` has a composite unique index on `(tenant_id, code)`.
 */
export async function ensureSystemRoles(): Promise<void> {
  if (ensured) return;

  try {
    const existing = await identityDb("roles")
      .where("code", "finance")
      .first<{ id: string; is_active?: boolean } | undefined>();

    if (!existing) {
      const tenantId =
        process.env.DEFAULT_TENANT_ID || "10000000-0000-0000-0000-000000000001";
      await identityDb("roles").insert({
        tenant_id: tenantId,
        code: "finance",
        name: "Finance & Accounts",
        description:
          "Track billing, manage and update invoices across all projects, and export billing/invoicing reports.",
        is_active: true,
      });
    } else if (existing.is_active === false) {
      await identityDb("roles").where("id", existing.id).update({ is_active: true });
    }

    ensured = true;
  } catch (err: unknown) {
    const pgCode = (err as { code?: string })?.code;
    if (pgCode === "23505") {
      // Concurrent request already inserted it
      ensured = true;
      return;
    }
    console.error("[ensureSystemRoles] Failed to ensure finance role:", err);
  }
}
