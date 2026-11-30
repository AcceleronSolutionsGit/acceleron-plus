// ═══════════════════════════════════════════════════════════════
// Server-side authentication helpers.
//
// The session cookie is signed (see session.ts), so its contents can
// be trusted without a database round-trip. We still check the user
// row on every request so that deactivating a user, or forcing a
// global sign-out, takes effect immediately rather than after 8 hours.
// ═══════════════════════════════════════════════════════════════

import { createHash } from "crypto";
import { cookies } from "next/headers";
import { cache } from "react";
import { NextResponse } from "next/server";
import { identityDb, projectDb } from "./db";
import {
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  SESSION_MAX_AGE_SECONDS,
  createSessionCookie,
  deriveAppRole,
  verifySessionCookie,
  type SessionPayload,
  type SessionSeed,
} from "./session";
import type { AppRole, User } from "./types";
import { resolveProjectOr404, type ResolvedProject } from "./route-helpers";
import {
  can,
  describeAccess,
  normaliseProjectRole,
  type AccessContext,
  type Capability,
} from "./permissions";

export {
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  SESSION_MAX_AGE_SECONDS,
  createSessionCookie,
  deriveAppRole,
  verifySessionCookie,
};
export type { SessionPayload, SessionSeed };

export interface AuthUserRow {
  id: string;
  tenant_id: string;
  email: string;
  full_name: string;
  role_id: string | null;
  role_code: string | null;
  role_name: string | null;
  darwinbox_ref: string | null;
  is_active: boolean;
  must_change_password: boolean | null;
  sessions_valid_from: Date | string | null;
  password_hash: string | null;
  last_login_at: Date | string | null;
  failed_login_count: number | null;
  locked_until: Date | string | null;
  created_at: Date | string | null;
  updated_at: Date | string | null;
  user_roles?: Array<{ id: string; code: string; name: string }>;
}

