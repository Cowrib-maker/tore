"use client";

import Link from "next/link";
import { useActionState } from "react";

import type { ActionState } from "@/application/common/action-state";
import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/application/actions/notification.actions";
import { Button } from "@/components/ui/button";
import type { Notification } from "@/domain/entities/trust";
import { NotificationType } from "@/domain/enums";
import type { Locale } from "@/i18n/config";
import type { MarketplaceDictionary } from "@/i18n/marketplace-types";
import {
  formatDateTimeUlaanbaatar,
  formatNotificationType,
} from "@/lib/format-labels";
import { localizeNotification } from "@/lib/localize-notification";

const initialState: ActionState = {};

/** Notification types whose destination is the booking's own page. */
const BOOKING_DESTINATION_TYPES: ReadonlySet<NotificationType> = new Set([
  NotificationType.MESSAGE_RECEIVED,
  NotificationType.BOOKING_CREATED,
  NotificationType.BOOKING_ACCEPTED,
  NotificationType.BOOKING_DECLINED,
  NotificationType.BOOKING_CANCELLED,
  NotificationType.REVIEW_REQUESTED,
]);

type NotificationsCopy = MarketplaceDictionary["notifications"] &
  Pick<MarketplaceDictionary["common"], "saving" | "updating" | "utc">;

export function MarkAllNotificationsReadButton({
  copy,
}: {
  copy: Pick<NotificationsCopy, "markAllRead" | "updating">;
}) {
  const [state, formAction, pending] = useActionState(
    markAllNotificationsReadAction,
    initialState,
  );

  return (
    <form action={formAction}>
      {state.error && (
        <p
          id="mark-all-notifications-error"
          role="alert"
          aria-live="assertive"
          className="mb-2 text-sm text-destructive"
        >
          {state.error}
        </p>
      )}
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        {pending ? copy.updating : copy.markAllRead}
      </Button>
    </form>
  );
}

export function NotificationList({
  notifications,
  copy,
  locale,
  conversation,
}: {
  notifications: Notification[];
  copy: NotificationsCopy;
  locale: Locale;
  /** Where a new-message notification leads: the role's booking list path + link label. */
  conversation?: { basePath: string; openLabel: string; reviewLabel?: string };
}) {
  if (notifications.length === 0) {
    return (
      <div className="rounded-xl border border-dashed px-6 py-10 text-center">
        <p className="text-sm font-medium">{copy.emptyTitle}</p>
        <p className="mt-1 text-sm text-muted-foreground">{copy.emptyBody}</p>
      </div>
    );
  }

  return (
    <ul className="space-y-3">
      {notifications.map((note) => {
        const localized = localizeNotification(note, copy.messages);
        const bookingId = note.metadata?.bookingId;
        const href =
          conversation &&
          BOOKING_DESTINATION_TYPES.has(note.type) &&
          typeof bookingId === "string" &&
          bookingId.length > 0
            ? `${conversation.basePath}/${encodeURIComponent(bookingId)}`
            : null;
        const linkLabel =
          note.type === NotificationType.REVIEW_REQUESTED
            ? (conversation?.reviewLabel ?? conversation?.openLabel)
            : conversation?.openLabel;
        return (
          <li
            key={note.id}
            className={
              note.readAt
                ? "rounded-xl border px-4 py-3 opacity-70"
                : "rounded-xl border border-[#0B5CFF]/25 bg-[#E8F0FE] px-4 py-3"
            }
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">{localized.title}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {localized.body}
                </p>
                {href && linkLabel ? (
                  <Link
                    href={href}
                    className="mt-2 inline-block text-sm underline underline-offset-4"
                  >
                    {linkLabel}
                  </Link>
                ) : null}
                <p className="mt-2 text-xs text-muted-foreground">
                  {formatDateTimeUlaanbaatar(note.createdAt, locale)} {copy.utc}
                  {" · "}
                  {formatNotificationType(note.type, locale)}
                </p>
              </div>
              {!note.readAt && (
                <MarkOneReadButton id={note.id} copy={copy} />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function MarkOneReadButton({
  id,
  copy,
}: {
  id: string;
  copy: Pick<NotificationsCopy, "markRead" | "saving">;
}) {
  const [state, formAction, pending] = useActionState(
    markNotificationReadAction,
    initialState,
  );

  return (
    <form action={formAction}>
      <input type="hidden" name="notificationId" value={id} />
      {state.error && (
        <p
          id={`mark-notification-read-error-${id}`}
          role="alert"
          aria-live="assertive"
          className="text-xs text-destructive"
        >
          {state.error}
        </p>
      )}
      <Button type="submit" size="sm" variant="ghost" disabled={pending}>
        {pending ? copy.saving : copy.markRead}
      </Button>
    </form>
  );
}
