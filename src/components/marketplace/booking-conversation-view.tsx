import { BookingMessageForm } from "@/components/marketplace/booking-message-form";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import type { BookingConversation } from "@/application/use-cases/bookings/booking-messages";
import type { MarketplaceDictionary } from "@/i18n/marketplace-types";
import type { Locale } from "@/i18n/config";
import { formatBookingStatus, formatDateTimeUlaanbaatar } from "@/lib/format-labels";
import { cn } from "@/lib/utils";

/**
 * One booking, both sides: summary, persisted messages and (while the
 * consultation is live) the send form. Used by the client and lawyer pages.
 */
export function BookingConversationView({
  conversation,
  currentUserId,
  counterpartName,
  locale,
  copy,
  utcLabel,
}: {
  conversation: BookingConversation;
  currentUserId: string;
  /** Display name of the other party (lawyer for a client, client for a lawyer). */
  counterpartName: string;
  locale: Locale;
  copy: MarketplaceDictionary["bookingMessages"];
  utcLabel: string;
}) {
  const { booking, participant, messages, canSend } = conversation;
  const counterpartLabel = participant === "CLIENT" ? copy.lawyerLabel : copy.clientLabel;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{booking.bookingNumber}</CardTitle>
            <Badge variant="outline">{formatBookingStatus(booking.status, locale)}</Badge>
          </div>
          <CardDescription className="break-words">
            {counterpartLabel}: {counterpartName} · {copy.timeLabel}:{" "}
            {formatDateTimeUlaanbaatar(booking.scheduledStartAt, locale)} {utcLabel}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-xs font-medium text-muted-foreground">{copy.issueLabel}</p>
          <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
            {booking.issueSummary}
          </p>
          {booking.meetingUrl || booking.meetingInstructions ? (
            <div className="mt-3 space-y-1 rounded-md border px-3 py-2">
              <p className="text-xs font-medium text-muted-foreground">{copy.meetingHeading}</p>
              {booking.meetingUrl ? (
                <a
                  href={booking.meetingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all text-sm underline underline-offset-4"
                >
                  {copy.joinMeeting}
                </a>
              ) : null}
              {booking.meetingInstructions ? (
                <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                  {booking.meetingInstructions}
                </p>
              ) : null}
            </div>
          ) : participant === "CLIENT" &&
            (booking.status === "CONFIRMED" || booking.status === "IN_PROGRESS") ? (
            <p className="mt-3 text-sm text-muted-foreground">{copy.meetingNotSet}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{copy.heading}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">{copy.empty}</p>
          ) : (
            <ol className="space-y-3" aria-live="polite">
              {messages.map((message) => {
                const mine = message.senderUserId === currentUserId;
                return (
                  <li
                    key={message.id}
                    className={cn("flex flex-col", mine ? "items-end" : "items-start")}
                  >
                    <div
                      className={cn(
                        "max-w-[85%] rounded-lg px-3 py-2 text-sm",
                        mine
                          ? "bg-brand text-brand-foreground"
                          : "bg-muted text-foreground",
                      )}
                    >
                      <p className="whitespace-pre-wrap break-words">{message.body}</p>
                    </div>
                    <span className="mt-1 text-[11px] text-muted-foreground">
                      {mine ? copy.youLabel : counterpartName} ·{" "}
                      {formatDateTimeUlaanbaatar(message.createdAt, locale)}
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
          {canSend ? (
            <BookingMessageForm bookingId={booking.id} copy={copy} />
          ) : (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              {copy.closed}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
