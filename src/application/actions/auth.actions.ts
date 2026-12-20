"use server";

import { redirect } from "next/navigation";

import {
  AUTH_ACTION_CODE,
  type ActionState,
} from "@/application/common/action-state";
import { getClientIp } from "@/application/common/client-ip";
import { ensureDeviceCookieAfterLogin } from "@/application/common/lawyer-session-http";
import { mapActionError } from "@/application/common/map-action-error";
import { mapEmailVerificationActionError } from "@/application/common/map-email-verification-error";
import { parseWithSchema } from "@/application/common/parse-form";
import { enforceRateLimit } from "@/application/common/rate-limit-action";
import {
  issueVerificationEmailAfterRegister,
  getEmailVerificationDeps,
  getEmailVerificationOtpDeps,
} from "@/application/services/issue-verification-email";
import {
  buildEmailVerificationPendingPath,
  loginHrefAfterEmailVerification,
  normalizeVerificationEmail,
  resolvePostCredentialLogin,
  resolveResendVerificationEmail,
} from "@/application/services/email-verification-flow";
import { registerClientUseCase } from "@/application/use-cases/auth/register-client";
import { registerLawyerUseCase } from "@/application/use-cases/auth/register-lawyer";
import { verifyCredentials } from "@/application/use-cases/auth/verify-credentials";
import { resendEmailVerificationUseCase, verifyEmailOtpUseCase } from "@/application/use-cases/auth/email-verification";
import {
  LOGIN_RATE_LIMIT,
  PASSWORD_RESET_REQUEST_RATE_LIMIT,
  PASSWORD_RESET_SUBMIT_RATE_LIMIT,
  REGISTER_RATE_LIMIT,
  RESEND_VERIFICATION_RATE_LIMIT,
  VERIFY_EMAIL_OTP_RATE_LIMIT,
} from "@/infrastructure/security/rate-limiter";
import { signIn, signOut, auth } from "@/lib/auth";
import { env } from "@/lib/env";
import { getAppUrl } from "@/lib/app-url";
import { getEmailSender } from "@/infrastructure/email";
import { emailVerificationTokenRepository } from "@/infrastructure/repositories";
import {
  requestPasswordResetUseCase,
  resetPasswordWithTokenUseCase,
} from "@/application/use-cases/auth/password-reset";
import {
  forgotPasswordSchema,
  loginSchema,
  registerClientSchema,
  registerLawyerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailOtpSchema,
} from "@/application/validators/auth.schema";
import { UserRole, UserStatus } from "@/domain/enums";
import {
  generateActiveSessionId,
  hashActiveSessionId,
} from "@/domain/services/active-session";
import { getPostAuthRedirect } from "@/domain/services/rbac";
import {
  platformSettingRepository,
  unitOfWork,
  userRepository,
} from "@/infrastructure/repositories";

const registerClientDeps = {
  userRepository,
  platformSettingRepository,
  unitOfWork,
};

const registerLawyerDeps = {
  userRepository,
  platformSettingRepository,
  unitOfWork,
};

export async function registerClientAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ipAddress = await getClientIp();
  const limited = await enforceRateLimit(
    `register:${ipAddress ?? "unknown"}`,
    REGISTER_RATE_LIMIT,
    "attempts",
  );
  if (limited) return limited;

  const parsed = parseWithSchema(registerClientSchema, {
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
    acceptTerms: formData.get("acceptTerms") === "on",
    preferredLanguage: formData.get("preferredLanguage") ?? "mn",
  });
  if (!parsed.ok) return parsed.state;

  try {
    await registerClientUseCase(parsed.data, registerClientDeps, ipAddress);
  } catch (error) {
    return mapActionError(error);
  }

  const issued = await issueVerificationEmailAfterRegister(parsed.data.email);

  redirect(
    buildEmailVerificationPendingPath({
      email: parsed.data.email,
      callbackUrl: formData.get("callbackUrl"),
      sent: issued.sent,
    }),
  );
}

export async function registerLawyerAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const ipAddress = await getClientIp();
  const limited = await enforceRateLimit(
    `register:${ipAddress ?? "unknown"}`,
    REGISTER_RATE_LIMIT,
    "attempts",
  );
  if (limited) return limited;

  const parsed = parseWithSchema(registerLawyerSchema, {
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
    acceptTerms: formData.get("acceptTerms") === "on",
    preferredLanguage: formData.get("preferredLanguage") ?? "mn",
    position: formData.get("position") ?? "ATTORNEY",
  });
  if (!parsed.ok) return parsed.state;

  try {
    await registerLawyerUseCase(parsed.data, registerLawyerDeps, ipAddress);
  } catch (error) {
    return mapActionError(error);
  }

  const issued = await issueVerificationEmailAfterRegister(parsed.data.email);

  redirect(
    buildEmailVerificationPendingPath({
      email: parsed.data.email,
      sent: issued.sent,
    }),
  );
}

