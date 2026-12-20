import { describe, expect, it, vi } from "vitest";

import {
  START_LEAD_MINUTES,
  advanceConsultationUseCase,
  cancelBookingUseCase,
  setMeetingDetailsUseCase,
  type CancelBookingDeps,
  type ConsultationDeps,
} from "@/application/use-cases/bookings/booking-consultation";
import type { Booking } from "@/domain/entities/booking";
import { AuditAction, BookingStatus, NotificationType, UserRole } from "@/domain/enums";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/domain/errors/domain-error";

const LAWYER = { userId: "lawyer-user-1", role: UserRole.LAWYER } as never;
const OTHER_LAWYER = { userId: "lawyer-user-2", role: UserRole.LAWYER } as never;
const CLIENT = { userId: "client-1", role: UserRole.CLIENT } as never;
const START = new Date("2026-11-01T10:00:00Z");

function make(status: BookingStatus) {
  let booking: Booking = {
    id: "b1", bookingNumber: "BK-1", clientUserId: "client-1", lawyerProfileId: "lp-1", offeringId: "o1", practiceAreaId: null,
    status, issueSummary: "x".repeat(30), scheduledStartAt: START, scheduledEndAt: new Date(START.getTime() + 3_600_000),
    acceptedAt: null, declinedAt: null, declineReason: null, completedAt: null, cancelledAt: null, cancellationReason: null,
    cancelledByUserId: null, createdAt: new Date(0), updatedAt: new Date(0), meetingUrl: null, meetingInstructions: null,
  };
  const history: unknown[] = [];
  const notifications: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const repo = {
    findById: async (id: string) => (id === "b1" ? booking : null),
    updateStatus: vi.fn(async (_id: string, s: BookingStatus) => (booking = { ...booking, status: s })),
    complete: vi.fn(async () => (booking = { ...booking, status: BookingStatus.COMPLETED, completedAt: new Date() })),
    setMeetingDetails: vi.fn(async (_id: string, d: { meetingUrl: string | null; meetingInstructions: string | null }) => (booking = { ...booking, ...d })),
    cancel: vi.fn(async (_id: string, input: { cancellationReason: string; cancelledByUserId: string }) => (booking = { ...booking, status: BookingStatus.CANCELLED, cancellationReason: input.cancellationReason, cancelledByUserId: input.cancelledByUserId })),
    recordStatusChange: vi.fn(async (h: unknown) => { history.push(h); }),
  };
  const lawyerProfileRepository = {
    findByUserId: async (u: string) => (u === "lawyer-user-1" ? ({ id: "lp-1", userId: u } as never) : u === "lawyer-user-2" ? ({ id: "lp-2", userId: u } as never) : null),
    findById: async (id: string) => (id === "lp-1" ? ({ id: "lp-1", userId: "lawyer-user-1" } as never) : null),
  };
  const deps: ConsultationDeps & CancelBookingDeps = {
    bookingRepository: repo,
    lawyerProfileRepository,
    unitOfWork: {
      runInTransaction: async (work) =>
        work({
          bookingRepository: repo,
          lawyerProfileRepository,
          notificationRepository: { create: async (n: Record<string, unknown>) => { notifications.push(n); return {} as never; } },
          auditLogRepository: { create: async (a: Record<string, unknown>) => { audits.push(a); return {} as never; } },
        } as never),
    },
  };
  return { deps, repo, history, notifications, audits, current: () => booking, set: (s: BookingStatus) => { booking = { ...booking, status: s }; } };
}

const SOON = new Date(START.getTime() - 5 * 60_000);
const EARLY = new Date(START.getTime() - (START_LEAD_MINUTES + 1) * 60_000);

