import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/application/actions/notification.actions", () => ({
  markAllNotificationsReadAction: vi.fn(),
  markNotificationReadAction: vi.fn(),
}));

import { NotificationList } from "@/components/marketplace/notification-list";
import { NotificationType } from "@/domain/enums";
import { marketplaceEn } from "@/i18n/dictionaries/marketplace/en";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";
import { localizeNotification } from "@/lib/localize-notification";

const note = (over: Record<string, unknown> = {}) => ({
  id: "n1", userId: "u", type: NotificationType.MESSAGE_RECEIVED, title: "New message", body: "New message in BK-1.",
  metadata: { bookingId: "b1", bookingNumber: "BK-1" }, readAt: null, createdAt: new Date("2026-10-30T01:00:00Z"), ...over,
});

describe("new-message notification", () => {
  it("is localized from type + metadata", () => {
    expect(localizeNotification(note() as never, marketplaceMn.notifications.messages)).toEqual({
      title: marketplaceMn.notifications.messages.MESSAGE_RECEIVED.title,
      body: "BK-1 захиалгад шинэ мессеж ирлээ.",
    });
    expect(localizeNotification(note() as never, marketplaceEn.notifications.messages).body).toContain("BK-1");
  });

  it("falls back to the stored text when the booking number is missing", () => {
    expect(localizeNotification(note({ metadata: {} }) as never, marketplaceMn.notifications.messages).title).toBe("New message");
  });

  const render = (n: unknown, conversation?: { basePath: string; openLabel: string }) =>
    renderToStaticMarkup(
      createElement(NotificationList, {
        notifications: [n] as never,
        copy: { ...marketplaceMn.notifications, saving: "s", updating: "u", utc: "UTC+8" } as never,
        locale: "mn",
        conversation,
      }),
    );

  it("links to the booking conversation of the role that opened the list", () => {
    expect(render(note(), { basePath: "/lawyer/bookings", openLabel: "Мессеж" })).toContain('href="/lawyer/bookings/b1"');
  });

  it("shows no link without a booking id, for other types, or without a configured base path", () => {
    expect(render(note({ metadata: { bookingNumber: "BK-1" } }), { basePath: "/client/bookings", openLabel: "x" })).not.toContain("href=");
    expect(render(note({ type: NotificationType.PAYMENT_SUCCEEDED }), { basePath: "/client/bookings", openLabel: "x" })).not.toContain("href=");
    expect(render(note())).not.toContain("href=");
  });

  it.each([
    NotificationType.BOOKING_CREATED,
    NotificationType.BOOKING_ACCEPTED,
    NotificationType.BOOKING_DECLINED,
    NotificationType.BOOKING_CANCELLED,
  ])("%s leads to the booking page too", (type) => {
    expect(render(note({ type }), { basePath: "/lawyer/bookings", openLabel: "x" })).toContain('href="/lawyer/bookings/b1"');
  });

  it("encodes the booking id in the link", () => {
    expect(render(note({ metadata: { bookingId: "a/b?c" } }), { basePath: "/client/bookings", openLabel: "x" })).toContain("/client/bookings/a%2Fb%3Fc");
  });
});
