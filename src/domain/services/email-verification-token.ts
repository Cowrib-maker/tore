import {
  createHash,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";

import {
  EMAIL_VERIFICATION_OTP_LENGTH,
  EMAIL_VERIFICATION_OTP_TTL_MINUTES,
  normalizeEmailVerificationOtp,
} from "./email-verification-otp-format";

// Server-only (node:crypto). Client components import the browser-safe
// constants/helpers from ./email-verification-otp-format; they are
// re-exported here so existing server imports keep working unchanged.
export {
  EMAIL_VERIFICATION_OTP_LENGTH,
  EMAIL_VERIFICATION_OTP_TTL_MINUTES,
  EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS,
  formatResendCountdown,
  isCompleteEmailVerificationOtp,
  normalizeEmailVerificationOtp,
} from "./email-verification-otp-format";

export const EMAIL_VERIFICATION_TOKEN_BYTES = 32;

export function generateEmailVerificationRawToken(): string {
  return randomBytes(EMAIL_VERIFICATION_TOKEN_BYTES).toString("hex");
}

/** Cryptographically random 6-digit code, zero-padded. */
export function generateEmailVerificationOtp(): string {
  return String(randomInt(0, 1_000_000)).padStart(
    EMAIL_VERIFICATION_OTP_LENGTH,
    "0",
  );
}

export function hashEmailVerificationToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

/**
 * Bind the OTP to the account email so the stored digest is not a bare 6-digit
 * hash. The plaintext code is never persisted.
 */
export function hashEmailVerificationOtp(email: string, otp: string): string {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedOtp = normalizeEmailVerificationOtp(otp);
  return hashEmailVerificationToken(`${normalizedEmail}:${normalizedOtp}`);
}

export function emailVerificationHashesMatch(
  left: string,
  right: string,
): boolean {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function emailVerificationOtpExpiry(
  ttlMinutes: number = EMAIL_VERIFICATION_OTP_TTL_MINUTES,
  now = new Date(),
): Date {
  return new Date(now.getTime() + ttlMinutes * 60 * 1000);
}

/** @deprecated URL tokens are no longer issued; kept for older tests/helpers. */
export function buildEmailVerificationUrl(params: {
  appUrl: string;
  rawToken: string;
}): string {
  const base = params.appUrl.replace(/\/$/, "");
  const url = new URL("/verify-email", `${base}/`);
  url.searchParams.set("token", params.rawToken);
  return url.toString();
}

export function emailVerificationExpiry(ttlHours: number, now = new Date()): Date {
  return new Date(now.getTime() + ttlHours * 60 * 60 * 1000);
}
