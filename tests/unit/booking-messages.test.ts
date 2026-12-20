import { describe, expect, it, vi } from "vitest";

import {
  getBookingConversationUseCase,
  sendBookingMessageUseCase,
  type BookingMessageDeps,
} from "@/application/use-cases/bookings/booking-messages";
import type { Booking } from "@/domain/entities/booking";
import type { Message, MessageThread } from "@/domain/entities/messaging";
import { BookingStatus, NotificationType, UserRole } from "@/domain/enums";
import { ForbiddenError, NotFoundError, ValidationError, ConflictError } from "@/domain/errors/domain-error";

const CLIENT = { userId: "client-1", role: UserRole.CLIENT } as never;
const OTHER_CLIENT = { userId: "client-2", role: UserRole.CLIENT } as never;
const LAWYER = { userId: "lawyer-user-1", role: UserRole.LAWYER } as never;
const OTHER_LAWYER = { userId: "lawyer-user-2", role: UserRole.LAWYER } as never;
const ADMIN = { userId: "admin-1", role: UserRole.ADMIN } as never;

function booking(status: BookingStatus): Booking {
  return {
    id: "b1", bookingNumber: "BK-1", clientUserId: "client-1", lawyerProfileId: "lp-1", offeringId: "o1",
    practiceAreaId: null, status, issueSummary: "x".repeat(30), scheduledStartAt: new Date("2026-11-01T01:00:00Z"),
    scheduledEndAt: new Date("2026-11-01T02:00:00Z"), acceptedAt: null, declinedAt: null, declineReason: null,
    completedAt: null, cancelledAt: null, cancellationReason: null, cancelledByUserId: null,
    createdAt: new Date(0), updatedAt: new Date(0),
  };
}

function setup(status: BookingStatus) {
  const threads: MessageThread[] = [];
  const messages: Message[] = [];
  const notifications: Array<Record<string, unknown>> = [];
  let failNotification = false;
  const deps: BookingMessageDeps = {
    bookingRepository: { findById: async (id) => (id === "b1" ? booking(status) : null) },
    lawyerProfileRepository: {
      findById: async (id) => (id === "lp-1" ? ({ id: "lp-1", userId: "lawyer-user-1" } as never) : null),
      findByUserId: async (userId) =>
        userId === "lawyer-user-1" ? ({ id: "lp-1", userId } as never) : userId === "lawyer-user-2" ? ({ id: "lp-2", userId } as never) : null,
    },
    messageThreadRepository: {
      findById: async (id) => threads.find((t) => t.id === id) ?? null,
      findByBookingId: async (bookingId) => threads.find((t) => t.bookingId === bookingId) ?? null,
      create: vi.fn(async ({ bookingId }) => {
        const thread = { id: `t${threads.length + 1}`, bookingId, createdAt: new Date(), closedAt: null };
        threads.push(thread);
        return thread;
      }),
      close: async (id) => { const t = threads.find((x) => x.id === id)!; t.closedAt = new Date(); return t; },
    },
    messageRepository: {
      findByThreadId: async (threadId) => messages.filter((m) => m.threadId === threadId),
      create: async ({ threadId, senderUserId, body }) => {
        const message = { id: `m${messages.length + 1}`, threadId, senderUserId, body, readAt: null, deletedAt: null, createdAt: new Date() };
        messages.push(message);
        return message;
      },
      markRead: vi.fn(async (ids: string[]) => { for (const m of messages) if (ids.includes(m.id)) m.readAt = new Date(); }),
    },
    notificationRepository: {
      create: async (input) => {
        if (failNotification) throw new Error("notification store down");
        notifications.push(input as never);
        return {} as never;
      },
    },
  };
  return { deps, threads, messages, notifications, failNotifications: () => { failNotification = true; } };
}

