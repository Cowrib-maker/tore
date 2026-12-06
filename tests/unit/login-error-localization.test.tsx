import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Release defect (2026-12-06, real browser): the Mongolian sign-in form showed
 * the action's English strings - "Invalid email or password", "Your account is
 * not active" and the rate-limit "Too many attempts. Try again in N seconds.".
 * The forgot/reset password forms had the same defect (rate limit, and the
 * "If an account exists..." success line). The actions' return values are
 * unchanged; the forms now render the locale copy.
 */
const hooks = vi.hoisted(() => ({ state: {} as Record<string, unknown> }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return { ...actual, useActionState: () => [hooks.state, vi.fn(), false] };
});
vi.mock("@/application/actions/auth.actions", () => ({
  loginAction: vi.fn(),
  requestPasswordResetAction: vi.fn(),
  resetPasswordAction: vi.fn(),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: unknown }) => createElement("a", { href }, children as never),
}));

import type { ActionState } from "@/application/common/action-state";
import { mapActionError } from "@/application/common/map-action-error";
import { rateLimitExceeded } from "@/application/common/rate-limit-action";
import {
  LOGIN_ACCOUNT_INACTIVE_MESSAGE,
  LOGIN_INVALID_CREDENTIALS_MESSAGE,
  LOGIN_UNEXPECTED_ERROR_MESSAGE,
  loginErrorText,
} from "@/components/auth/login-error-text";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { LoginForm } from "@/components/auth/login-form";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { en } from "@/i18n/dictionaries/en";
import { ko } from "@/i18n/dictionaries/ko";
import { mn } from "@/i18n/dictionaries/mn";
import { zh } from "@/i18n/dictionaries/zh";

const KNOWN = [LOGIN_INVALID_CREDENTIALS_MESSAGE, LOGIN_ACCOUNT_INACTIVE_MESSAGE, LOGIN_UNEXPECTED_ERROR_MESSAGE];

function renderLogin(state: ActionState, copy = mn.auth): string {
  hooks.state = state as Record<string, unknown>;
  return renderToStaticMarkup(createElement(LoginForm, { copy }));
}

describe("sign-in form error language", () => {
  it("shows a wrong password in Mongolian in the Mongolian form", () => {
    const html = renderLogin({ error: LOGIN_INVALID_CREDENTIALS_MESSAGE });
    expect(html).toContain("И-мэйл эсвэл нууц үг буруу байна.");
    expect(html).not.toContain("Invalid email or password");
    expect(html).toContain("aria-invalid=\"true\"");
  });

  it("shows the login rate limit in Mongolian with the wait time", () => {
    const html = renderLogin(rateLimitExceeded(411, "attempts"));
    expect(html).toContain("Хэт олон удаа оролдсон байна. 411 секундын дараа дахин оролдоно уу.");
    expect(html).not.toMatch(/Too many/);
  });

  it("shows an inactive account and an unexpected error in Mongolian", () => {
    expect(renderLogin({ error: LOGIN_ACCOUNT_INACTIVE_MESSAGE })).toContain("Таны бүртгэл идэвхгүй байна.");
    expect(renderLogin({ error: LOGIN_UNEXPECTED_ERROR_MESSAGE })).toContain("Гэнэтийн алдаа гарлаа. Дахин оролдоно уу.");
  });

  it("renders no error box without an error", () => {
    const html = renderLogin({});
    expect(html).not.toContain("login-form-error");
    expect(html).not.toContain("aria-invalid=\"true\"");
  });

  it("follows the UI locale", () => {
    expect(loginErrorText({ error: LOGIN_INVALID_CREDENTIALS_MESSAGE }, en.auth)).toBe("Invalid email or password.");
    expect(loginErrorText({ error: LOGIN_INVALID_CREDENTIALS_MESSAGE }, ko.auth)).toBe(ko.auth.loginInvalidCredentials);
    expect(loginErrorText({ error: LOGIN_INVALID_CREDENTIALS_MESSAGE }, zh.auth)).toBe(zh.auth.loginInvalidCredentials);
  });

  it("has non-empty copy in every locale and no Latin letters in the Mongolian copy", () => {
    for (const d of [en, mn, ko, zh]) {
      for (const k of ["loginInvalidCredentials", "loginAccountInactive", "loginUnexpectedError"] as const) {
        expect(d.auth[k].trim().length).toBeGreaterThan(0);
      }
    }
    for (const k of ["loginInvalidCredentials", "loginAccountInactive", "loginUnexpectedError"] as const) {
      expect(mn.auth[k]).not.toMatch(/[A-Za-z]/);
    }
  });

  it("leaves unknown messages unchanged", () => {
    expect(loginErrorText({ error: "Some validation message" }, mn.auth)).toBe("Some validation message");
    expect(loginErrorText({ success: true }, mn.auth)).toBeUndefined();
  });
});

describe("the mapped strings are the ones the server actually returns", () => {
  it("matches mapActionError for credential and unknown failures", () => {
    expect(mapActionError({ type: "CredentialsSignin" }).error).toBe(LOGIN_INVALID_CREDENTIALS_MESSAGE);
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(mapActionError(new Error("boom")).error).toBe(LOGIN_UNEXPECTED_ERROR_MESSAGE);
    spy.mockRestore();
  });

  it("covers every literal error loginAction returns", () => {
    const source = readFileSync(path.resolve(__dirname, "../../src/application/actions/auth.actions.ts"), "utf8");
    const start = source.indexOf("export async function loginAction");
    const end = source.indexOf("export async function", start + 1);
    const body = source.slice(start, end === -1 ? undefined : end);
    const literals = [...body.matchAll(/error: "([^"]+)"/g)].map((m) => m[1]);
    expect(literals.length).toBeGreaterThan(0);
    for (const literal of literals) expect(KNOWN).toContain(literal);
  });
});

describe("password reset forms", () => {
  const SUCCESS = "If an account exists for that email, a password reset link has been sent.";
  const forgot = (state: ActionState, copy = mn.auth) => {
    hooks.state = state as Record<string, unknown>;
    return renderToStaticMarkup(createElement(ForgotPasswordForm, { copy }));
  };
  const reset = (state: ActionState) => {
    hooks.state = state as Record<string, unknown>;
    return renderToStaticMarkup(createElement(ResetPasswordForm, { copy: mn.auth, token: "t", tokenValid: true }));
  };

  it("shows the reset-link confirmation in Mongolian", () => {
    const html = forgot({ success: true, message: SUCCESS });
    expect(html).toContain(mn.auth.forgotSuccess);
    expect(html).not.toContain("If an account exists");
    expect(forgot({ success: true, message: SUCCESS }, en.auth)).toContain(SUCCESS);
  });

  it("shows the forgot and reset rate limits in Mongolian", () => {
    expect(forgot(rateLimitExceeded(30, "attempts"))).toContain("30 секундын дараа дахин оролдоно уу.");
    expect(forgot(rateLimitExceeded(30, "attempts"))).not.toMatch(/Too many/);
    expect(reset(rateLimitExceeded(12, "attempts"))).toContain("12 секундын дараа дахин оролдоно уу.");
    expect(reset(rateLimitExceeded(12, "attempts"))).not.toMatch(/Too many/);
  });

  it("matches the success text requestPasswordResetAction returns", () => {
    const source = readFileSync(path.resolve(__dirname, "../../src/application/actions/auth.actions.ts"), "utf8");
    expect(source).toContain(JSON.stringify(SUCCESS));
    expect(en.auth.forgotSuccess).toBe(SUCCESS);
    expect(mn.auth.forgotSuccess).not.toMatch(/[A-Za-z]/);
  });
});