export async function loginAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseWithSchema(loginSchema, {
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.ok) return parsed.state;

  const ipAddress = await getClientIp();
  const limited = await enforceRateLimit(
    `login:${ipAddress ?? "unknown"}:${parsed.data.email}`,
    LOGIN_RATE_LIMIT,
    "attempts",
  );
  if (limited) return limited;

  const account = await userRepository.findByEmail(parsed.data.email);
  if (account && !account.emailVerified) {
    try {
      await verifyCredentials(parsed.data.email, parsed.data.password, {
        userRepository,
      });
    } catch {
      return { error: "Invalid email or password" };
    }
    redirect(
      buildEmailVerificationPendingPath({
        email: parsed.data.email,
        callbackUrl: formData.get("callbackUrl"),
        fromUnverifiedLogin: true,
      }),
    );
  }

  let signedIn;
  try {
    const result = await signIn("credentials", {
      email: parsed.data.email,
      password: parsed.data.password,
      redirect: false,
    });

    if (result?.error) {
      return { error: "Invalid email or password" };
    }

    // Who just signed in comes from the account record, not `auth()`: the
    // session cookie signIn() set is on the outgoing response, so `auth()`
    // in this same request sees no session — every role was sent to "/".
    signedIn = await userRepository.findByEmail(parsed.data.email);
  } catch (error) {
    return mapActionError(error);
  }

  if (signedIn?.status && signedIn.status !== UserStatus.ACTIVE) {
    await signOut({ redirect: false });
    return { error: "Your account is not active" };
  }

  const loginGate = resolvePostCredentialLogin(signedIn);
  if (loginGate !== "ok") {
    await signOut({ redirect: false });
    if (loginGate === "unverified") {
      redirect(
        buildEmailVerificationPendingPath({
          email: parsed.data.email,
          callbackUrl: formData.get("callbackUrl"),
          fromUnverifiedLogin: true,
        }),
      );
    }
    return { error: "Invalid email or password" };
  }

  const role = signedIn?.role as UserRole | undefined;

  if (role === UserRole.LAWYER && signedIn) {
    try {
      await ensureDeviceCookieAfterLogin(signedIn.id);
    } catch (error) {
      // Never block a valid sign-in on this housekeeping step.
      console.error("[auth:login] device cookie check failed", error);
    }
  }

  if (role && role in UserRole) {
    redirect(getPostAuthRedirect(role, formData.get("callbackUrl")));
  }

  redirect("/");
}

function echoVerificationEmail(
  state: ActionState,
  email: unknown,
): ActionState {
  const normalized = normalizeVerificationEmail(email);
  if (!normalized) return state;
  return { ...state, email: normalized };
}

export async function resendVerificationEmailAction(
  boundEmail: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const email = resolveResendVerificationEmail(
    boundEmail,
    formData.get("email"),
  );
  const parsed = parseWithSchema(resendVerificationSchema, { email });
  if (!parsed.ok) {
    return { code: AUTH_ACTION_CODE.INVALID_EMAIL };
  }

  const ipAddress = await getClientIp();
  try {
    const limited = await enforceRateLimit(
      `resend-verify:${ipAddress ?? "unknown"}:${parsed.data.email}`,
      RESEND_VERIFICATION_RATE_LIMIT,
      "attempts",
    );
    if (limited) {
      return echoVerificationEmail(limited, parsed.data.email);
    }
  } catch (error) {
    console.error("[email:verification] resend rate-limit failed", error);
    return echoVerificationEmail(
      { code: AUTH_ACTION_CODE.TEMPORARY_FAILURE },
      parsed.data.email,
    );
  }

  try {
    await resendEmailVerificationUseCase(
      parsed.data.email,
      getEmailVerificationDeps(),
    );
    return echoVerificationEmail(
      {
        success: true,
        code: AUTH_ACTION_CODE.RESEND_SENT,
      },
      parsed.data.email,
    );
  } catch (error) {
    console.error("[email:verification] resend action failed", error);
    return echoVerificationEmail(
      mapEmailVerificationActionError(error),
      parsed.data.email,
    );
  }
}