function deterministicUuid(seed: string): string {
  const hash = createHash("sha256").update(seed).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

const ACCELERON_DOMAINS = ["acceleronsolutions.io", "acceleronsolutions.com", "acceleronsolution.io"];

/**
 * Load a user (plus their role code) from identity_db.
 * `roles` is left-joined so a user with no role still resolves.
 * Falls back to:
 *  1) `employee_master` by `company_email_id` -> `users.darwinbox_ref` (or auto-provision if missing)
 *  2) company domain alias/typo match (`.io` / `.com` / `acceleronsolution.io`) for active users
 */
export async function findAuthUserByEmail(email: string): Promise<AuthUserRow | undefined> {
  const clean = email.trim().toLowerCase();
  if (!clean) return undefined;

  const queryUser = () =>
    identityDb("users as u")
      .leftJoin("roles as r", "r.id", "u.role_id")
      .select(
        "u.*",
        identityDb.ref("r.code").as("role_code"),
        identityDb.ref("r.name").as("role_name")
      );

  const direct = await queryUser()
    .whereRaw("lower(trim(u.email)) = ?", [clean])
    .orderBy("u.is_active", "desc")
    .first<AuthUserRow | undefined>();

  if (direct) return direct;

  // Fallback 1: match active employee_master.company_email_id -> users.darwinbox_ref (or auto-provision)
  try {
    const emp = (await identityDb("employee_master")
      .where("is_active", true)
      .whereRaw("lower(trim(company_email_id)) = ?", [clean])
      .select("employee_id", "company_email_id", "full_name", "mobile_number", "avatar_url")
      .first()) as
      | {
          employee_id?: string | null;
          company_email_id?: string | null;
          full_name?: string | null;
          mobile_number?: string | null;
          avatar_url?: string | null;
        }
      | undefined;

    if (emp?.employee_id) {
      const empId = String(emp.employee_id).trim();
      const byRef = await queryUser()
        .where("u.darwinbox_ref", empId)
        .orderBy("u.is_active", "desc")
        .first<AuthUserRow | undefined>();

      if (byRef) {
        const syncedEmail = emp.company_email_id ? String(emp.company_email_id).trim() : byRef.email;
        if (syncedEmail && syncedEmail.toLowerCase() !== String(byRef.email).trim().toLowerCase()) {
          await identityDb("users")
            .where("id", byRef.id)
            .update({ email: syncedEmail, updated_at: new Date() })
            .catch(() => {});
          byRef.email = syncedEmail;
        }
        return byRef;
      }

      // Active Darwinbox employee with no users row yet — auto-provision as member
      let defaultRole = await identityDb("roles").where("code", "member").first<{ id: string } | undefined>();
      if (!defaultRole) {
        defaultRole = await identityDb("roles").first<{ id: string } | undefined>();
      }
      const userId = deterministicUuid(`user_${empId}`);
      const tenantId = process.env.DEFAULT_TENANT_ID || "10000000-0000-0000-0000-000000000001";
      const targetEmail = emp.company_email_id ? String(emp.company_email_id).trim() : clean;
      await identityDb("users")
        .insert({
          id: userId,
          tenant_id: tenantId,
          email: targetEmail,
          full_name: emp.full_name ? String(emp.full_name).trim() : targetEmail,
          darwinbox_ref: empId,
          role_id: defaultRole?.id ?? null,
          is_active: true,
          mobile_phone: emp.mobile_number || null,
          avatar_url: emp.avatar_url || null,
          created_at: new Date(),
          updated_at: new Date(),
        })
        .onConflict("id")
        .ignore()
        .catch(() => {});

      if (defaultRole?.id) {
        await identityDb("user_roles")
          .insert({ user_id: userId, role_id: defaultRole.id })
          .onConflict(["user_id", "role_id"])
          .ignore()
          .catch(() => {});
      }

      const created = await queryUser()
        .where("u.id", userId)
        .first<AuthUserRow | undefined>();
      if (created) return created;
    }
  } catch {
    // employee_master lookup is best-effort
  }

  // Fallback 2: company domain alias/typo match (e.g., .io vs .com vs acceleronsolution.io)
  const atIdx = clean.indexOf("@");
  if (atIdx > 0) {
    const localPart = clean.slice(0, atIdx);
    const domain = clean.slice(atIdx + 1);
    if (ACCELERON_DOMAINS.includes(domain)) {
      const candidates = ACCELERON_DOMAINS.filter((d) => d !== domain).map((d) => `${localPart}@${d}`);
      const aliasRow = await queryUser()
        .where("u.is_active", true)
        .whereRaw("lower(trim(u.email)) = ANY(?)", [candidates])
        .first<AuthUserRow | undefined>()
        .catch(() => undefined);

      if (aliasRow) {
        // Deliver OTP to the typed valid @acceleronsolutions.io address when DB had a typo domain
        if (domain === "acceleronsolutions.io") {
          return { ...aliasRow, email: clean };
        }
        return aliasRow;
      }
    }
  }

  return undefined;
}

export async function findAuthUserById(id: string): Promise<AuthUserRow | undefined> {
  return identityDb("users as u")
    .leftJoin("roles as r", "r.id", "u.role_id")
    .select(
      "u.*",
      identityDb.ref("r.code").as("role_code"),
      identityDb.ref("r.name").as("role_name")
    )
    .where("u.id", id)
    .first<AuthUserRow | undefined>();
}

/**
 * Per-request cached user lookup. React's `cache` dedupes this, so a
 * page that calls getSession() and getCurrentUser() hits the DB once.
 */
const loadUser = cache(async (userId: string): Promise<AuthUserRow | undefined> => {
  try {
    const user = await findAuthUserById(userId);
    if (!user) return undefined;
    
    const additionalRoles = await identityDb("user_roles")
      .join("roles", "roles.id", "user_roles.role_id")
      .where("user_roles.user_id", userId)
      .select("roles.id", "roles.code", "roles.name");
      
    user.user_roles = additionalRoles;
    return user;
  } catch (err) {
    console.error("[auth] Failed to load user", userId, err);
    return undefined;
  }
});

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString();
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function rowToUser(row: AuthUserRow): User {
  return {
    id: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    fullName: row.full_name,
    roleId: row.role_id ?? undefined,
    role: row.role_id
      ? {
          id: row.role_id,
          tenantId: row.tenant_id,
          code: row.role_code ?? "member",
          name: row.role_name ?? "Member",
          isActive: true,
          createdAt: toIso(row.created_at),
          updatedAt: toIso(row.updated_at),
        }
      : undefined,
    roleIds: row.user_roles?.map((r) => r.id) ?? (row.role_id ? [row.role_id] : []),
    roles: row.user_roles?.map((r) => ({
      id: r.id,
      tenantId: row.tenant_id,
      code: r.code,
      name: r.name,
      isActive: true,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    })) ?? (row.role_id ? [{
      id: row.role_id,
      tenantId: row.tenant_id,
      code: row.role_code ?? "member",
      name: row.role_name ?? "Member",
      isActive: true,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
    }] : []),
    darwinboxRef: row.darwinbox_ref ?? undefined,
    isActive: row.is_active ?? true,
    mfaEnabled: false,
    lastLoginAt: row.last_login_at ? toIso(row.last_login_at) : undefined,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

/**
 * Verify the cookie, then confirm the user is still allowed in.
 * Returns null for: no cookie, bad signature, expired session,
 * deleted user, deactivated user, or a session issued before the
 * user's `sessions_valid_from` watermark (global sign-out).
 */
export const getSession = cache(async (): Promise<SessionPayload | null> => {
  const cookieStore = await cookies();
  const payload = await verifySessionCookie(cookieStore.get(SESSION_COOKIE)?.value);
  if (!payload) return null;

  const row = await loadUser(payload.userId);
  if (!row || !row.is_active) return null;

  if (row.sessions_valid_from) {
    const watermark = new Date(row.sessions_valid_from).getTime();
    if (Number.isFinite(watermark) && payload.iat * 1000 < watermark) return null;
  }

  // Trust the database over the cookie for role, so a role change
  // applies on the next request instead of the next login.
  const roleCode = row.role_code ?? payload.roleCode;
  const additionalRoleCodes = row.user_roles?.map(r => r.code) || [];
  const additionalRoles = additionalRoleCodes.map(c => deriveAppRole(c));
  
  return { 
    ...payload, 
    roleCode, 
    role: deriveAppRole(roleCode),
    additionalRoleCodes,
    additionalRoles
  };
});

/** The currently authenticated user, or null. */
export async function getCurrentUser(): Promise<User | null> {
  const session = await getSession();
  if (!session) return null;
  const row = await loadUser(session.userId);
  return row ? rowToUser(row) : null;
}

/** True when the user must set a new password before doing anything else. */
export async function mustChangePassword(): Promise<boolean> {
  const session = await getSession();
  if (!session) return false;
  const row = await loadUser(session.userId);
  return Boolean(row?.must_change_password);
}

// ─── Route guards ──────────────────────────────────────────────────

export type GuardResult =
  | { ok: true; session: SessionPayload }
  | { ok: false; response: NextResponse };

/**
 * Use at the top of a route handler:
 *
 *   const auth = await requireSession();
 *   if (!auth.ok) return auth.response;
 *   // auth.session is typed and trustworthy from here
 */
export async function requireSession(): Promise<GuardResult> {
  const session = await getSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not authenticated" }, { status: 401 }),
    };
  }
  return { ok: true, session };
}

/** As requireSession, but also checks the caller holds one of `roles`. */
export async function requireRole(roles: AppRole[]): Promise<GuardResult> {
  const auth = await requireSession();
  if (!auth.ok) return auth;

  if (!roles.includes(auth.session.role)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "You do not have permission to perform this action." },
        { status: 403 }
      ),
    };
  }
  return auth;
}

