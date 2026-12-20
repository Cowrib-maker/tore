import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * setMeetingDetailsAction with its collaborators replaced by in-memory fakes
 * (not a database or browser test): an invalid meeting link keeps the same
 * English `error` (API contract) and gains the machine-readable code
 * INVALID_MEETING_URL that the UI localizes.
 */
const state = vi.hoisted(() => ({ written: 0 }));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/application/common/require-actor", () => ({
  requireActor: async () => ({ userId: "lawyer-user-1", role: "LAWYER" }),
}));
vi.mock("@/application/common/rate-limit-action", () => ({ enforceRateLimit: async () => null }));
vi.mock("@/application/common/client-ip", () => ({ getClientIp: async () => undefined }));
vi.mock("@/infrastructure/database/prisma-unit-of-work", () => ({
  unitOfWork: {
    runInTransaction: async () => {
      state.written += 1;
      throw new Error("stop after validation");
    },
  },
}));
vi.mock("@/infrastructure/repositories", () => ({
  bookingRepository: {
    findById: async (id: string) => (id === "b1" ? { id: "b1", lawyerProfileId: "lp-1", status: "CONFIRMED" } : null),
  },
  lawyerProfileRepository: { findByUserId: async () => ({ id: "lp-1", userId: "lawyer-user-1" }) },
}));

import { setMeetingDetailsAction } from "@/application/actions/booking-consultation.actions";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  state.written = 0;
});

describe("setMeetingDetailsAction", () => {
  it("returns code INVALID_MEETING_URL with the unchanged English error, and writes nothing", async () => {
    const result = await setMeetingDetailsAction({}, form({ bookingId: "b1", meetingUrl: "javascript:alert(1)" }));
    expect(result).toEqual({
      error: "The meeting link must be a valid https:// address.",
      code: "INVALID_MEETING_URL",
    });
    expect(state.written).toBe(0);
  });

  it("does not tag unrelated errors with the meeting-link code", async () => {
    const result = await setMeetingDetailsAction({}, form({ bookingId: "missing", meetingUrl: "javascript:alert(1)" }));
    expect(result.error).toBeTruthy();
    expect(result.code).not.toBe("INVALID_MEETING_URL");
  });
});
