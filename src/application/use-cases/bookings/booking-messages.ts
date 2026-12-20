import type { ActorContext } from "@/application/common/actor-context";
import type { Booking } from "@/domain/entities/booking";
import type { Message } from "@/domain/entities/messaging";
import { BookingStatus, NotificationType, UserRole } from "@/domain/enums";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@/domain/errors/domain-error";
import type { BookingRepository } from "@/domain/repositories/booking-repository";
import type {
  MessageRepository,
  MessageThreadRepository,
} from "@/domain/repositories/messaging-repository";
import type { LawyerProfileRepository } from "@/domain/repositories/profile-repository";
import type { NotificationRepository } from "@/domain/repositories/trust-repository";

export type BookingMessageDeps = {
  bookingRepository: Pick<BookingRepository, "findById">;
  lawyerProfileRepository: Pick<LawyerProfileRepository, "findById" | "findByUserId">;
  messageThreadRepository: MessageThreadRepository;
  messageRepository: MessageRepository;
  notificationRepository: Pick<NotificationRepository, "create">;
};

/**
 * Messaging exists only for a booking that was actually requested and, when
 * priced, PAID. A booking still waiting for payment (or never submitted) has
 * no conversation: the lawyer cannot even see it, and neither can write.
 */
const READABLE: ReadonlySet<BookingStatus> = new Set([
  BookingStatus.PENDING_ACCEPTANCE,
  BookingStatus.CONFIRMED,
  BookingStatus.IN_PROGRESS,
  BookingStatus.COMPLETED,
  BookingStatus.CANCELLED,
  BookingStatus.REFUNDED,
  BookingStatus.DISPUTED,
]);

/** Writing stays open only while the consultation is live. */
const WRITABLE: ReadonlySet<BookingStatus> = new Set([
  BookingStatus.PENDING_ACCEPTANCE,
  BookingStatus.CONFIRMED,
  BookingStatus.IN_PROGRESS,
]);

export const MAX_MESSAGE_LENGTH = 2000;

export type BookingParticipant = "CLIENT" | "LAWYER";

type Authorized = {
  booking: Booking;
  participant: BookingParticipant;
  /** User id of the other party (notification target, read receipts). */
  counterpartUserId: string;
};

/**
 * The actor must be the booking's client or the lawyer who owns it. Anyone
 * else (including other clients/lawyers and admins) gets NotFound so the
 * existence of a booking is never revealed.
 */
async function authorize(
  actor: ActorContext,
  bookingId: string,
  deps: BookingMessageDeps,
): Promise<Authorized> {
  if (actor.role !== UserRole.CLIENT && actor.role !== UserRole.LAWYER) {
    throw new ForbiddenError();
  }
  const booking = await deps.bookingRepository.findById(bookingId);
  if (!booking) throw new NotFoundError("Booking", bookingId);

  if (actor.role === UserRole.CLIENT) {
    if (booking.clientUserId !== actor.userId) {
      throw new NotFoundError("Booking", bookingId);
    }
    const lawyer = await deps.lawyerProfileRepository.findById(booking.lawyerProfileId);
    if (!lawyer) throw new NotFoundError("Booking", bookingId);
    return { booking, participant: "CLIENT", counterpartUserId: lawyer.userId };
  }

  const profile = await deps.lawyerProfileRepository.findByUserId(actor.userId);
  if (!profile || profile.id !== booking.lawyerProfileId) {
    throw new NotFoundError("Booking", bookingId);
  }
  return { booking, participant: "LAWYER", counterpartUserId: booking.clientUserId };
}

export type BookingConversation = {
  booking: Booking;
  participant: BookingParticipant;
  messages: Message[];
  canSend: boolean;
};

export async function getBookingConversationUseCase(
  actor: ActorContext,
  bookingId: string,
  deps: BookingMessageDeps,
): Promise<BookingConversation> {
  const { booking, participant, counterpartUserId } = await authorize(
    actor,
    bookingId,
    deps,
  );
  if (!READABLE.has(booking.status)) {
    // Unpaid / unsubmitted: same answer as "does not exist".
    throw new NotFoundError("Booking", bookingId);
  }

  const thread = await deps.messageThreadRepository.findByBookingId(booking.id);
  const messages = thread
    ? await deps.messageRepository.findByThreadId(thread.id)
    : [];

  // Receipts: only the other party's messages become read, and only here.
  const unread = messages
    .filter((message) => message.senderUserId === counterpartUserId && !message.readAt)
    .map((message) => message.id);
  if (unread.length > 0) {
    await deps.messageRepository.markRead(unread);
  }

  return {
    booking,
    participant,
    messages,
    canSend: WRITABLE.has(booking.status) && !thread?.closedAt,
  };
}

export async function sendBookingMessageUseCase(
  actor: ActorContext,
  input: { bookingId: string; body: string },
  deps: BookingMessageDeps,
): Promise<Message> {
  const { booking, counterpartUserId } = await authorize(actor, input.bookingId, deps);
  if (!READABLE.has(booking.status)) {
    throw new NotFoundError("Booking", input.bookingId);
  }
  if (!WRITABLE.has(booking.status)) {
    throw new ConflictError("This consultation is closed; messages can no longer be sent.");
  }

  const body = input.body.trim();
  if (body.length === 0 || body.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Message must be 1-${MAX_MESSAGE_LENGTH} characters.`);
  }

  const existing = await deps.messageThreadRepository.findByBookingId(booking.id);
  if (existing?.closedAt) {
    throw new ConflictError("This conversation is closed.");
  }
  const thread = existing ?? (await deps.messageThreadRepository.create({ bookingId: booking.id }));

  const message = await deps.messageRepository.create({
    threadId: thread.id,
    senderUserId: actor.userId,
    body,
  });

  // The message is already stored; a failed notification must not undo it.
  try {
    await deps.notificationRepository.create({
      userId: counterpartUserId,
      type: NotificationType.MESSAGE_RECEIVED,
      title: "New message",
      body: `New message in ${booking.bookingNumber}.`,
      metadata: { bookingId: booking.id, bookingNumber: booking.bookingNumber },
    });
  } catch (error) {
    console.error("booking message notification failed", error instanceof Error ? error.name : "Error");
  }
  return message;
}
