import { db, auditLog } from "@beacon/db";

/**
 * "Who did what, when" — the moment more than one person can touch a Beacon org, "an operator
 * rolled this back" or "someone turned off approval on production" needs an answer that isn't
 * "check everyone's memory". Deliberately narrow: only the mutation routes that actually call
 * `recordAuditEvent` write here (see the call sites below), not a generic request logger — an
 * audit log that records everything is equivalent to one nobody can find the signal in.
 *
 * `actorUserId: null` is a real, meaningful value here, not a placeholder — it's how a system-
 * initiated action (a crash-triggered auto-rollback, a scheduled release activating itself) is
 * told apart from a human clicking a button. Never infer "system" from a missing session; pass it
 * explicitly at each call site so it can't be forgotten silently.
 */

export type AuditAction =
  | "release.create"
  | "release.rollback_manual"
  | "release.rollback_auto"
  | "release.approve"
  | "release.reject"
  | "release.promote"
  | "release.scheduled_activation"
  | "channel.require_approval_changed"
  | "app.auto_rollback_config_changed";

export interface RecordAuditEventInput {
  orgId: string;
  appId: string | null;
  /** Null for a system-initiated action — see the module doc comment. */
  actorUserId: string | null;
  action: AuditAction;
  targetType: "release" | "channel" | "app";
  targetId: string | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  metadata?: Record<string, any>;
}

/** Fire-and-forget in spirit, but awaited: a failed audit write must never fail the real action it
 *  describes (the calling route already succeeded by the time this runs), so callers should await
 *  this for ordering but the route itself should already have committed its own change. Errors are
 *  logged, not thrown, for exactly that reason. */
export async function recordAuditEvent(input: RecordAuditEventInput): Promise<void> {
  try {
    await db.insert(auditLog).values({
      orgId: input.orgId,
      appId: input.appId,
      actorUserId: input.actorUserId,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
      metadata: input.metadata ?? {},
    });
  } catch (err) {
    console.error("recordAuditEvent failed:", err);
  }
}

export interface AuditLogEntry {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  metadata: unknown;
  actorName: string | null;
  createdAt: Date;
}

/** Newest first, capped — see the route's own limit clamp for the real ceiling. */
export async function listAuditLog(appId: string, limit: number): Promise<AuditLogEntry[]> {
  const rows = await db.query.auditLog.findMany({
    where: (t, { eq: eqFn }) => eqFn(t.appId, appId),
    orderBy: (t, { desc: descFn }) => descFn(t.createdAt),
    limit,
    with: { actor: { columns: { name: true } } },
  });
  return rows.map((r) => ({
    id: r.id,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    metadata: r.metadata,
    actorName: r.actor?.name ?? null,
    createdAt: r.createdAt,
  }));
}