describe("advanceConsultationUseCase", () => {
  it("START moves a confirmed consultation to IN_PROGRESS and records history + audit", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const out = await advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "START" }, t.deps, SOON);
    expect(out.status).toBe(BookingStatus.IN_PROGRESS);
    expect(t.history).toEqual([{ bookingId: "b1", fromStatus: BookingStatus.CONFIRMED, toStatus: BookingStatus.IN_PROGRESS, changedByUserId: "lawyer-user-1" }]);
    expect(t.audits[0]).toMatchObject({ action: AuditAction.UPDATE, entityId: "b1" });
    expect(t.notifications).toHaveLength(0);
  });

  it("START is refused before the opening window and after any other status", async () => {
    const t = make(BookingStatus.CONFIRMED);
    await expect(advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "START" }, t.deps, EARLY)).rejects.toBeInstanceOf(ConflictError);
    expect(t.current().status).toBe(BookingStatus.CONFIRMED);
    for (const s of [BookingStatus.PENDING_PAYMENT, BookingStatus.PENDING_ACCEPTANCE, BookingStatus.IN_PROGRESS, BookingStatus.COMPLETED, BookingStatus.CANCELLED]) {
      const x = make(s);
      await expect(advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "START" }, x.deps, SOON)).rejects.toBeInstanceOf(ConflictError);
    }
  });

  it("COMPLETE finishes an in-progress consultation and asks the client for a review", async () => {
    const t = make(BookingStatus.IN_PROGRESS);
    const out = await advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "COMPLETE" }, t.deps, SOON);
    expect(out.status).toBe(BookingStatus.COMPLETED);
    expect(out.completedAt).toBeInstanceOf(Date);
    expect(t.notifications).toEqual([
      expect.objectContaining({ userId: "client-1", type: NotificationType.REVIEW_REQUESTED, metadata: { bookingId: "b1", bookingNumber: "BK-1" } }),
    ]);
  });

  it.each([BookingStatus.CONFIRMED, BookingStatus.PENDING_ACCEPTANCE, BookingStatus.PENDING_PAYMENT, BookingStatus.COMPLETED])(
    "COMPLETE is refused from %s (an unpaid or unstarted booking can never be completed)",
    async (s) => {
      const t = make(s);
      await expect(advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "COMPLETE" }, t.deps, SOON)).rejects.toBeInstanceOf(ConflictError);
      expect(t.repo.complete).not.toHaveBeenCalled();
    },
  );

  it("only the assigned lawyer: others get NotFound, a client is Forbidden", async () => {
    const t = make(BookingStatus.CONFIRMED);
    await expect(advanceConsultationUseCase(OTHER_LAWYER, { bookingId: "b1", action: "START" }, t.deps, SOON)).rejects.toBeInstanceOf(NotFoundError);
    await expect(advanceConsultationUseCase(CLIENT, { bookingId: "b1", action: "START" }, t.deps, SOON)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(advanceConsultationUseCase(LAWYER, { bookingId: "nope", action: "START" }, t.deps, SOON)).rejects.toBeInstanceOf(NotFoundError);
    expect(t.repo.updateStatus).not.toHaveBeenCalled();
  });

  it("a status change between the read and the transaction wins (no stale transition)", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const racing: ConsultationDeps = {
      ...t.deps,
      unitOfWork: { runInTransaction: async (work) => { t.set(BookingStatus.CANCELLED); return t.deps.unitOfWork.runInTransaction(work); } },
    };
    await expect(advanceConsultationUseCase(LAWYER, { bookingId: "b1", action: "START" }, racing, SOON)).rejects.toBeInstanceOf(ConflictError);
    expect(t.current().status).toBe(BookingStatus.CANCELLED);
  });
});

describe("setMeetingDetailsUseCase", () => {
  it("saves an https link and trimmed instructions for the assigned lawyer", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const out = await setMeetingDetailsUseCase(LAWYER, { bookingId: "b1", meetingUrl: " https://meet.example.test/room ", meetingInstructions: "  Камераа асаана уу  " }, t.deps);
    expect(out.meetingUrl).toBe("https://meet.example.test/room");
    expect(out.meetingInstructions).toBe("Камераа асаана уу");
    expect(t.audits).toHaveLength(1);
  });

  it("empty values clear both fields", async () => {
    const t = make(BookingStatus.IN_PROGRESS);
    await setMeetingDetailsUseCase(LAWYER, { bookingId: "b1", meetingUrl: "https://a.example.test/", meetingInstructions: "x" }, t.deps);
    const out = await setMeetingDetailsUseCase(LAWYER, { bookingId: "b1", meetingUrl: "", meetingInstructions: "" }, t.deps);
    expect([out.meetingUrl, out.meetingInstructions]).toEqual([null, null]);
  });

  it.each(["javascript:alert(1)", "http://insecure.example.test", "not a url", "ftp://x.example.test"])("rejects the link %j", async (url) => {
    const t = make(BookingStatus.CONFIRMED);
    await expect(setMeetingDetailsUseCase(LAWYER, { bookingId: "b1", meetingUrl: url }, t.deps)).rejects.toBeInstanceOf(ValidationError);
    expect(t.repo.setMeetingDetails).not.toHaveBeenCalled();
  });

  it.each([BookingStatus.PENDING_PAYMENT, BookingStatus.PENDING_ACCEPTANCE, BookingStatus.COMPLETED, BookingStatus.CANCELLED])(
    "is refused while the booking is %s",
    async (s) => {
      const t = make(s);
      await expect(setMeetingDetailsUseCase(LAWYER, { bookingId: "b1", meetingUrl: "https://a.example.test/" }, t.deps)).rejects.toBeInstanceOf(ConflictError);
    },
  );

  it("another lawyer or a client cannot set it", async () => {
    const t = make(BookingStatus.CONFIRMED);
    await expect(setMeetingDetailsUseCase(OTHER_LAWYER, { bookingId: "b1", meetingUrl: "https://a.example.test/" }, t.deps)).rejects.toBeInstanceOf(NotFoundError);
    await expect(setMeetingDetailsUseCase(CLIENT, { bookingId: "b1", meetingUrl: "https://a.example.test/" }, t.deps)).rejects.toBeInstanceOf(ForbiddenError);
    expect(t.repo.setMeetingDetails).not.toHaveBeenCalled();
  });
});

