"use client";

import { useActionState, useEffect, useRef } from "react";

import type { ActionState } from "@/application/common/action-state";
import { sendBookingMessageAction } from "@/application/actions/booking-messages.actions";
import { Button } from "@/components/ui/button";
import type { MarketplaceDictionary } from "@/i18n/marketplace-types";

const initialState: ActionState = {};
const MAX_LENGTH = 2000;

export function BookingMessageForm({
  bookingId,
  copy,
}: {
  bookingId: string;
  copy: MarketplaceDictionary["bookingMessages"];
}) {
  const [state, formAction, pending] = useActionState(
    sendBookingMessageAction,
    initialState,
  );
  const formRef = useRef<HTMLFormElement>(null);

  // Clear the box only after the server confirmed the message was stored.
  useEffect(() => {
    if (state.success) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} className="space-y-2">
      <input type="hidden" name="bookingId" value={bookingId} />
      {state.error ? (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <span className="font-medium">{copy.errorTitle}.</span> {state.error}
        </div>
      ) : null}
      <label htmlFor={`message-${bookingId}`} className="sr-only">
        {copy.heading}
      </label>
      <textarea
        id={`message-${bookingId}`}
        name="body"
        required
        rows={3}
        maxLength={MAX_LENGTH}
        placeholder={copy.placeholder}
        disabled={pending}
        className="min-h-20 w-full resize-y rounded-md border bg-background px-3 py-2 text-sm"
      />
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? copy.sending : copy.send}
      </Button>
    </form>
  );
}
