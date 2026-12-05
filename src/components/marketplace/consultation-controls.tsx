"use client";

import { useActionState } from "react";

import {
  BOOKING_ACTION_CODE,
  type ActionState,
} from "@/application/common/action-state";
import {
  advanceConsultationAction,
  setMeetingDetailsAction,
} from "@/application/actions/booking-consultation.actions";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { Booking } from "@/domain/entities/booking";
import { BookingStatus } from "@/domain/enums";
import type { MarketplaceDictionary } from "@/i18n/marketplace-types";

const initial: ActionState = {};

function Feedback({
  state,
  ok,
  errorText,
}: {
  state: ActionState;
  ok: string;
  /** Locale copy chosen by the caller from `state.code`; falls back to `state.error`. */
  errorText?: string;
}) {
  if (state.error) {
    return (
      <div role="alert" aria-live="assertive" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
        {errorText ?? state.error}
      </div>
    );
  }
  if (state.success) {
    return (
      <div role="status" className="rounded-md bg-emerald-500/10 px-3 py-2 text-sm text-emerald-800">
        {ok}
      </div>
    );
  }
  return null;
}

/**
 * Lawyer-only controls for an accepted consultation: join link/instructions,
 * start, complete. Rendered only for CONFIRMED / IN_PROGRESS; the server
 * re-checks ownership and the booking state on every submit.
 */
export function ConsultationControls({
  booking,
  copy,
  saving,
}: {
  booking: Booking;
  copy: MarketplaceDictionary["bookingMessages"];
  saving: string;
}) {
  const [meetingState, meetingAction, meetingPending] = useActionState(setMeetingDetailsAction, initial);
  const [advanceState, advanceAction, advancePending] = useActionState(advanceConsultationAction, initial);

  const active =
    booking.status === BookingStatus.CONFIRMED ||
    booking.status === BookingStatus.IN_PROGRESS;
  if (!active) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{copy.meetingHeading}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <form action={meetingAction} className="space-y-2">
          <input type="hidden" name="bookingId" value={booking.id} />
          <label htmlFor={`url-${booking.id}`} className="text-sm font-medium">
            {copy.meetingUrlLabel}
          </label>
          <input
            id={`url-${booking.id}`}
            name="meetingUrl"
            type="url"
            inputMode="url"
            maxLength={500}
            defaultValue={booking.meetingUrl ?? ""}
            placeholder="https://"
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
          />
          <label htmlFor={`instr-${booking.id}`} className="text-sm font-medium">
            {copy.meetingInstructionsLabel}
          </label>
          <textarea
            id={`instr-${booking.id}`}
            name="meetingInstructions"
            rows={3}
            maxLength={2000}
            defaultValue={booking.meetingInstructions ?? ""}
            className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm"
          />
          <Feedback
            state={meetingState}
            ok={copy.meetingSaved}
            errorText={
              meetingState.code === BOOKING_ACTION_CODE.INVALID_MEETING_URL
                ? copy.meetingUrlInvalid
                : undefined
            }
          />
          <Button type="submit" size="sm" disabled={meetingPending}>
            {meetingPending ? saving : copy.saveMeeting}
          </Button>
        </form>

        <form action={advanceAction} className="space-y-2 border-t pt-4">
          <input type="hidden" name="bookingId" value={booking.id} />
          <input
            type="hidden"
            name="action"
            value={booking.status === BookingStatus.CONFIRMED ? "START" : "COMPLETE"}
          />
          <Feedback state={advanceState} ok={copy.consultationUpdated} />
          <Button type="submit" size="sm" disabled={advancePending}>
            {advancePending
              ? saving
              : booking.status === BookingStatus.CONFIRMED
                ? copy.startConsultation
                : copy.completeConsultation}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