export async function verifyEmailOtpAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseWithSchema(verifyEmailOtpSchema, {
    email: formData.get("email"),
    otp: formData.get("otp"),
  });
  if (!parsed.ok) {
    const emailOnly = parseWithSchema(resendVerificationSchema, {
      email: formData.get("email"),
    });
    if (emailOnly.ok) {
      return echoVerificationEmail(
        { code: AUTH_ACTION_CODE.EMAIL_VERIFICATION_INVALID },
        emailOnly.data.email,
      );
    }
    return { code: AUTH_ACTION_CODE.INVALID_EMAIL };
  }

  const ipAddress = await getClientIp();
  try {
    const limited = await enforceRateLimit(
      `verify-otp:${ipAddress ?? "unknown"}:${parsed.data.email}`,
      VERIFY_EMAIL_OTP_RATE_LIMIT,
      "attempts",
    );
    if (limited) {
      return echoVerificationEmail(limited, parsed.data.email);
    }
  } catch (error) {
    console.error("[email:verification] otp rate-limit failed", error);
    return echoVerificationEmail(
      { code: AUTH_ACTION_CODE.TEMPORARY_FAILURE },
      parsed.data.email,
    );
  }

  let verified: { email: string; role: UserRole };
  try {
    verified = await verifyEmailOtpUseCase(
      parsed.data,
      getEmailVerificationOtpDeps(),
    );
  } catch (error) {
    return echoVerificationEmail(
      mapEmailVerificationActionError(error),
      parsed.data.email,
    );
  }

  redirect(
    loginHrefAfterEmailVerification(verified.role, formData.get("callbackUrl")),
  );
}

function getPasswordResetDeps() {
  return {
    userRepository,
    emailVerificationTokenRepository,
    emailSender: getEmailSender(),
    appUrl: getAppUrl(),
    appName: env.NEXT_PUBLIC_APP_NAME,
  };
}

export async function requestPasswordResetAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseWithSchema(forgotPasswordSchema, {
    email: formData.get("email"),
  });
  if (!parsed.ok) return parsed.state;

  const ipAddress = await getClientIp();
  const limited = await enforceRateLimit(
    `pwd-reset-req:${ipAddress ?? "unknown"}:${parsed.data.email}`,
    PASSWORD_RESET_REQUEST_RATE_LIMIT,
    "attempts",
  );
  if (limited) return limited;

  try {
    await requestPasswordResetUseCase(parsed.data.email, getPasswordResetDeps());
    return {
      success: true,
      message:
        "If an account exists for that email, a password reset link has been sent.",
    };
  } catch (error) {
    console.error("[email:password-reset] request action failed", error);
    return {
      success: true,
      message:
        "If an account exists for that email, a password reset link has been sent.",
    };
  }
}

export async function resetPasswordAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const parsed = parseWithSchema(resetPasswordSchema, {
    token: formData.get("token"),
    password: formData.get("password"),
    confirmPassword: formData.get("confirmPassword"),
  });
  if (!parsed.ok) return parsed.state;

  const ipAddress = await getClientIp();
  const limited = await enforceRateLimit(
    `pwd-reset-submit:${ipAddress ?? "unknown"}`,
    PASSWORD_RESET_SUBMIT_RATE_LIMIT,
    "attempts",
  );
  if (limited) return limited;

  try {
    await resetPasswordWithTokenUseCase(
      { rawToken: parsed.data.token, newPassword: parsed.data.password },
      getPasswordResetDeps(),
    );
  } catch (error) {
    return mapActionError(error);
  }

  redirect("/login");
}

export async function logoutAction() {
  // Revoke the server-side active session BEFORE signOut() clears the
  // client's cookie — read the session while it's still available, and
  // rotate (not clear) activeSessionIdHash to a fresh, unpredictable value.
  // Clearing it to null would NOT work: the JWT's own `sid` would still be
  // present on any retained copy of the cookie, and nodeAuthCallbacks.jwt's
  // "bind-token" branch (decideActiveSession's `sid && !hash` case) would
  // silently re-legitimize that exact sid on its very next use — the same
  // mechanism that lets a pre-feature legacy JWT bind on first request.
  // Rotating to a new random value (the same primitive password-reset
  // already uses) guarantees any retained sid can never match again.
  const session = await auth();
  const userId = session?.user?.id;

  if (userId) {
    try {
      await userRepository.rotateActiveSessionIdHash(
        userId,
        hashActiveSessionId(generateActiveSessionId()),
      );
    } catch (error) {
      // Best-effort: even if server-side revocation fails, still fall
      // through to clear the client's cookie below rather than leaving the
      // user stuck signed in from their own perspective. A retained copy of
      // the JWT elsewhere remains valid until natural expiry in this one
      // failure case — the same exposure that already existed before this
      // change, not a new regression.
      console.error("[auth:logout] failed to revoke active session", error);
    }
  }

  await signOut({ redirectTo: "/login" });
}
