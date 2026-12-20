"use client";

import Link from "next/link";
import { useActionState } from "react";

import { loginAction } from "@/application/actions/auth.actions";
import type { ActionState } from "@/application/common/action-state";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { loginErrorText } from "@/components/auth/login-error-text";
import type { Dictionary } from "@/i18n/types";

const initialState: ActionState = {};

export function LoginForm({
  copy,
  callbackUrl,
  sessionReplaced = false,
}: {
  copy: Dictionary["auth"];
  callbackUrl?: string | null;
  sessionReplaced?: boolean;
}) {
  const [state, formAction, pending] = useActionState(loginAction, initialState);
  const errorText = loginErrorText(state, copy);
  const registerHref = callbackUrl
    ? `/register/client?callbackUrl=${encodeURIComponent(callbackUrl)}`
    : "/register/client";

  return (
    <div className="flex w-full max-w-md flex-col gap-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>{copy.loginTitle}</CardTitle>
          <CardDescription>{copy.loginDescription}</CardDescription>
        </CardHeader>
        <form action={formAction}>
          {callbackUrl ? (
            <input type="hidden" name="callbackUrl" value={callbackUrl} />
          ) : null}
          <CardContent className="space-y-4">
            {sessionReplaced ? (
              <div
                role="alert"
                aria-live="assertive"
                className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                <p>{copy.sessionReplaced}</p>
                <p className="mt-1 text-destructive/90">{copy.sessionReplacedHint}</p>
              </div>
            ) : null}
            {errorText && (
              <div
                id="login-form-error"
                role="alert"
                aria-live="assertive"
                className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {errorText}
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="email">{copy.email}</Label>
              <Input
                id="email"
                name="email"
                type="email"
                placeholder={copy.emailPlaceholder}
                required
                autoComplete="email"
                aria-invalid={Boolean(errorText)}
                aria-describedby={errorText ? "login-form-error" : undefined}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="password">{copy.password}</Label>
              <PasswordInput
                id="password"
                name="password"
                required
                autoComplete="current-password"
                aria-invalid={Boolean(errorText)}
                aria-describedby={errorText ? "login-form-error" : undefined}
                showLabel={copy.showPassword}
                hideLabel={copy.hidePassword}
              />
            </div>
          </CardContent>
          <CardFooter className="flex flex-col gap-4">
            <Button type="submit" className="w-full" disabled={pending}>
              {pending ? copy.signingIn : copy.signInSubmit}
            </Button>
            <p className="text-center text-sm text-muted-foreground">
              <Link
                href="/forgot-password"
                className="text-primary underline-offset-4 hover:underline"
              >
                {copy.forgotPassword}
              </Link>
            </p>
            <p className="text-center text-sm text-muted-foreground">
              {copy.newToTore}{" "}
              <Link
                href={registerHref}
                className="text-primary underline-offset-4 hover:underline"
              >
                {copy.registerClientLink}
              </Link>
              {" · "}
              <Link
                href="/register/lawyer"
                className="text-primary underline-offset-4 hover:underline"
              >
                {copy.registerLawyerLink}
              </Link>
            </p>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
