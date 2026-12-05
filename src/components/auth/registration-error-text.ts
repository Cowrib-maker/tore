import {
  AUTH_ACTION_CODE,
  type ActionState,
} from "@/application/common/action-state";
import type { Dictionary } from "@/i18n/types";

/**
 * Text shown in the registration forms' error box. A rate-limited attempt is
 * rendered from the locale's copy (the action's `error` string is English);
 * every other error keeps the message the action returned. The action's
 * `code` and `error` fields themselves are unchanged.
 */
export function registrationErrorText(
  state: ActionState,
  copy: Pick<Dictionary["auth"], "registerRateLimited" | "verifyRateLimited">,
): string | undefined {
  if (state.code === AUTH_ACTION_CODE.RATE_LIMITED) {
    const seconds = state.retryAfterSeconds;
    return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? copy.registerRateLimited.replace("{seconds}", String(Math.ceil(seconds)))
      : copy.verifyRateLimited;
  }
  return state.error;
}
