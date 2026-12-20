import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole } from "@/domain/enums";
import { ForbiddenError } from "@/domain/errors/domain-error";

/**
 * The server action with its collaborators replaced by in-memory fakes. This
 * is NOT a database or browser test: it proves the action's own contract
 * (identity from the session, errors as safe action state, no write on a
 * forged booking id).
 */
const state = vi.hoisted(() => ({
  actor: { userId: "client-2", role: "CLIENT" } as { userId: string; role: string } | "throw",
  created: [] as Array<Record<string, unknown>>,
  revalidated: [] as string[],
  limited: false,
}));

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => state.revalidated.push(p) }));
vi.mock("@/application/common/require-actor", () => ({
  requireActor: async () => {
    if (state.actor === "throw") throw new ForbiddenError();
    return state.actor;
  },
}));
vi.mock("@/application/common/rate-limit-action", () => ({
  enforceRateLimit: async () => (state.limited ? { error: "Too many requests. Try again in 5 seconds." } : null),
}));
vi.mock("@/infrastructure/repositories", () => {
  const booking = {
    id: "b1", bookingNumber: "BK-1", clientUserId: "client-1", lawyerProfileId: "lp-1", status: "CONFIRMED",
  };
  return {
    bookingRepository: { findById: async (id: string) => (id === "b1" ? booking : null) },
    lawyerProfileRepository: {
      findById: async () => ({ id: "lp-1", userId: "lawyer-user-1" }),
      findByUserId: async (id: string) => (id === "lawyer-user-1" ? { id: "lp-1", userId: id } : null),
    },
    messageThreadRepository: { findByBookingId: async () => ({ id: "t1", closedAt: null }), create: async () => ({ id: "t1" }) },
    messageRepository: {
      create: async (m: Record<string, unknown>) => { state.created.push(m); return { id: "m1", ...m }; },
      findByThreadId: async () => [],
      markRead: async () => undefined,
    },
    notificationRepository: { create: async () => ({}) },
  };
});

import { sendBookingMessageAction } from "@/application/actions/booking-messages.actions";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  state.actor = { userId: "client-1", role: UserRole.CLIENT };
  state.created.length = 0;
  state.revalidated.length = 0;
  state.limited = false;
});

describe("sendBookingMessageAction", () => {
  it("stores the message as the SESSION user and refreshes both conversation pages", async () => {
    const result = await sendBookingMessageAction({}, form({ bookingId: "b1", body: " hello " }));
    expect(result).toEqual({ success: true });
    expect(state.created).toEqual([{ threadId: "t1", senderUserId: "client-1", body: "hello" }]);
    expect(state.revalidated).toEqual(["/client/bookings/b1", "/lawyer/bookings/b1"]);
  });

  it("ignores any sender the form tries to supply", async () => {
    await sendBookingMessageAction({}, form({ bookingId: "b1", body: "x", senderUserId: "lawyer-user-1" }));
    expect(state.created[0]!.senderUserId).toBe("client-1");
  });

  it("a client who does not own the booking gets a safe error and nothing is written", async () => {
    state.actor = { userId: "client-2", role: UserRole.CLIENT };
    const result = await sendBookingMessageAction({}, form({ bookingId: "b1", body: "hi" }));
    expect(result).toEqual({ error: "The requested resource was not found." });
    expect(state.created).toHaveLength(0);
  });

  it("a lawyer who does not own the booking is refused the same way", async () => {
    state.actor = { userId: "lawyer-user-9", role: UserRole.LAWYER };
    const result = await sendBookingMessageAction({}, form({ bookingId: "b1", body: "hi" }));
    expect(result.error).toBe("The requested resource was not found.");
    expect(state.created).toHaveLength(0);
  });

  it("the owning lawyer can reply", async () => {
    state.actor = { userId: "lawyer-user-1", role: UserRole.LAWYER };
    expect(await sendBookingMessageAction({}, form({ bookingId: "b1", body: "reply" }))).toEqual({ success: true });
    expect(state.created[0]!.senderUserId).toBe("lawyer-user-1");
  });

  it("an unknown booking id reveals nothing", async () => {
    const result = await sendBookingMessageAction({}, form({ bookingId: "does-not-exist", body: "hi" }));
    expect(result).toEqual({ error: "The requested resource was not found." });
    expect(state.created).toHaveLength(0);
  });

  it("rejects empty input before touching storage, and surfaces auth and rate-limit failures as state, not exceptions", async () => {
    expect((await sendBookingMessageAction({}, form({ bookingId: "b1", body: "   " }))).error).toBeTruthy();
    expect(state.created).toHaveLength(0);

    state.actor = "throw";
    expect(await sendBookingMessageAction({}, form({ bookingId: "b1", body: "hi" }))).toEqual({
      error: "You do not have permission to perform this action.",
    });

    state.actor = { userId: "client-1", role: UserRole.CLIENT };
    state.limited = true;
    expect((await sendBookingMessageAction({}, form({ bookingId: "b1", body: "hi" }))).error).toMatch(/Too many requests/);
    expect(state.created).toHaveLength(0);
  });
});
