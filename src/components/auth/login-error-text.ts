import type { ActionState } from "@/application/common/action-state";
import { registrationErrorText } from "@/components/auth/registration-error-text";
import type { Dictionary } from "@/i18n/types";

/** English messages loginAction / mapActionError return for the sign-in form (their contract is unchanged). */
export const LOGIN_INVALID_CREDENTIALS_MESSAGE = "Invalid email or password";
export const LOGIN_ACCOUNT_INACTIVE_MESSAGE = "Your account is not active";
export const LOGIN_UNEXPECTED_ERROR_MESSAGE = "An unexpected error occurred. Please try again.";

type LoginErrorCopy = Pick<
  Dictionary["auth"],
  | "registerRateLimited"
  | "verifyRateLimited"
  | "loginInvalidCredentials"
  | "loginAccountInactive"
  | "loginUnexpectedError"
>;

/**
 * Text shown in the sign-in form's error box, in the page's language. The
 * action returns fixed English strings; the known ones (and a rate-limited
 * attempt, by code) are rendered from the locale's copy. Any other message
 * is shown as the action returned it.
 */
export function loginErrorText(state: ActionState, copy: LoginErrorCopy): string | undefined {
  if (!state.error) return undefined;
  switch (state.error) {
    case LOGIN_INVALID_CREDENTIALS_MESSAGE:
      return copy.loginInvalidCredentials;
    case LOGIN_ACCOUNT_INACTIVE_MESSAGE:
      return copy.loginAccountInactive;
    case LOGIN_UNEXPECTED_ERROR_MESSAGE:
      return copy.loginUnexpectedError;
    default:
      return registrationErrorText(state, copy);
  }
}
