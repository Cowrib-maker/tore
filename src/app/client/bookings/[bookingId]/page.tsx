import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getSessionUser } from "@/application/common/session";
import { requireActor } from "@/application/common/require-actor";
import { getBookingConversationUseCase } from "@/application/use-cases/bookings/booking-messages";
import { BookingConversationView } from "@/components/marketplace/booking-conversation-view";
import { CancelBookingForm } from "@/components/marketplace/cancel-booking-form";
import { ReviewForm } from "@/components/marketplace/review-form";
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
  reviewRepository,
  userRepository,
} from "@/infrastructure/repositories";

export default async function ClientBookingConversationPage({
  params,
}: {
  params: Promise<{ bookingId: string }>;
}) {
  const { bookingId } = await params;
  const session = await getSessionUser();
  if (!session?.user) redirect("/login");
  if (session.user.role !== UserRole.CLIENT) {
    redirect(getDashboardPath(session.user.role as UserRole));
  }

  const [actor, i18n] = await Promise.all([
    requireActor(UserRole.CLIENT),
    getShellI18n("client"),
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

  const lawyer = await lawyerProfileRepository.findById(
    conversation.booking.lawyerProfileId,
  );
  const lawyerUser = lawyer ? await userRepository.findById(lawyer.userId) : null;
  const lawyerName = lawyerUser?.name ?? lawyer?.headline ?? m.bookingMessages.lawyerLabel;

  const reviewed =
    conversation.booking.status === BookingStatus.COMPLETED
      ? Boolean(await reviewRepository.findByBookingId(conversation.booking.id))
      : null;

  return (
    <>
      <DashboardPageHeading>{conversation.booking.bookingNumber}</DashboardPageHeading>
      <p className="mb-4 text-sm">
        <Link href="/client/bookings" className="underline underline-offset-4">
          {m.bookingMessages.backToList}
        </Link>
      </p>
      <BookingConversationView
        conversation={conversation}
        currentUserId={actor.userId}
        counterpartName={lawyerName}
        locale={i18n.locale}
        copy={m.bookingMessages}
        utcLabel={m.common.utc}
      />
      {conversation.booking.status === BookingStatus.PENDING_ACCEPTANCE ||
      conversation.booking.status === BookingStatus.CONFIRMED ? (
        <div className="mt-4">
          <CancelBookingForm
            bookingId={conversation.booking.id}
            copy={m.bookingMessages}
            saving={m.common.saving}
          />
        </div>
      ) : null}
      {reviewed === null ? null : (
        <div className="mt-4 rounded-md border border-brand/12 p-3">
          {reviewed ? (
            <p className="text-sm text-muted-foreground">{m.review.alreadyReviewed}</p>
          ) : (
            <>
              <p className="mb-2 text-sm font-medium">{m.review.prompt}</p>
              <ReviewForm bookingId={conversation.booking.id} copy={m.review} />
            </>
          )}
        </div>
      )}
    </>
  );
}
