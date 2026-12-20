/**
 * Browser-safe email-verification OTP constants and formatting helpers.
 *
 * Client components ("use client") must import from HERE, never from
 * ./email-verification-token, which depends on node:crypto (token generation,
 * hashing, timing-safe compare) and must stay server-only. Pulling it into a
 * client bundle breaks the webpack build (UnhandledSchemeError node:crypto).
 * Nothing in this file may import a Node built-in.
 */

export const EMAIL_VERIFICATION_OTP_LENGTH = 6;
export const EMAIL_VERIFICATION_OTP_TTL_MINUTES = 10;
export const EMAIL_VERIFICATION_RESEND_COOLDOWN_SECONDS = 59;

export function normalizeEmailVerificationOtp(value: string): string {
  return value.replace(/\D/g, "").slice(0, EMAIL_VERIFICATION_OTP_LENGTH);
}

export function isCompleteEmailVerificationOtp(value: string): boolean {
  return /^\d{6}$/.test(value);
}

export function formatResendCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(clamped / 60);
  const seconds = clamped % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}
