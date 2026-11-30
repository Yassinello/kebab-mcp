/**
 * PRF-09 — shared answers of the /api/admin/profiles routes: errors are
 * always `{ error, message }` (plus `field` for a refused field).
 */
import { NextResponse } from "next/server";
import { BrainProfileError } from "./brain-profiles";
import { AdminTokenAssistError } from "./devices";
import { getCurrentTenantId } from "./request-context";
import { toMsg } from "./error-utils";

export function profileError(error: string, message: string, status: number): Response {
  return NextResponse.json({ error, message }, { status });
}

/** Profiles live in the root namespace: a scoped admin is refused. */
export function rootOnlyRefusal(): Response | null {
  return getCurrentTenantId() !== null
    ? profileError("root_only", "Profiles are managed on the root instance.", 403)
    : null;
}

/** The answer for an error thrown by the profile store. */
export function profileErrorResponse(err: unknown): Response {
  if (err instanceof BrainProfileError) {
    return NextResponse.json(
      { error: err.code, message: err.message, ...(err.field ? { field: err.field } : {}) },
      { status: err.status }
    );
  }
  if (err instanceof AdminTokenAssistError) {
    return profileError("admin_token_assist", err.message, 409);
  }
  return profileError("profile_failed", toMsg(err), 500);
}

/** The JSON body, or null when it is not an object. */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The `[id]` segment of a profile route. */
export async function profileIdParam(routeParams: unknown): Promise<string> {
  const params = (routeParams as { params?: Promise<{ id?: unknown }> } | undefined)?.params;
  const id = params ? (await params).id : undefined;
  return typeof id === "string" ? id : "";
}
