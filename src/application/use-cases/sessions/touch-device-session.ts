import { createHash } from "node:crypto";

import { isWellFormedDeviceSessionId } from "@/application/common/device-session-cookie";
import type { DeviceSession } from "@/domain/entities/subscription";
import { DeviceSessionStatus } from "@/domain/enums";
import { UnauthorizedError } from "@/domain/errors/domain-error";
import type { DeviceSessionRepository } from "@/domain/repositories/device-session-repository";
import type { SessionProtectionPolicy } from "@/domain/constants/session-protection-policy";
import { truncateUserAgent } from "@/domain/services/user-agent";

export type TouchDeviceSessionDeps = {
  deviceSessionRepository: DeviceSessionRepository;
};

export type TouchDeviceSessionInput = {
  userId: string;
  subscriptionId: string | null;
  sessionIdFromCookie?: string | null;
  userAgent?: string | null;
  ipHash?: string | null;
  now?: Date;
  policy: SessionProtectionPolicy;
};

function nextRequestWindow(
  session: DeviceSession | null,
  now: Date,
  windowSeconds: number,
): { requestCountWindowStart: Date; requestCountInWindow: number } {
  const windowMs = windowSeconds * 1000;
  if (
    session?.requestCountWindowStart &&
    now.getTime() - session.requestCountWindowStart.getTime() < windowMs
  ) {
    return {
      requestCountWindowStart: session.requestCountWindowStart,
      requestCountInWindow: session.requestCountInWindow + 1,
    };
  }
  return { requestCountWindowStart: now, requestCountInWindow: 1 };
}

/**
 * The row id a user gets on a browser whose device id already belongs to
 * another account (shared computer). Deterministic, so that user's own
 * parallel requests still converge on one row; never the other account's row.
 */
export function deriveDeviceSessionId(browserId: string, userId: string): string {
  const digest = createHash("sha256").update(`${browserId}:${userId}`).digest("hex");
  return `d${digest.slice(0, 39)}`;
}

/**
 * This user's device session on the browser carrying `browserId`: the row
 * with that id when it is theirs, else their derived row on a shared
 * browser. The cookie holds the browser id, not necessarily this user's row
 * id, so "the current device" must be resolved through this.
 */
export async function findDeviceSessionForBrowser(
  browserId: string | null | undefined,
  userId: string,
  deps: TouchDeviceSessionDeps,
): Promise<DeviceSession | null> {
  const id = browserId?.trim() || null;
  if (!isWellFormedDeviceSessionId(id)) return null;
  for (const candidate of [id, deriveDeviceSessionId(id, userId)]) {
    const session = await deps.deviceSessionRepository.findById(candidate);
    if (session && session.userId === userId) return session;
  }
  return null;
}

/**
 * True when the browser's device id resolves, for this user, to a session
 * that was revoked — directly or via the derived id used on a shared
 * browser. Such a cookie refuses every lawyer request; a fresh sign-in
 * replaces it (see ensureDeviceCookieAfterLogin).
 */
export async function isDeviceIdRevokedForUser(
  browserId: string | null | undefined,
  userId: string,
  deps: TouchDeviceSessionDeps,
): Promise<boolean> {
  const session = await findDeviceSessionForBrowser(browserId, userId, deps);
  return Boolean(
    session && (session.status === DeviceSessionStatus.REVOKED || session.revokedAt),
  );
}

function assertNotRevoked(session: DeviceSession): void {
  if (session.status === DeviceSessionStatus.REVOKED || session.revokedAt) {
    throw new UnauthorizedError("This session is no longer active.");
  }
}

/**
 * Create or refresh a server-side device session.
 *
 * Identity is the server-issued device id in the `tore_device_session`
 * cookie (middleware issues it on the page response, before the page's
 * parallel requests fire). Rows are never merged by user agent or IP, so two
 * devices behind one NAT stay two devices.
 *
 * A revoked cookie is not auto-replaced — the user must sign in again
 * for expensive lawyer operations on that device.
 */
export async function touchDeviceSession(
  input: TouchDeviceSessionInput,
  deps: TouchDeviceSessionDeps,
): Promise<DeviceSession> {
  const now = input.now ?? new Date();
  const userAgent = truncateUserAgent(input.userAgent);
  const rawCookie = input.sessionIdFromCookie?.trim() || null;
  const cookieId = isWellFormedDeviceSessionId(rawCookie) ? rawCookie : null;

  const touchExisting = (
    repository: DeviceSessionRepository,
    session: DeviceSession,
  ): Promise<DeviceSession> => {
    assertNotRevoked(session);
    // Counted atomically in the repository: a read-modify-write here lost
    // counts when parallel requests touched the same session, which let a
    // burst stay under the HIGH_VELOCITY threshold.
    return repository.recordRequest(session.id, {
      lastSeenAt: now,
      userAgent,
      ipHash: input.ipHash ?? session.ipHash,
      subscriptionId: input.subscriptionId,
      velocityWindowSeconds: input.policy.velocityWindowSeconds,
    });
  };

  const create = (repository: DeviceSessionRepository, id?: string) => {
    const window = nextRequestWindow(null, now, input.policy.velocityWindowSeconds);
    return repository.create({
      ...(id ? { id } : {}),
      userId: input.userId,
      subscriptionId: input.subscriptionId,
      userAgent,
      ipHash: input.ipHash ?? null,
      firstSeenAt: now,
      lastSeenAt: now,
      requestCountWindowStart: window.requestCountWindowStart,
      requestCountInWindow: window.requestCountInWindow,
    });
  };

  // No usable device id (non-browser client, cookies blocked): a new row,
  // never merged with another by heuristics — over-reporting is the safe
  // direction for account-sharing detection.
  if (!cookieId) return create(deps.deviceSessionRepository);

  const existing = await deps.deviceSessionRepository.findById(cookieId);
  if (existing && existing.userId === input.userId) {
    return touchExisting(deps.deviceSessionRepository, existing);
  }

  // The browser's id has no row yet (the first parallel requests after it
  // was issued) or it is another account's row. Create this user's row with a
  // deterministic id under the per-user lock, so concurrent requests from
  // this browser end on exactly one row with exact request counts.
  const targetId = existing ? deriveDeviceSessionId(cookieId, input.userId) : cookieId;
  return deps.deviceSessionRepository.withCreationLock(
    input.userId,
    async (repository) => {
      const current = await repository.findById(targetId);
      if (!current) return create(repository, targetId);
      if (current.userId !== input.userId) return create(repository);
      return touchExisting(repository, current);
    },
  );
}
