import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

/**
 * Phase 4F defect: the Mongolian UI showed two English errors — the
 * registration rate limit and the invalid meeting link. The actions' `code`
 * and `error` fields (the API contract) are unchanged; the UI now picks the
 * locale copy from the machine-readable code.
 */
const hooks = vi.hoisted(() => ({ states: new Map<unknown, Record<string, unknown>>() }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useActionState: (action: unknown, initial: unknown) => [hooks.states.get(action) ?? initial, vi.fn(), false],
  };
});
vi.mock("@/application/actions/booking-consultation.actions", () => ({
  advanceConsultationAction: vi.fn(),
  setMeetingDetailsAction: vi.fn(),
}));

import {
  advanceConsultationAction,
  setMeetingDetailsAction,
} from "@/application/actions/booking-consultation.actions";
import {
  AUTH_ACTION_CODE,
  BOOKING_ACTION_CODE,
  type ActionState,
} from "@/application/common/action-state";
import { rateLimitExceeded } from "@/application/common/rate-limit-action";
import {
  InvalidMeetingUrlError,
  setMeetingDetailsUseCase,
} from "@/application/use-cases/bookings/booking-consultation";
import { registrationErrorText } from "@/components/auth/registration-error-text";
import { ConsultationControls } from "@/components/marketplace/consultation-controls";
import type { Booking } from "@/domain/entities/booking";
import { BookingStatus, UserRole } from "@/domain/enums";
import { ValidationError } from "@/domain/errors/domain-error";
import { en } from "@/i18n/dictionaries/en";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";
import { mn } from "@/i18n/dictionaries/mn";

const MEETING_MESSAGE = "The meeting link must be a valid https:// address.";

describe("registration rate limit", () => {
  it("keeps the action contract: same code and English error, plus the retry seconds", () => {
    const state = rateLimitExceeded(42, "attempts");
    expect(state.code).toBe(AUTH_ACTION_CODE.RATE_LIMITED);
    expect(state.code).toBe("RATE_LIMITED");
    expect(state.error).toBe("Too many attempts. Try again in 42 seconds.");
    expect(state.retryAfterSeconds).toBe(42);
    expect(rateLimitExceeded(5).error).toBe("Too many requests. Try again in 5 seconds.");
  });

  it("is shown in Mongolian, with the wait time, in the Mongolian registration form", () => {
    const text = registrationErrorText(rateLimitExceeded(42, "attempts"), mn.auth);
    expect(text).toBe("Хэт олон удаа оролдсон байна. 42 секундын дараа дахин оролдоно уу.");
    expect(text).not.toMatch(/Too many/);
  });

  it("follows the UI locale (English form shows English copy)", () => {
    expect(registrationErrorText(rateLimitExceeded(7, "attempts"), en.auth)).toBe(
      "Too many attempts. Try again in 7 seconds.",
    );
  });

  it("falls back to the generic localized copy when no wait time is present", () => {
    const state: ActionState = { code: AUTH_ACTION_CODE.RATE_LIMITED, error: "Too many attempts." };
    expect(registrationErrorText(state, mn.auth)).toBe(mn.auth.verifyRateLimited);
  });

  it("leaves every other error unchanged", () => {
    expect(registrationErrorText({ error: "Email already registered." }, mn.auth)).toBe("Email already registered.");
    expect(registrationErrorText({ success: true }, mn.auth)).toBeUndefined();
  });

  it("has the copy in every locale dictionary", async () => {
    const { ko } = await import("@/i18n/dictionaries/ko");
    const { zh } = await import("@/i18n/dictionaries/zh");
    for (const dict of [mn, en, ko, zh]) expect(dict.auth.registerRateLimited).toContain("{seconds}");
  });
});

describe("invalid meeting link", () => {
  it("is still a VALIDATION_ERROR with the same message (contract unchanged)", () => {
    const error = new InvalidMeetingUrlError();
    expect(error).toBeInstanceOf(ValidationError);
    expect(error.code).toBe(new ValidationError("x").code);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.message).toBe(MEETING_MESSAGE);
  });

  it.each(["javascript:alert(1)", "http://meet.example.test/r", "not a url"])(
    "setMeetingDetailsUseCase rejects %s with InvalidMeetingUrlError",
    async (meetingUrl) => {
      const booking = { id: "b1", lawyerProfileId: "lp-1", status: BookingStatus.CONFIRMED };
      const deps = {
        lawyerProfileRepository: { findByUserId: async () => ({ id: "lp-1" }) },
        bookingRepository: { findById: async () => booking },
        unitOfWork: { runInTransaction: async () => { throw new Error("must not write"); } },
      };
      await expect(
        setMeetingDetailsUseCase(
          { userId: "lawyer-1", role: UserRole.LAWYER } as never,
          { bookingId: "b1", meetingUrl },
          deps as never,
        ),
      ).rejects.toBeInstanceOf(InvalidMeetingUrlError);
    },
  );

  const booking = (over: Partial<Booking> = {}): Booking => ({
    id: "b1", bookingNumber: "BK-1", clientUserId: "c1", lawyerProfileId: "lp", offeringId: "o", practiceAreaId: null,
    status: BookingStatus.CONFIRMED, issueSummary: "x".repeat(30), scheduledStartAt: new Date("2026-11-01T01:00:00Z"),
    scheduledEndAt: new Date("2026-11-01T02:00:00Z"), acceptedAt: null, declinedAt: null, declineReason: null, completedAt: null,
    cancelledAt: null, cancellationReason: null, cancelledByUserId: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
  });
  const render = () =>
    renderToStaticMarkup(
      createElement(ConsultationControls, { booking: booking(), copy: marketplaceMn.bookingMessages, saving: "..." }),
    );

  it("ConsultationControls shows the Mongolian copy for code INVALID_MEETING_URL", () => {
    hooks.states.clear();
    hooks.states.set(setMeetingDetailsAction, {
      error: MEETING_MESSAGE,
      code: BOOKING_ACTION_CODE.INVALID_MEETING_URL,
    });
    const html = render();
    expect(html).toContain("Уулзалтын холбоос https:// -ээр эхэлсэн хүчинтэй хаяг байх ёстой.");
    expect(html).not.toContain(MEETING_MESSAGE);
  });

  it("ConsultationControls still shows other meeting errors as returned", () => {
    hooks.states.clear();
    hooks.states.set(setMeetingDetailsAction, { error: "Instructions must be at most 2000 characters.", code: "VALIDATION_ERROR" });
    hooks.states.set(advanceConsultationAction, {});
    const html = render();
    expect(html).toContain("Instructions must be at most 2000 characters.");
    expect(html).not.toContain(marketplaceMn.bookingMessages.meetingUrlInvalid);
  });
});