describe("booking messaging: who may take part", () => {
  it("the booking's client and the owning lawyer can read and write", async () => {
    const { deps } = setup(BookingStatus.CONFIRMED);
    await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "Сайн байна уу" }, deps);
    await sendBookingMessageUseCase(LAWYER, { bookingId: "b1", body: "Тавтай морил" }, deps);
    const asClient = await getBookingConversationUseCase(CLIENT, "b1", deps);
    const asLawyer = await getBookingConversationUseCase(LAWYER, "b1", deps);
    expect(asClient.messages.map((m) => m.body)).toEqual(["Сайн байна уу", "Тавтай морил"]);
    expect(asLawyer.participant).toBe("LAWYER");
    expect(asClient.participant).toBe("CLIENT");
  });

  it.each([
    ["another client", OTHER_CLIENT],
    ["another lawyer", OTHER_LAWYER],
  ])("%s gets NotFound (the booking's existence is not revealed), for reading and writing", async (_n, actor) => {
    const { deps, messages } = setup(BookingStatus.CONFIRMED);
    await expect(getBookingConversationUseCase(actor, "b1", deps)).rejects.toBeInstanceOf(NotFoundError);
    await expect(sendBookingMessageUseCase(actor, { bookingId: "b1", body: "hi" }, deps)).rejects.toBeInstanceOf(NotFoundError);
    expect(messages).toHaveLength(0);
  });

  it("any other role (admin) is forbidden; an unknown booking is NotFound", async () => {
    const { deps } = setup(BookingStatus.CONFIRMED);
    await expect(getBookingConversationUseCase(ADMIN, "b1", deps)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getBookingConversationUseCase(CLIENT, "nope", deps)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("booking messaging: payment and lifecycle gating", () => {
  it.each([BookingStatus.DRAFT, BookingStatus.PENDING_PAYMENT])(
    "an unpaid booking (%s) has no conversation for either party",
    async (status) => {
      const { deps, messages } = setup(status);
      for (const actor of [CLIENT, LAWYER]) {
        await expect(getBookingConversationUseCase(actor, "b1", deps)).rejects.toBeInstanceOf(NotFoundError);
        await expect(sendBookingMessageUseCase(actor, { bookingId: "b1", body: "hi" }, deps)).rejects.toBeInstanceOf(NotFoundError);
      }
      expect(messages).toHaveLength(0);
    },
  );

  it.each([BookingStatus.PENDING_ACCEPTANCE, BookingStatus.CONFIRMED, BookingStatus.IN_PROGRESS])(
    "writing is open while the consultation is live (%s)",
    async (status) => {
      const { deps } = setup(status);
      const convo = await getBookingConversationUseCase(CLIENT, "b1", deps);
      expect(convo.canSend).toBe(true);
      await expect(sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "hi" }, deps)).resolves.toMatchObject({ body: "hi" });
    },
  );

  it.each([BookingStatus.COMPLETED, BookingStatus.CANCELLED, BookingStatus.REFUNDED, BookingStatus.DISPUTED])(
    "a closed consultation (%s) stays readable but rejects new messages",
    async (status) => {
      const { deps, messages } = setup(status);
      const convo = await getBookingConversationUseCase(LAWYER, "b1", deps);
      expect(convo.canSend).toBe(false);
      await expect(sendBookingMessageUseCase(LAWYER, { bookingId: "b1", body: "hi" }, deps)).rejects.toBeInstanceOf(ConflictError);
      expect(messages).toHaveLength(0);
    },
  );

  it("a closed thread rejects messages even on a live booking", async () => {
    const { deps, threads } = setup(BookingStatus.CONFIRMED);
    await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "hi" }, deps);
    threads[0]!.closedAt = new Date();
    expect((await getBookingConversationUseCase(CLIENT, "b1", deps)).canSend).toBe(false);
    await expect(sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "again" }, deps)).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("booking messaging: persistence behaviour", () => {
  it("creates the thread once, on the first message", async () => {
    const { deps } = setup(BookingStatus.CONFIRMED);
    expect((await getBookingConversationUseCase(CLIENT, "b1", deps)).messages).toEqual([]);
    expect(deps.messageThreadRepository.create).not.toHaveBeenCalled();
    await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "one" }, deps);
    await sendBookingMessageUseCase(LAWYER, { bookingId: "b1", body: "two" }, deps);
    expect(deps.messageThreadRepository.create).toHaveBeenCalledTimes(1);
  });

  it("trims the text and rejects empty or over-long messages without storing them", async () => {
    const { deps, messages } = setup(BookingStatus.CONFIRMED);
    const saved = await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "  hello  " }, deps);
    expect(saved.body).toBe("hello");
    for (const body of ["", "   ", "x".repeat(2001)]) {
      await expect(sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body }, deps)).rejects.toBeInstanceOf(ValidationError);
    }
    expect(messages).toHaveLength(1);
  });

  it("the sender is the authenticated actor, and the other party is notified (not the sender)", async () => {
    const { deps, notifications } = setup(BookingStatus.CONFIRMED);
    const fromClient = await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "hi" }, deps);
    const fromLawyer = await sendBookingMessageUseCase(LAWYER, { bookingId: "b1", body: "hello" }, deps);
    expect(fromClient.senderUserId).toBe("client-1");
    expect(fromLawyer.senderUserId).toBe("lawyer-user-1");
    expect(notifications.map((n) => [n.userId, n.type])).toEqual([
      ["lawyer-user-1", NotificationType.MESSAGE_RECEIVED],
      ["client-1", NotificationType.MESSAGE_RECEIVED],
    ]);
  });

  it("a notification failure never loses the stored message", async () => {
    const { deps, messages, failNotifications } = setup(BookingStatus.CONFIRMED);
    failNotifications();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "keep me" }, deps)).resolves.toMatchObject({ body: "keep me" });
    expect(messages).toHaveLength(1);
    error.mockRestore();
  });

  it("reading marks only the OTHER party's messages as read", async () => {
    const { deps, messages } = setup(BookingStatus.CONFIRMED);
    await sendBookingMessageUseCase(CLIENT, { bookingId: "b1", body: "from client" }, deps);
    await sendBookingMessageUseCase(LAWYER, { bookingId: "b1", body: "from lawyer" }, deps);
    await getBookingConversationUseCase(LAWYER, "b1", deps);
    expect(messages.find((m) => m.body === "from client")!.readAt).not.toBeNull();
    expect(messages.find((m) => m.body === "from lawyer")!.readAt).toBeNull();
  });
});
