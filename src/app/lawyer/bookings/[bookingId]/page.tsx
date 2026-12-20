import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getSessionUser } from "@/application/common/session";
import { requireActor } from "@/application/common/require-actor";
import { getBookingConversationUseCase } from "@/application/use-cases/bookings/booking-messages";
import { BookingConversationView } from "@/components/marketplace/booking-conversation-view";
import { CancelBookingForm } from "@/components/marketplace/cancel-booking-form";
import { LawyerBookingActions } from "@/components/marketplace/lawyer-booking-actions";
import { ConsultationControls } from "@/components/marketplace/consultation-controls";
import { DashboardPageHeading } from "@/components/layout/dashboard-shell";
import { BookingStatus, UserRole } from "@/domain/enums";
import { NotFoundError } from "@/domain/errors/domain-error";
import { getDashboardPath } from "@/domain/services/rbac";
import { getShellI18n } from "@/i18n/dashboard-shell-i18n";
import {
  bookingRepository,
  lawyerProfileRepository,
  messageRepository,
  messageThreadRepository,
  notificationRepository,
  userRepository,
} from "@/infrastructure/repositories";

export default async function LawyerBookingConversationPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;
  const session = await getSessionUser();
  if (!session?.user) redirect("/login");
  if (session.user.role !== UserRole.LAWYER) {
    redirect(getDashboardPath(session.user.role as UserRole));
  }

  const [actor, i18n] = await Promise.all([
    requireActor(UserRole.LAWYER),
    getShellI18n("lawyer"),
  ]);
  const m = i18n.dict.marketplace;

  let conversation;
  try {
    conversation = await getBookingConversationUseCase(actor, bookingId, {
      bookingRepository,
      lawyerProfileRepository,
      messageRepository,
      messageThreadRepository,
      notificationRepository,
    });
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }

  const client = await userRepository.findById(conversation.booking.clientUserId);
  const clientName = client?.name ?? client?.email ?? m.common.clientFallback;

  return (
    <>
      <DashboardPageHeading>{conversation.booking.bookingNumber}</DashboardPageHeading>
      <p className="mb-4 text-sm">
        <Link href="/lawyer/bookings" className="underline underline-offset-4">
          {m.bookingMessages.backToList}
        </Link>
      </p>
      <div className="mb-4">
        <LawyerBookingActions
          booking={conversation.booking}
          copy={{ ...m.bookingActions, saving: m.common.saving }}
        />
        <ConsultationControls
          booking={conversation.booking}
          copy={m.bookingMessages}
          saving={m.common.saving}
        />
        {conversation.booking.status === BookingStatus.CONFIRMED ? (
          <div className="mt-4">
            <CancelBookingForm
              bookingId={conversation.booking.id}
              copy={m.bookingMessages}
              saving={m.common.saving}
            />
          </div>
        ) : null}
      </div>
      <BookingConversationView
        conversation={conversation}
        currentUserId={actor.userId}
        counterpartName={clientName}
        locale={i18n.locale}
        copy={m.bookingMessages}
        utcLabel={m.common.utc}
      />
    </>
  );
}