/** Build the session seed for a verified user row. */
export function sessionSeedFor(row: AuthUserRow): SessionSeed {
  const roleCode = row.role_code ?? "member";
  return {
    userId: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    fullName: row.full_name,
    roleCode,
    role: deriveAppRole(roleCode),
    additionalRoleCodes: row.user_roles?.map(r => r.code) || [],
    additionalRoles: (row.user_roles?.map(r => r.code) || []).map(deriveAppRole),
  };
}

// ─── Project-scoped access ─────────────────────────────────────────

/**
 * Work out what the signed-in person may do on one project.
 *
 * Combines their global role with their row in project_team_members,
 * and treats the named project manager or sponsor as an owner even when
 * nobody remembered to add them to the team table.
 */
export interface ResolvedUserKeys {
  userId: string;
  email: string | null;
  fullName: string | null;
  darwinboxRef: string | null;
  employeeId: string | null;
  roleCode: string | null;
  userKeys: string[];
}

/**
 * Resolves all identity tokens/keys associated with a given user ID across
 * identity_db.users and identity_db.employee_master.
 *
 * Used to ensure team allocations, managed projects, and task assignments match
 * whether recorded under a user UUID, Darwinbox employee ID, or employee email.
 */
export async function resolveUserIdentityKeys(
  userId: string | null | undefined
): Promise<ResolvedUserKeys> {
  const empty: ResolvedUserKeys = {
    userId: userId ?? "",
    email: null,
    fullName: null,
    darwinboxRef: null,
    employeeId: null,
    roleCode: null,
    userKeys: userId ? [userId, `user:${userId}`] : [],
  };
  if (!userId) return empty;

  try {
    let userRow: AuthUserRow | undefined;
    try {
      userRow = await loadUser(userId);
    } catch {
      userRow = await findAuthUserById(userId).catch(() => undefined);
    }

    if (!userRow) {
      userRow = await identityDb("users")
        .where("id", userId)
        .select("id", "email", "full_name", "darwinbox_ref")
        .first()
        .catch(() => undefined);
    }

    if (!userRow) return empty;

    const email = userRow.email ? String(userRow.email).trim() : null;
    const fullName = userRow.full_name ? String(userRow.full_name).trim() : null;
    const darwinboxRef = userRow.darwinbox_ref ? String(userRow.darwinbox_ref).trim() : null;
    let employeeId: string | null = darwinboxRef;

    // If darwinbox_ref is missing, check employee_master by email or full name
    if (!employeeId && (email || fullName)) {
      try {
        let empMaster = email
          ? await identityDb("employee_master")
              .whereRaw("lower(trim(company_email_id)) = ?", [email.toLowerCase()])
              .select("employee_id")
              .first<{ employee_id: string } | undefined>()
          : undefined;

        if (!empMaster && fullName) {
          empMaster = await identityDb("employee_master")
            .whereRaw("lower(trim(full_name)) = ?", [fullName.toLowerCase()])
            .select("employee_id")
            .first<{ employee_id: string } | undefined>();
        }

        if (empMaster?.employee_id) {
          employeeId = String(empMaster.employee_id).trim();
        }
      } catch {
        // employee_master query optional
      }
    }

    const keySet = new Set<string>();
    keySet.add(userId);
    keySet.add(`user:${userId}`);
    if (employeeId) {
      keySet.add(employeeId);
      keySet.add(`emp:${employeeId}`);
    }
    if (darwinboxRef && darwinboxRef !== employeeId) {
      keySet.add(darwinboxRef);
      keySet.add(`emp:${darwinboxRef}`);
    }
    if (email) {
      keySet.add(email);
      keySet.add(email.toLowerCase());
    }

    return {
      userId,
      email,
      fullName,
      darwinboxRef,
      employeeId,
      roleCode: userRow.role_code ? String(userRow.role_code).trim() : null,
      userKeys: Array.from(keySet).filter(Boolean),
    };
  } catch (err) {
    console.error("[auth] resolveUserIdentityKeys error:", err);
    return empty;
  }
}