describe("cancelBookingUseCase", () => {
  it.each([BookingStatus.PENDING_PAYMENT, BookingStatus.PENDING_ACCEPTANCE, BookingStatus.CONFIRMED])(
    "the client can cancel their own booking from %s and the lawyer is notified",
    async (s) => {
      const t = make(s);
      const out = await cancelBookingUseCase(CLIENT, { bookingId: "b1", reason: "Changed my mind" }, t.deps);
      expect(out.status).toBe(BookingStatus.CANCELLED);
      expect(out.cancellationReason).toBe("Changed my mind");
      expect(out.cancelledByUserId).toBe("client-1");
      expect(t.history).toEqual([
        { bookingId: "b1", fromStatus: s, toStatus: BookingStatus.CANCELLED, changedByUserId: "client-1", reason: "Changed my mind" },
      ]);
      expect(t.notifications).toEqual([
        expect.objectContaining({ userId: "lawyer-user-1", type: NotificationType.BOOKING_CANCELLED }),
      ]);
      expect(t.audits[0]).toMatchObject({ action: AuditAction.UPDATE, entityId: "b1" });
    },
  );

  it("the assigned lawyer can cancel a CONFIRMED booking and the client is notified", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const out = await cancelBookingUseCase(LAWYER, { bookingId: "b1", reason: "Scheduling conflict" }, t.deps);
    expect(out.status).toBe(BookingStatus.CANCELLED);
    expect(t.notifications).toEqual([
      expect.objectContaining({ userId: "client-1", type: NotificationType.BOOKING_CANCELLED }),
    ]);
  });

  it.each([BookingStatus.IN_PROGRESS, BookingStatus.COMPLETED, BookingStatus.CANCELLED])(
    "is refused once the booking is %s",
    async (s) => {
      const t = make(s);
      await expect(cancelBookingUseCase(CLIENT, { bookingId: "b1", reason: "Too late now" }, t.deps)).rejects.toBeInstanceOf(ConflictError);
      expect(t.repo.cancel).not.toHaveBeenCalled();
    },
  );

  it("requires a real reason, not blank or whitespace-only", async () => {
    const t = make(BookingStatus.CONFIRMED);
    await expect(cancelBookingUseCase(CLIENT, { bookingId: "b1", reason: "  " }, t.deps)).rejects.toBeInstanceOf(ValidationError);
    await expect(cancelBookingUseCase(CLIENT, { bookingId: "b1", reason: "ok" }, t.deps)).rejects.toBeInstanceOf(ValidationError);
    expect(t.repo.cancel).not.toHaveBeenCalled();
  });

  it("someone else's booking looks exactly like a missing one — no existence leak", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const otherClient = { userId: "client-2", role: UserRole.CLIENT } as never;
    await expect(cancelBookingUseCase(otherClient, { bookingId: "b1", reason: "Not mine" }, t.deps)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancelBookingUseCase(OTHER_LAWYER, { bookingId: "b1", reason: "Not mine" }, t.deps)).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancelBookingUseCase(CLIENT, { bookingId: "nope", reason: "Not mine" }, t.deps)).rejects.toBeInstanceOf(NotFoundError);
    expect(t.repo.cancel).not.toHaveBeenCalled();
  });

  it("an admin or any other role cannot cancel a booking at all", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const admin = { userId: "admin-1", role: UserRole.ADMIN } as never;
    await expect(cancelBookingUseCase(admin, { bookingId: "b1", reason: "Admin override" }, t.deps)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a status change between the read and the transaction wins (no stale cancellation)", async () => {
    const t = make(BookingStatus.CONFIRMED);
    const racing: CancelBookingDeps = {
      ...t.deps,
      unitOfWork: { runInTransaction: async (work) => { t.set(BookingStatus.IN_PROGRESS); return t.deps.unitOfWork.runInTransaction(work); } },
    };
    await expect(cancelBookingUseCase(CLIENT, { bookingId: "b1", reason: "Too slow" }, racing)).rejects.toBeInstanceOf(ConflictError);
    expect(t.current().status).toBe(BookingStatus.IN_PROGRESS);
  });
});
