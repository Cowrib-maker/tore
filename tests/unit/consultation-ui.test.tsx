import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/application/actions/booking-consultation.actions", () => ({
  advanceConsultationAction: vi.fn(),
  setMeetingDetailsAction: vi.fn(),
}));
vi.mock("@/application/actions/booking-messages.actions", () => ({ sendBookingMessageAction: vi.fn() }));
vi.mock("@/application/actions/notification.actions", () => ({
  markAllNotificationsReadAction: vi.fn(),
  markNotificationReadAction: vi.fn(),
}));

import { BookingConversationView } from "@/components/marketplace/booking-conversation-view";
import { ConsultationControls } from "@/components/marketplace/consultation-controls";
import { NotificationList } from "@/components/marketplace/notification-list";
import type { Booking } from "@/domain/entities/booking";
import { BookingStatus, NotificationType } from "@/domain/enums";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";
import { localizeNotification } from "@/lib/localize-notification";

const copy = marketplaceMn.bookingMessages;

const booking = (over: Partial<Booking> = {}): Booking => ({
  id: "b1", bookingNumber: "BK-1", clientUserId: "c1", lawyerProfileId: "lp", offeringId: "o", practiceAreaId: null,
  status: BookingStatus.CONFIRMED, issueSummary: "x".repeat(30), scheduledStartAt: new Date("2026-11-01T01:00:00Z"),
  scheduledEndAt: new Date("2026-11-01T02:00:00Z"), acceptedAt: null, declinedAt: null, declineReason: null, completedAt: null,
  cancelledAt: null, cancellationReason: null, cancelledByUserId: null, createdAt: new Date(0), updatedAt: new Date(0), ...over,
});

const controls = (b: Booking) => renderToStaticMarkup(createElement(ConsultationControls, { booking: b, copy, saving: "..." }));

describe("ConsultationControls (lawyer)", () => {
  it("CONFIRMED: meeting form + Start button, prefilled with saved details", () => {
    const html = controls(booking({ meetingUrl: "https://meet.example.test/r", meetingInstructions: "Камер" }));
    expect(html).toContain(copy.startConsultation);
    expect(html).not.toContain(copy.completeConsultation);
    expect(html).toContain('value="START"');
    expect(html).toContain("https://meet.example.test/r");
    expect(html).toContain('name="bookingId"');
  });

  it("IN_PROGRESS: Complete button instead of Start", () => {
    const html = controls(booking({ status: BookingStatus.IN_PROGRESS }));
    expect(html).toContain(copy.completeConsultation);
    expect(html).toContain('value="COMPLETE"');
  });

  it.each([BookingStatus.PENDING_PAYMENT, BookingStatus.PENDING_ACCEPTANCE, BookingStatus.COMPLETED, BookingStatus.CANCELLED])(
    "%s: no controls at all",
    (status) => {
      expect(controls(booking({ status }))).toBe("");
    },
  );
});

describe("meeting details in the conversation", () => {
  const view = (b: Booking, participant: "CLIENT" | "LAWYER") =>
    renderToStaticMarkup(
      createElement(BookingConversationView, {
        conversation: { booking: b, participant, messages: [], canSend: true },
        currentUserId: "c1", counterpartName: "Б", locale: "mn", copy, utcLabel: "UTC+8",
      }),
    );

  it("both parties see the join link (opened safely) and instructions once the lawyer set them", () => {
    const b = booking({ meetingUrl: "https://meet.example.test/r", meetingInstructions: "Камераа асаана уу" });
    for (const who of ["CLIENT", "LAWYER"] as const) {
      const html = view(b, who);
      expect(html).toContain('href="https://meet.example.test/r"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain("Камераа асаана уу");
    }
  });

  it("the client is told nothing was added yet while the consultation is active; nothing is invented", () => {
    expect(view(booking(), "CLIENT")).toContain(copy.meetingNotSet);
    expect(view(booking(), "LAWYER")).not.toContain(copy.meetingNotSet);
    expect(view(booking({ status: BookingStatus.COMPLETED }), "CLIENT")).not.toContain(copy.meetingNotSet);
    expect(view(booking(), "CLIENT")).not.toContain("href=");
  });
});

describe("review-requested notification", () => {
  const note = (over: Record<string, unknown> = {}) => ({
    id: "n1", userId: "u", type: NotificationType.REVIEW_REQUESTED, title: "How was your consultation?", body: "x",
    metadata: { bookingId: "b1", bookingNumber: "BK-1" }, readAt: null, createdAt: new Date("2026-10-30T01:00:00Z"), ...over,
  });

  it("is localized and links the client to the booking page where the review form is", () => {
    expect(localizeNotification(note() as never, marketplaceMn.notifications.messages).body).toBe("BK-1 зөвлөгөө дууслаа. Сэтгэгдлээ үлдээнэ үү.");
    const html = renderToStaticMarkup(
      createElement(NotificationList, {
        notifications: [note()] as never,
        copy: { ...marketplaceMn.notifications, saving: "s", updating: "u", utc: "UTC+8" } as never,
        locale: "mn",
        conversation: { basePath: "/client/bookings", openLabel: "Мессеж", reviewLabel: copy.leaveReview },
      }),
    );
    expect(html).toContain('href="/client/bookings/b1"');
    expect(html).toContain(copy.leaveReview);
  });
});
