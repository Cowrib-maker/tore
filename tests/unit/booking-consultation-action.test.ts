import { beforeEach, describe, expect, it, vi } from "vitest";

import { UserRole } from "@/domain/enums";

/** Action contract with in-memory collaborators. NOT a database or browser test. */
const state = vi.hoisted(() => ({
  actor: { userId: "lawyer-user-1", role: "LAWYER" } as { userId: string; role: string },
  status: "CONFIRMED",
  started: [] as string[],
  revalidated: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: (p: string) => state.revalidated.push(p) }));
vi.mock("@/application/common/client-ip", () => ({ getClientIp: async () => "127.0.0.1" }));
vi.mock("@/application/common/require-actor", () => ({ requireActor: async () => state.actor }));
vi.mock("@/application/common/rate-limit-action", () => ({ enforceRateLimit: async () => null }));
vi.mock("@/infrastructure/security/rate-limiter", () => ({ BOOKING_RESPOND_RATE_LIMIT: { limit: 1, windowMs: 1 } }));
vi.mock("@/infrastructure/repositories", () => {
  const booking = () => ({
    id: "b1", bookingNumber: "BK-1", clientUserId: "c1", lawyerProfileId: "lp-1", status: state.status,
    scheduledStartAt: new Date(Date.now() - 60_000), scheduledEndAt: new Date(Date.now() + 3_600_000),
  });
  const repo = {
    findById: async (id: string) => (id === "b1" ? booking() : null),
    updateStatus: async (_id: string, s: string) => { state.started.push(s); return booking(); },
    complete: async () => booking(),
    setMeetingDetails: async () => booking(),
    recordStatusChange: async () => undefined,
  };
  return {
    bookingRepository: repo,
    lawyerProfileRepository: { findByUserId: async (u: string) => (u === "lawyer-user-1" ? { id: "lp-1" } : { id: "lp-other" }) },
  };
});
vi.mock("@/infrastructure/database/prisma-unit-of-work", async () => {
  const { bookingRepository } = await import("@/infrastructure/repositories");
  return {
    unitOfWork: {
      runInTransaction: async (work: (r: unknown) => unknown) =>
        work({ bookingRepository, notificationRepository: { create: async () => ({}) }, auditLogRepository: { create: async () => ({}) } }),
    },
  };
});

import { advanceConsultationAction, setMeetingDetailsAction } from "@/application/actions/booking-consultation.actions";

const form = (o: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return f; };

beforeEach(() => {
  state.actor = { userId: "lawyer-user-1", role: UserRole.LAWYER };
  state.status = "CONFIRMED";
  state.started.length = 0;
  state.revalidated.length = 0;
});

describe("advanceConsultationAction", () => {
  it("starts the consultation for the assigned lawyer and refreshes the four pages", async () => {
    expect(await advanceConsultationAction({}, form({ bookingId: "b1", action: "START" }))).toEqual({ success: true });
    expect(state.started).toEqual(["IN_PROGRESS"]);
    expect(state.revalidated).toEqual(["/lawyer/bookings", "/client/bookings", "/lawyer/bookings/b1", "/client/bookings/b1"]);
  });

  it("another lawyer's forged request is refused safely and changes nothing", async () => {
    state.actor = { userId: "lawyer-user-9", role: UserRole.LAWYER };
    expect(await advanceConsultationAction({}, form({ bookingId: "b1", action: "START" }))).toEqual({ error: "The requested resource was not found." });
    expect(state.started).toHaveLength(0);
  });

  it("an invalid action value or an unpaid booking changes nothing", async () => {
    expect((await advanceConsultationAction({}, form({ bookingId: "b1", action: "REFUND" }))).error).toBeTruthy();
    state.status = "PENDING_PAYMENT";
    expect((await advanceConsultationAction({}, form({ bookingId: "b1", action: "START" }))).error).toBe("Only a confirmed consultation can be started.");
    expect(state.started).toHaveLength(0);
  });
});

describe("setMeetingDetailsAction", () => {
  it("accepts an https link, rejects http as a form error", async () => {
    expect(await setMeetingDetailsAction({}, form({ bookingId: "b1", meetingUrl: "https://meet.example.test/r", meetingInstructions: "" }))).toEqual({ success: true });
    expect((await setMeetingDetailsAction({}, form({ bookingId: "b1", meetingUrl: "http://x.example.test", meetingInstructions: "" }))).error).toMatch(/https/);
  });
});
