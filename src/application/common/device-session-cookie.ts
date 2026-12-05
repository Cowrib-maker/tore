export const DEVICE_SESSION_COOKIE = "tore_device_session";
export const DEVICE_SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 180;

/**
 * A device-session id as it may appear in the cookie: server-issued UUIDs,
 * legacy cuid row ids and derived ids all match. Anything else is ignored.
 * Edge-safe (used by middleware): no Node imports.
 */
const WELL_FORMED_DEVICE_SESSION_ID = /^[A-Za-z0-9_-]{20,64}$/;

export function isWellFormedDeviceSessionId(
  value: string | null | undefined,
): value is string {
  return typeof value === "string" && WELL_FORMED_DEVICE_SESSION_ID.test(value);
}

/**
 * A fresh, unguessable per-browser device id. Issued by middleware on the
 * page response, so every parallel request the page then fires carries it.
 */
export function newDeviceSessionId(): string {
  return crypto.randomUUID();
}

export function deviceSessionCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure,
    maxAge: DEVICE_SESSION_COOKIE_MAX_AGE,
  };
}