export async function getProjectAccess(
  projectId: string,
  session?: SessionPayload | null
): Promise<AccessContext & { userId: string | null }> {
  const current = session ?? (await getSession());

  if (!current) {
    return {
      role: "client",
      projectRole: "viewer",
      isProjectOwner: false,
      isProjectManager: false,
      projectScoped: true,
      userId: null,
    };
  }

  const context: AccessContext & { userId: string | null } = {
    role: current.role,
    additionalRoles: current.additionalRoles || [],
    projectRole: null,
    isProjectOwner: false,
    isProjectManager: false,
    // Resolved for this one project, so the financial rule applies.
    projectScoped: true,
    userId: current.userId,
  };

  const allRoles = [current.role, ...(current.additionalRoles || [])];
  if (allRoles.includes("admin")) {
    context.isProjectManager = true;
    context.isProjectOwner = true;
    return context;
  }

  try {
    const resolvedUser = await resolveUserIdentityKeys(current.userId);
    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const [project, membership] = await Promise.all([
      projectDb("projects")
        .where("id", projectId)
        .select("project_manager_user_id", "delivery_manager_user_id", "sponsor_user_id")
        .first<{ project_manager_user_id: string | null; delivery_manager_user_id: string | null; sponsor_user_id: string | null } | undefined>(),
      projectDb("project_team_members")
        .where("project_id", projectId)
        .andWhere((qb) => {
          qb.whereIn("user_id", userKeys);
          qb.orWhereIn("employee_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .andWhere(function () {
          this.where("is_active", true).orWhereNull("is_active");
        })
        .select("role_in_project")
        .first<{ role_in_project: string | null } | undefined>(),
    ]);

    if (membership) context.projectRole = normaliseProjectRole(membership.role_in_project);

    // Named PM, named Delivery Manager, project Lead/Manager on the team, or allocated DM/PM
    const isNamedPm = Boolean(project?.project_manager_user_id && userKeys.includes(project.project_manager_user_id));
    const isNamedDm = Boolean(project?.delivery_manager_user_id && userKeys.includes(project.delivery_manager_user_id));
    const isLeadOrManager = context.projectRole === "manager" || context.projectRole === "lead";
    const isDmOrPmRole =
      allRoles.includes("pm") ||
      (current.roleCode && /delivery.?manager/i.test(current.roleCode)) ||
      (current.additionalRoleCodes && current.additionalRoleCodes.some((c) => /delivery.?manager/i.test(c)));

    const isAllocated = isNamedPm || isNamedDm || isLeadOrManager || (isDmOrPmRole && Boolean(membership));

    if (isAllocated) {
      context.isProjectManager = true;
      context.isProjectOwner = true;
      context.projectRole = "manager";
    } else {
      context.isProjectManager = false;
      context.isProjectOwner = false;
    }

    if (
      project?.sponsor_user_id &&
      userKeys.includes(project.sponsor_user_id)
    ) {
      context.isProjectOwner = true;
    }
  } catch (err) {
    // A missing table must not silently grant access — fall back to the
    // most restrictive reading of their global role.
    console.error("[auth] Could not resolve project access:", err);
    context.projectRole = "viewer";
    context.isProjectManager = false;
  }

  return context;
}

/**
 * Ids of the projects this person is a PM or Delivery Manager on — named on
 * the project row or allocated on its team. For screens that list many projects
 * at once (the portfolio dashboard, the project list, the pipeline) and have to
 * decide the money and management questions per row.
 */
export async function projectsManagedBy(
  userId: string | null | undefined,
  isDmOrPm?: boolean
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!userId) return ids;
  try {
    const resolvedUser = await resolveUserIdentityKeys(userId);
    let checkDmOrPm = isDmOrPm;
    if (checkDmOrPm === undefined) {
      const code = resolvedUser.roleCode?.toLowerCase() || "";
      checkDmOrPm = code === "pm" || code === "project_manager" || code === "delivery_manager";
    }

    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const pmUserIds = userKeys.filter((k) => UUID_REGEX.test(k));

    const [namedPm, namedDm, team] = await Promise.all([
      pmUserIds.length > 0
        ? projectDb("projects")
            .whereIn("project_manager_user_id", pmUserIds)
            .pluck("id")
            .catch(() => [])
        : Promise.resolve([]),
      projectDb("projects")
        .whereIn("delivery_manager_user_id", pmUserIds.length > 0 ? pmUserIds : userKeys)
        .pluck("id")
        .catch(() => []),
      projectDb("project_team_members")
        .where((qb) => {
          qb.whereIn("user_id", userKeys);
          qb.orWhereIn("employee_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .andWhere(function () {
          this.where("is_active", true).orWhereNull("is_active");
        })
        .select("project_id", "role_in_project")
        .catch(() => []),
    ]);
    for (const id of namedPm as string[]) ids.add(String(id));
    for (const id of namedDm as string[]) ids.add(String(id));
    for (const row of team as { project_id: string; role_in_project: string | null }[]) {
      const pRole = normaliseProjectRole(row.role_in_project);
      if (pRole === "manager" || pRole === "lead" || checkDmOrPm) {
        ids.add(String(row.project_id));
      }
    }
  } catch (err) {
    console.error("[auth] Could not list managed projects:", err);
  }
  return ids;
}

/**
 * Strictly the projects where this person is actually a Project Manager or
 * Delivery Manager (named on `projects` or holding a manager role on
 * `project_team_members`). Unlike `projectsManagedBy`, this NEVER includes
 * projects where the person is merely an allocated contributor/lead.
 */
export async function projectsStrictlyManagedBy(
  userId: string | null | undefined
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!userId) return ids;
  try {
    const resolvedUser = await resolveUserIdentityKeys(userId);
    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const pmUserIds = userKeys.filter((k) => UUID_REGEX.test(k));

    const [namedPm, namedDm, team] = await Promise.all([
      pmUserIds.length > 0
        ? projectDb("projects")
            .whereIn("project_manager_user_id", pmUserIds)
            .pluck("id")
            .catch(() => [])
        : Promise.resolve([]),
      projectDb("projects")
        .whereIn("delivery_manager_user_id", pmUserIds.length > 0 ? pmUserIds : userKeys)
        .pluck("id")
        .catch(() => []),
      projectDb("project_team_members")
        .where((qb) => {
          qb.whereIn("user_id", userKeys);
          qb.orWhereIn("employee_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .andWhere(function () {
          this.where("is_active", true).orWhereNull("is_active");
        })
        .select("project_id", "role_in_project")
        .catch(() => []),
    ]);

    for (const id of namedPm as string[]) ids.add(String(id));
    for (const id of namedDm as string[]) ids.add(String(id));
    for (const row of team as { project_id: string; role_in_project: string | null }[]) {
      if (normaliseProjectRole(row.role_in_project) === "manager") {
        ids.add(String(row.project_id));
      }
    }
  } catch (err) {
    console.error("[auth] Could not list strictly managed projects:", err);
  }
  return ids;
}

/**
 * All projects where this user is staffed as a team member (active),
 * regardless of whether they are a PM, lead, developer, consultant, or external user.
 */
export async function projectsAllocatedTo(
  userId: string | null | undefined
): Promise<Set<string>> {
  const ids = new Set<string>();
  if (!userId) return ids;
  try {
    const resolvedUser = await resolveUserIdentityKeys(userId);
    const userKeys = resolvedUser.userKeys;
    const fullName = resolvedUser.fullName?.trim().toLowerCase();

    const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const uuidKeys = userKeys.filter((k) => UUID_REGEX.test(k));

    const [ptmRows, namedPm, namedDm, namedSponsor, wbsRows, reqRows] = await Promise.all([
      projectDb("project_team_members")
        .where((qb) => {
          qb.whereIn("user_id", userKeys);
          qb.orWhereIn("employee_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .andWhere(function () {
          this.where("is_active", true).orWhereNull("is_active");
        })
        .select("project_id")
        .catch(() => []),
      uuidKeys.length > 0
        ? projectDb("projects").whereIn("project_manager_user_id", uuidKeys).pluck("id").catch(() => [])
        : Promise.resolve([]),
      projectDb("projects")
        .whereIn("delivery_manager_user_id", uuidKeys.length > 0 ? uuidKeys : userKeys)
        .pluck("id")
        .catch(() => []),
      uuidKeys.length > 0
        ? projectDb("projects").whereIn("sponsor_user_id", uuidKeys).pluck("id").catch(() => [])
        : Promise.resolve([]),
      projectDb("wbs_assignments")
        .where((qb) => {
          qb.whereIn("user_id", userKeys);
          qb.orWhereIn("employee_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .select("project_id")
        .catch(() => []),
      projectDb("project_allocation_requests")
        .where((qb) => {
          qb.whereIn("user_id", userKeys);
          if (fullName) {
            qb.orWhereRaw("lower(trim(user_name)) = ?", [fullName]);
          }
        })
        .whereIn("status", ["approved", "self_allocated"])
        .select("project_id")
        .catch(() => []),
    ]);

    for (const r of ptmRows as { project_id: string }[]) {
      if (r.project_id) ids.add(String(r.project_id));
    }
    for (const id of namedPm as string[]) ids.add(String(id));
    for (const id of namedDm as string[]) ids.add(String(id));
    for (const id of namedSponsor as string[]) ids.add(String(id));
    for (const r of wbsRows as { project_id: string }[]) {
      if (r.project_id) ids.add(String(r.project_id));
    }
    for (const r of reqRows as { project_id: string }[]) {
      if (r.project_id) ids.add(String(r.project_id));
    }
  } catch (err) {
    console.error("[auth] Could not list allocated projects:", err);
  }
  return ids;
}

export type ProjectGuardResult =
  | { ok: true; session: SessionPayload; access: AccessContext & { userId: string | null } }
  | { ok: false; response: NextResponse };

/**
 * Guard a project route by capability rather than by role name:
 *
 *   const auth = await requireCapability(projectId, "plan.edit");
 *   if (!auth.ok) return auth.response;
 */
export async function requireCapability(
  projectId: string,
  capability: Capability
): Promise<ProjectGuardResult> {
  const session = await getSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not authenticated" }, { status: 401 }),
    };
  }

  const access = await getProjectAccess(projectId, session);

  if (!can(access, capability)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: `You do not have permission to do this. ${describeAccess(access)}`,
          required: capability,
          access: { role: access.role, projectRole: access.projectRole },
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session, access };
}

export type ProjectRouteGuardResult =
  | {
      ok: true;
      session: SessionPayload;
      access: AccessContext & { userId: string | null };
      project: ResolvedProject;
    }
  | { ok: false; response: NextResponse };

/**
 * The guard every project-scoped route should use.
 *
 * It does the three things those routes were doing separately — and, in
 * several cases, not doing at all: check there is a session, resolve
 * /pmt/<uuid> or /pmt/PRJ-0001 to a real project, and check the caller's
 * capability on *that* project.
 *
 *   const guard = await requireProjectCapability(id, "plan.create");
 *   if (!guard.ok) return guard.response;
 *   const project = guard.project;
 *
 * Resolution happens after the session check so an anonymous caller
 * cannot use the 404/200 difference to enumerate project codes.
 */
export async function requireProjectCapability(
  idOrCode: string,
  capability: Capability
): Promise<ProjectRouteGuardResult> {
  const session = await getSession();
  if (!session) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Not authenticated" }, { status: 401 }),
    };
  }

  const resolved = await resolveProjectOr404(idOrCode);
  if (!resolved.ok) return { ok: false, response: resolved.response };

  const access = await getProjectAccess(resolved.project.id, session);

  if (!can(access, capability)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: `You do not have permission to do this. ${describeAccess(access)}`,
          required: capability,
          access: { role: access.role, projectRole: access.projectRole },
        },
        { status: 403 }
      ),
    };
  }

  return { ok: true, session, access, project: resolved.project };
}

/** The same check for routes that are not about one project. */
export async function requireCapabilityGlobally(
  capability: Capability
): Promise<GuardResult> {
  const auth = await requireSession();
  if (!auth.ok) return auth;

  const context: AccessContext = { role: auth.session.role, additionalRoles: auth.session.additionalRoles };
  if (!can(context, capability)) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: "You do not have permission to perform this action.",
          required: capability,
        },
        { status: 403 }
      ),
    };
  }
  return auth;
}

/**
 * The 403 body used by every capability guard, for the routes that have
 * to read the request before they know which capability applies.
 */
export function capabilityDenied(
  access: AccessContext,
  capability: Capability
): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: `You do not have permission to do this. ${describeAccess(access)}`,
      required: capability,
      access: { role: access.role, projectRole: access.projectRole },
    },
    { status: 403 }
  );
}

export { can, describeAccess } from "./permissions";
export type { AccessContext, Capability } from "./permissions";
