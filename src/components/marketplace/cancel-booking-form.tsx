"use client";

import { useActionState } from "react";

import type { ActionState } from "@/application/common/action-state";
import { cancelBookingAction } from "@/application/actions/booking-consultation.actions";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { MarketplaceDictionary } from "@/i18n/marketplace-types";

const initial: ActionState = {};

/**
 * Lets either party withdraw from a booking that has not yet started.
 * Rendered only by the caller for a cancellable status (PENDING_PAYMENT,
 * PENDING_ACCEPTANCE, or CONFIRMED) — the server re-checks ownership and
 * the current status on every submit regardless.
 */
export function CancelBookingForm({
  bookingId,
  copy,
  saving,
}: {
  bookingId: string;
  copy: MarketplaceDictionary["bookingMessages"];
  saving: string;
}) {
  const [state, formAction, pending] = useActionState(cancelBookingAction, initial);

  if (state.success) {
    return (
      <div role="status" className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800">
        {copy.cancelSuccess}
      </div>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{copy.cancelHeading}</CardTitle>
      </CardHeader>
      <CardContent>
        <form action={formAction} className="space-y-2">
          <input type="hidden" name="bookingId" value={bookingId} />
          <label htmlFor={`cancel-reason-${bookingId}`} className="text-sm font-medium">
            {copy.cancelReasonLabel}
          </label>
          <textarea
            id={`cancel-reason-${bookingId}`}
            name="reason"
            required
            minLength={3}
            maxLength={2000}
            rows={2}
            placeholder={copy.cancelReasonPh}
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            aria-invalid={Boolean(state.error)}
            aria-describedby={state.error ? `cancel-error-${bookingId}` : undefined}
          />
          {state.error && (
            <div
              id={`cancel-error-${bookingId}`}
              role="alert"
              aria-live="assertive"
              className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {state.error}
            </div>
          )}
          <Button type="submit" size="sm" variant="outline" disabled={pending}>
            {pending ? saving : copy.cancelButton}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
