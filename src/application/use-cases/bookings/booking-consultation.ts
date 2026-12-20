import type { ActorContext } from "@/application/common/actor-context";
import type { Booking } from "@/domain/entities/booking";
import {
  AuditAction,
  BookingStatus,
  NotificationType,
  UserRole,
} from "@/domain/enums";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/domain/errors/domain-error";
import type { UnitOfWork } from "@/domain/ports/unit-of-work";
import type { BookingRepository } from "@/domain/repositories/booking-repository";
import type { LawyerProfileRepository } from "@/domain/repositories/profile-repository";
import { assertBookingTransition } from "@/domain/services/booking-state-machine";

export type ConsultationDeps = {
  bookingRepository: Pick<BookingRepository, "findById">;
  lawyerProfileRepository: Pick<LawyerProfileRepository, "findByUserId">;
  unitOfWork: UnitOfWork;
};

export type CancelBookingDeps = {
  bookingRepository: Pick<BookingRepository, "findById">;
  lawyerProfileRepository: Pick<LawyerProfileRepository, "findByUserId">;
  unitOfWork: UnitOfWork;
};

/** Either party to a booking may withdraw/cancel it before it is under way. */
const CANCELLABLE_STATUSES: readonly BookingStatus[] = [
  BookingStatus.PENDING_PAYMENT,
  BookingStatus.PENDING_ACCEPTANCE,
  BookingStatus.CONFIRMED,
];

/** The lawyer may open the consultation this long before its scheduled start. */
export const START_LEAD_MINUTES = 15;

async function loadOwnedBooking(
  actor: ActorContext,
  bookingId: string,
  deps: ConsultationDeps,
): Promise<Booking> {
  if (actor.role !== UserRole.LAWYER) throw new ForbiddenError();
  const profile = await deps.lawyerProfileRepository.findByUserId(actor.userId);
  if (!profile) throw new NotFoundError("LawyerProfile");
  const booking = await deps.bookingRepository.findById(bookingId);
  // Someone else's booking looks exactly like a missing one.
  if (!booking || booking.lawyerProfileId !== profile.id) {
    throw new NotFoundError("Booking", bookingId);
  }
  return booking;
}

/**
 * Lawyer moves an accepted consultation forward:
 *   START    CONFIRMED   -> IN_PROGRESS (not earlier than START_LEAD_MINUTES before the slot)
 *   COMPLETE IN_PROGRESS -> COMPLETED   (asks the client for a review)
 * Only the assigned lawyer, only along the booking state machine, and the
 * status is re-checked inside the transaction so a concurrent change wins.
 * Payment is never touched here: a booking only reaches CONFIRMED after the
 * server-verified payment (or a free request) and the lawyer's acceptance.
 */
export async function advanceConsultationUseCase(
  actor: ActorContext,
  input: { bookingId: string; action: "START" | "COMPLETE" },
  deps: ConsultationDeps,
  now: Date = new Date(),
  ipAddress?: string,
): Promise<Booking> {
  const booking = await loadOwnedBooking(actor, input.bookingId, deps);
  const from =
    input.action === "START" ? BookingStatus.CONFIRMED : BookingStatus.IN_PROGRESS;
  const to =
    input.action === "START" ? BookingStatus.IN_PROGRESS : BookingStatus.COMPLETED;

  if (booking.status !== from) {
    throw new ConflictError(
      input.action === "START"
        ? "Only a confirmed consultation can be started."
        : "Only a consultation in progress can be completed.",
    );
  }
  assertBookingTransition(from, to);
  if (input.action === "START") {
    const opensAt = booking.scheduledStartAt.getTime() - START_LEAD_MINUTES * 60_000;
    if (now.getTime() < opensAt) {
      throw new ConflictError(
        `The consultation can be started ${START_LEAD_MINUTES} minutes before its scheduled time.`,
      );
    }
  }

  return deps.unitOfWork.runInTransaction(async (tx) => {
    const current = await tx.bookingRepository.findById(booking.id);
    if (!current || current.status !== from) {
      throw new ConflictError("The booking status changed. Reload and try again.");
    }
    const updated =
      input.action === "START"
        ? await tx.bookingRepository.updateStatus(booking.id, BookingStatus.IN_PROGRESS)
        : await tx.bookingRepository.complete(booking.id);
    await tx.bookingRepository.recordStatusChange({
      bookingId: booking.id,
      fromStatus: from,
      toStatus: to,
      changedByUserId: actor.userId,
    });
    if (input.action === "COMPLETE") {
      await tx.notificationRepository.create({
        userId: booking.clientUserId,
        type: NotificationType.REVIEW_REQUESTED,
        title: "How was your consultation?",
        body: `Consultation ${booking.bookingNumber} is complete. Please leave a review.`,
        metadata: { bookingId: booking.id, bookingNumber: booking.bookingNumber },
      });
    }
    await tx.auditLogRepository.create({
      actorUserId: actor.userId,
      action: AuditAction.UPDATE,
      entityType: "Booking",
      entityId: booking.id,
      ipAddress,
    });
    return updated;
  });
}

/**
 * A meeting link that is not an absolute https:// URL. Still a
 * VALIDATION_ERROR (same code, status and message as before); the subclass
 * only lets the form action tell the UI which localized copy to show.
 */
export class InvalidMeetingUrlError extends ValidationError {
  constructor() {
    super("The meeting link must be a valid https:// address.");
    this.name = "InvalidMeetingUrlError";
  }
}

function cleanHttpsUrl(raw: string | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidMeetingUrlError();
  }
  if (url.protocol !== "https:") {
    throw new InvalidMeetingUrlError();
  }
  return url.toString();
}

