"use server";

import { revalidatePath } from "next/cache";

import type { ActionState } from "@/application/common/action-state";
import { mapActionError } from "@/application/common/map-action-error";
import { parseWithSchema } from "@/application/common/parse-form";
import { enforceRateLimit } from "@/application/common/rate-limit-action";
import { requireActor } from "@/application/common/require-actor";
import { sendBookingMessageUseCase } from "@/application/use-cases/bookings/booking-messages";
import { sendBookingMessageSchema } from "@/application/validators/marketplace.schema";
import { UserRole } from "@/domain/enums";
import { BOOKING_MESSAGE_RATE_LIMIT } from "@/infrastructure/security/rate-limiter";
import {
  bookingRepository,
  lawyerProfileRepository,
  messageRepository,
  messageThreadRepository,
  notificationRepository,
} from "@/infrastructure/repositories";

const deps = {
  bookingRepository,
  lawyerProfileRepository,
  messageRepository,
  messageThreadRepository,
  notificationRepository,
};

/**
 * Sends one message in a booking conversation. Identity comes from the
 * session; the booking id from the form is only a lookup key and is
 * re-authorized against that identity in the use case.
 */
export async function sendBookingMessageAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const actor = await requireActor([UserRole.CLIENT, UserRole.LAWYER]);
    const limited = await enforceRateLimit(
      `booking:message:${actor.userId}`,
      BOOKING_MESSAGE_RATE_LIMIT,
    );
    if (limited) return limited;
    const parsed = parseWithSchema(sendBookingMessageSchema, {
      bookingId: formData.get("bookingId") ?? "",
      body: formData.get("body") ?? "",
    });
    if (!parsed.ok) return parsed.state;
    await sendBookingMessageUseCase(actor, parsed.data, deps);
    revalidatePath(`/client/bookings/${parsed.data.bookingId}`);
    revalidatePath(`/lawyer/bookings/${parsed.data.bookingId}`);
    return { success: true };
  } catch (error) {
    return mapActionError(error);
  }
}
