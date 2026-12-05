import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/application/actions/booking-messages.actions", () => ({
  sendBookingMessageAction: vi.fn(),
}));

import { BookingConversationView } from "@/components/marketplace/booking-conversation-view";
import type { BookingConversation } from "@/application/use-cases/bookings/booking-messages";
import { BookingStatus } from "@/domain/enums";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";

const copy = marketplaceMn.bookingMessages;

function conversation(over: Partial<BookingConversation> = {}): BookingConversation {
  return {
    participant: "CLIENT",
    canSend: true,
    messages: [],
    booking: {
      id: "b1", bookingNumber: "BK-1", clientUserId: "c1", lawyerProfileId: "lp", offeringId: "o", practiceAreaId: null,
      status: BookingStatus.CONFIRMED, issueSummary: "Гэрлэлт цуцлуулах асуудал ".repeat(3),
      scheduledStartAt: new Date("2026-11-01T01:00:00Z"), scheduledEndAt: new Date("2026-11-01T02:00:00Z"),
      acceptedAt: null, declinedAt: null, declineReason: null, completedAt: null, cancelledAt: null,
      cancellationReason: null, cancelledByUserId: null, createdAt: new Date(0), updatedAt: new Date(0),
    },
    ...over,
  };
}

const render = (c: BookingConversation) =>
  renderToStaticMarkup(
    createElement(BookingConversationView, {
      conversation: c, currentUserId: "c1", counterpartName: "Б. Төрболд", locale: "mn", copy, utcLabel: "UTC+8",
    }),
  );

describe("BookingConversationView", () => {
  it("empty state invites the first message and shows the send form", () => {
    const html = render(conversation());
    expect(html).toContain(copy.empty);
    expect(html).toContain("<textarea");
    expect(html).toContain(copy.send);
    expect(html).toContain("Б. Төрболд");
  });

  it("shows persisted messages with sender attribution and escapes their text", () => {
    const html = render(
      conversation({
        messages: [
          { id: "m1", threadId: "t", senderUserId: "c1", body: "Миний мессеж <script>alert(1)</script>", readAt: null, deletedAt: null, createdAt: new Date("2026-10-30T01:00:00Z") },
          { id: "m2", threadId: "t", senderUserId: "lawyer", body: "Өмгөөлөгчийн хариу", readAt: null, deletedAt: null, createdAt: new Date("2026-10-30T02:00:00Z") },
        ],
      }),
    );
    expect(html).toContain("Өмгөөлөгчийн хариу");
    expect(html).toContain(copy.youLabel);
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
  });

  it("a closed consultation shows the closed note and no form", () => {
    const html = render(conversation({ canSend: false }));
    expect(html).toContain(copy.closed);
    expect(html).not.toContain("<textarea");
  });
});
