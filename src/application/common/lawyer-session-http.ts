import { getClientIp } from "@/application/common/client-ip";
import {
  DEVICE_SESSION_COOKIE,
  deviceSessionCookieOptions,
  isWellFormedDeviceSessionId,
  newDeviceSessionId,
} from "@/application/common/device-session-cookie";
import { hashIpAddress } from "@/application/common/hash-ip";
import { isDeviceIdRevokedForUser } from "@/application/use-cases/sessions/touch-device-session";
import type { DeviceSessionRepository } from "@/domain/repositories/device-session-repository";
import type { EntitlementUsageRepository } from "@/domain/repositories/entitlement-usage-repository";
import type { InvoiceRepository } from "@/domain/repositories/invoice-repository";
import type { PlatformSettingRepository } from "@/domain/repositories/platform-setting-repository";
import type { SubscriptionRepository } from "@/domain/repositories/subscription-repository";
import type { UserRepository } from "@/domain/repositories/user-repository";
import { deviceSessionRepository } from "@/infrastructure/repositories/prisma-device-session-repository";
import { entitlementUsageRepository } from "@/infrastructure/repositories/prisma-entitlement-usage-repository";
import { invoiceRepository } from "@/infrastructure/repositories/prisma-invoice-repository";
import { platformSettingRepository } from "@/infrastructure/repositories/prisma-platform-setting-repository";
import { subscriptionRepository } from "@/infrastructure/repositories/prisma-subscription-repository";
import { userRepository } from "@/infrastructure/repositories/prisma-user-repository";
import { env } from "@/lib/env";
import { cookies, headers } from "next/headers";

export type LawyerSessionHttpContext = {
  sessionIdFromCookie: string | null;
  userAgent: string | null;
  ipHash: string | null;
};

export function lawyerEntitlementDeps(): {
  subscriptionRepository: SubscriptionRepository;
  deviceSessionRepository: DeviceSessionRepository;
  entitlementUsageRepository: EntitlementUsageRepository;
  platformSettingRepository: PlatformSettingRepository;
  invoiceRepository: InvoiceRepository;
  userRepository: Pick<UserRepository, "findById">;
} {
  return {
    subscriptionRepository,
    deviceSessionRepository,
    entitlementUsageRepository,
    platformSettingRepository,
    invoiceRepository,
    userRepository,
  };
}

export async function readLawyerSessionHttpContext(): Promise<LawyerSessionHttpContext> {
  const cookieStore = await cookies();
  const headerStore = await headers();
  const ip = await getClientIp();
  return {
    sessionIdFromCookie:
      cookieStore.get(DEVICE_SESSION_COOKIE)?.value?.trim() || null,
    userAgent: headerStore.get("user-agent"),
    ipHash: hashIpAddress(ip, env.AUTH_SECRET),
  };
}

/**
 * Device-cookie lifecycle on a successful lawyer sign-in.
 *
 * - No well-formed cookie yet: issue one here. The sign-in action redirects
 *   straight to the lawyer workspace and that page is rendered in the same
 *   response, so middleware (which saw a signed-out request) never issued
 *   one; without it the page's parallel requests each created a device row.
 * - A cookie whose session this user had revoked is replaced: it would
 *   otherwise refuse every lawyer request on this browser for its full
 *   180-day life, although signing in again is the documented way back. The
 *   fresh id becomes a NEW device session, so multi-device detection still
 *   counts it.
 * - Any other cookie is kept across logout and re-login: it identifies the
 *   browser, so signing out and back in is still one device.
 *
 * Returns true when a new id was set.
 */
export async function ensureDeviceCookieAfterLogin(
  userId: string,
): Promise<boolean> {
  const cookieStore = await cookies();
  const current = cookieStore.get(DEVICE_SESSION_COOKIE)?.value?.trim() || null;
  const keep =
    isWellFormedDeviceSessionId(current) &&
    !(await isDeviceIdRevokedForUser(current, userId, { deviceSessionRepository }));
  if (keep) return false;
  cookieStore.set(
    DEVICE_SESSION_COOKIE,
    newDeviceSessionId(),
    deviceSessionCookieOptions(env.NODE_ENV === "production"),
  );
  return true;
}

/**
 * Refresh the device cookie after a touch. The cookie identifies the
 * browser, not a row: a well-formed browser id already present is kept (its
 * expiry is rolled). Writing the row id instead replaced the browser id with
 * the per-user derived id on a shared browser, so every A → B → A account
 * switch created yet another device session. Only a request that arrived
 * without a usable id adopts the new row's id as the browser id.
 */
export async function persistDeviceSessionCookie(sessionId: string): Promise<void> {
  const cookieStore = await cookies();
  const current = cookieStore.get(DEVICE_SESSION_COOKIE)?.value?.trim() || null;
  cookieStore.set(
    DEVICE_SESSION_COOKIE,
    isWellFormedDeviceSessionId(current) ? current : sessionId,
    deviceSessionCookieOptions(env.NODE_ENV === "production"),
  );
}