/**
 * The assigned lawyer sets (or clears) the join link and instructions of an
 * accepted consultation. Allowed only while it is CONFIRMED or IN_PROGRESS.
 */
export async function setMeetingDetailsUseCase(
  actor: ActorContext,
  input: { bookingId: string; meetingUrl?: string; meetingInstructions?: string },
  deps: ConsultationDeps,
  ipAddress?: string,
): Promise<Booking> {
  const booking = await loadOwnedBooking(actor, input.bookingId, deps);
  if (
    booking.status !== BookingStatus.CONFIRMED &&
    booking.status !== BookingStatus.IN_PROGRESS
  ) {
    throw new ConflictError("Meeting details can only be set for an accepted, active consultation.");
  }
  const meetingUrl = cleanHttpsUrl(input.meetingUrl);
  const instructions = (input.meetingInstructions ?? "").trim();
  if (instructions.length > 2000) {
    throw new ValidationError("Instructions must be at most 2000 characters.");
  }

  return deps.unitOfWork.runInTransaction(async (tx) => {
    const current = await tx.bookingRepository.findById(booking.id);
    if (
      !current ||
      (current.status !== BookingStatus.CONFIRMED &&
        current.status !== BookingStatus.IN_PROGRESS)
    ) {
      throw new ConflictError("The booking status changed. Reload and try again.");
    }
    const updated = await tx.bookingRepository.setMeetingDetails(booking.id, {
      meetingUrl,
      meetingInstructions: instructions || null,
    });
    await tx.auditLogRepository.create({
      actorUserId: actor.userId,
      action: AuditAction.UPDATE,
      entityType: "Booking",
      entityId: booking.id,
      ipAddress,
    });
    return updated;
  });
}

async function loadBookingForCancellation(
  actor: ActorContext,
  bookingId: string,
  deps: CancelBookingDeps,
): Promise<Booking> {
  const booking = await deps.bookingRepository.findById(bookingId);
  if (!booking) throw new NotFoundError("Booking", bookingId);

  if (actor.role === UserRole.CLIENT) {
    // Someone else's booking looks exactly like a missing one.
    if (booking.clientUserId !== actor.userId) {
      throw new NotFoundError("Booking", bookingId);
    }
    return booking;
  }
  if (actor.role === UserRole.LAWYER) {
    const profile = await deps.lawyerProfileRepository.findByUserId(actor.userId);
    if (!profile || booking.lawyerProfileId !== profile.id) {
      throw new NotFoundError("Booking", bookingId);
    }
    return booking;
  }
  throw new ForbiddenError();
}

/**
 * Either the client or the assigned lawyer may cancel a booking that has
 * not yet started — before payment, before the lawyer has responded, or
 * after confirmation but before the consultation is under way (a
 * scheduling conflict, change of plans, etc.). This is distinct from the
 * lawyer's PENDING_ACCEPTANCE "decline" (respondToBookingRequestUseCase):
 * that one requires a decision between ACCEPT/REJECT on a request nobody
 * has acted on yet; this one lets either party withdraw from a booking
 * both sides may already have invested in (payment, acceptance).
 *
 * A paid CONFIRMED booking that gets cancelled is NOT automatically
 * refunded here — no refund-gateway integration exists yet, and silently
 * reversing a real (even sandboxed) payment is outside this use case's
 * scope. The cancellation is recorded with who cancelled and why so an
 * admin can handle any refund manually.
 */
export async function cancelBookingUseCase(
  actor: ActorContext,
  input: { bookingId: string; reason: string },
  deps: CancelBookingDeps,
  ipAddress?: string,
): Promise<Booking> {
  const booking = await loadBookingForCancellation(actor, input.bookingId, deps);

  const reason = input.reason.trim();
  if (reason.length < 3) {
    throw new ValidationError("A cancellation reason is required");
  }
  if (reason.length > 2000) {
    throw new ValidationError("The cancellation reason is too long");
  }

  if (!CANCELLABLE_STATUSES.includes(booking.status)) {
    throw new ConflictError("This booking can no longer be cancelled.");
  }
  assertBookingTransition(booking.status, BookingStatus.CANCELLED);

  return deps.unitOfWork.runInTransaction(async (tx) => {
    const current = await tx.bookingRepository.findById(booking.id);
    if (!current || !CANCELLABLE_STATUSES.includes(current.status)) {
      throw new ConflictError("The booking status changed. Reload and try again.");
    }
    const fromStatus = current.status;
    const updated = await tx.bookingRepository.cancel(booking.id, {
      cancellationReason: reason,
      cancelledByUserId: actor.userId,
    });
    await tx.bookingRepository.recordStatusChange({
      bookingId: booking.id,
      fromStatus,
      toStatus: BookingStatus.CANCELLED,
      changedByUserId: actor.userId,
      reason,
    });

    const recipientUserId =
      actor.role === UserRole.CLIENT
        ? (await tx.lawyerProfileRepository.findById(booking.lawyerProfileId))?.userId
        : booking.clientUserId;
    if (recipientUserId) {
      await tx.notificationRepository.create({
        userId: recipientUserId,
        type: NotificationType.BOOKING_CANCELLED,
        title: "Booking cancelled",
        body: `${booking.bookingNumber} was cancelled. ${reason}`,
        metadata: {
          bookingId: booking.id,
          bookingNumber: booking.bookingNumber,
          cancellationReason: reason,
        },
      });
    }

    await tx.auditLogRepository.create({
      actorUserId: actor.userId,
      action: AuditAction.UPDATE,
      entityType: "Booking",
      entityId: booking.id,
      ipAddress,
    });
    return updated;
  });
}
