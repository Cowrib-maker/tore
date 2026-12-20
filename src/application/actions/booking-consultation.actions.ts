"use server";

import { revalidatePath } from "next/cache";

import {
  BOOKING_ACTION_CODE,
  type ActionState,
} from "@/application/common/action-state";
import { getClientIp } from "@/application/common/client-ip";
import { mapActionError } from "@/application/common/map-action-error";
import { parseWithSchema } from "@/application/common/parse-form";
import { enforceRateLimit } from "@/application/common/rate-limit-action";
import { requireActor } from "@/application/common/require-actor";
import {
  advanceConsultationUseCase,
  cancelBookingUseCase,
  InvalidMeetingUrlError,
  setMeetingDetailsUseCase,
} from "@/application/use-cases/bookings/booking-consultation";
import {
  advanceConsultationSchema,
  cancelBookingSchema,
  meetingDetailsSchema,
} from "@/application/validators/marketplace.schema";
import { UserRole } from "@/domain/enums";
import { unitOfWork } from "@/infrastructure/database/prisma-unit-of-work";
import {
  bookingRepository,
  lawyerProfileRepository,
} from "@/infrastructure/repositories";
import { BOOKING_RESPOND_RATE_LIMIT } from "@/infrastructure/security/rate-limiter";

const deps = { bookingRepository, lawyerProfileRepository, unitOfWork };

function refresh(bookingId: string) {
  revalidatePath("/lawyer/bookings");
  revalidatePath("/client/bookings");
  revalidatePath(`/lawyer/bookings/${bookingId}`);
  revalidatePath(`/client/bookings/${bookingId}`);
}

/** Start or complete a consultation. Identity from the session, ownership and state re-checked in the use case. */
export async function advanceConsultationAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const actor = await requireActor(UserRole.LAWYER);
    const limited = await enforceRateLimit(
      `booking:advance:${actor.userId}`,
      BOOKING_RESPOND_RATE_LIMIT,
    );
    if (limited) return limited;
    const parsed = parseWithSchema(advanceConsultationSchema, {
      bookingId: formData.get("bookingId") ?? "",
      action: formData.get("action") ?? "",
    });
    if (!parsed.ok) return parsed.state;
    await advanceConsultationUseCase(
      actor,
      parsed.data,
      deps,
      new Date(),
      await getClientIp(),
    );
    refresh(parsed.data.bookingId);
    return { success: true };
  } catch (error) {
    return mapActionError(error);
  }
}

export async function setMeetingDetailsAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const actor = await requireActor(UserRole.LAWYER);
    const limited = await enforceRateLimit(
      `booking:meeting:${actor.userId}`,
      BOOKING_RESPOND_RATE_LIMIT,
    );
    if (limited) return limited;
    const parsed = parseWithSchema(meetingDetailsSchema, {
      bookingId: formData.get("bookingId") ?? "",
      meetingUrl: formData.get("meetingUrl") ?? "",
      meetingInstructions: formData.get("meetingInstructions") ?? "",
    });
    if (!parsed.ok) return parsed.state;
    await setMeetingDetailsUseCase(actor, parsed.data, deps, await getClientIp());
    refresh(parsed.data.bookingId);
    return { success: true };
  } catch (error) {
    const state = mapActionError(error);
    return error instanceof InvalidMeetingUrlError
      ? { ...state, code: BOOKING_ACTION_CODE.INVALID_MEETING_URL }
      : state;
  }
}

/** Either the client or the assigned lawyer may cancel. Identity from the session, ownership and state re-checked in the use case. */
export async function cancelBookingAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  try {
    const actor = await requireActor([UserRole.CLIENT, UserRole.LAWYER]);
    const limited = await enforceRateLimit(
      `booking:cancel:${actor.userId}`,
      BOOKING_RESPOND_RATE_LIMIT,
    );
    if (limited) return limited;
    const parsed = parseWithSchema(cancelBookingSchema, {
      bookingId: formData.get("bookingId") ?? "",
      reason: formData.get("reason") ?? "",
    });
    if (!parsed.ok) return parsed.state;
    await cancelBookingUseCase(actor, parsed.data, deps, await getClientIp());
    refresh(parsed.data.bookingId);
    return { success: true };
  } catch (error) {
    return mapActionError(error);
  }
}
