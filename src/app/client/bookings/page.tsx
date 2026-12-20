import Link from "next/link";
import { redirect } from "next/navigation";

import { getSessionUser } from "@/application/common/session";
import { getClientProfileForSession } from "@/application/actions/profile-session.queries";
import { DashboardPageHeading } from "@/components/layout/dashboard-shell";
import { ProfileMissingState } from "@/components/profiles/profile-missing-state";
import { CancelBookingForm } from "@/components/marketplace/cancel-booking-form";
import { ConsultationPaymentCard } from "@/components/marketplace/consultation-payment-card";
import { ReviewForm } from "@/components/marketplace/review-form";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { BookingStatus, UserRole } from "@/domain/enums";
import { getDashboardPath } from "@/domain/services/rbac";
import { getShellI18n } from "@/i18n/dashboard-shell-i18n";
import {
  bookingRepository,
  invoiceRepository,
  lawyerProfileRepository,
  reviewRepository,
} from "@/infrastructure/repositories";
import {
  formatBookingStatus,
  formatDateTimeUlaanbaatar,
} from "@/lib/format-labels";
import { cn } from "@/lib/utils";

function statusVariant(
  status: string,
): "default" | "secondary" | "outline" | "destructive" {
  switch (status) {
    case "CONFIRMED":
      return "default";
    case "PENDING_ACCEPTANCE":
      return "secondary";
    case "PENDING_PAYMENT":
      return "outline";
    case "CANCELLED":
      return "destructive";
    default:
      return "outline";
  }
}

export default async function ClientBookingsPage() {
  const session = await getSessionUser();
  if (!session?.user) redirect("/login");
  if (session.user.role !== UserRole.CLIENT) {
    redirect(getDashboardPath(session.user.role as UserRole));
  }

  const [data, i18n] = await Promise.all([
    getClientProfileForSession(),
    getShellI18n("client"),
  ]);
  if (data.status === "unauthenticated") redirect("/login");

  const m = i18n.dict.marketplace;
  const locale = i18n.locale;
  const pageTitle = i18n.pages.bookings;
  const b = m.clientBookings;

  if (data.status === "profile_missing") {
    return (
      <>
        <DashboardPageHeading>{pageTitle}</DashboardPageHeading>
        <ProfileMissingState
          dashboardHref="/client/dashboard"
          roleLabel="client"
          copy={m.profileMissing}
        />
      </>
    );
  }

  const { items: bookings } = await bookingRepository.findByClientUserId(
    session.user.id,
  );
  const invoices = await Promise.all(
    bookings
      .filter((booking) => booking.status === BookingStatus.PENDING_PAYMENT)
      .map(async (booking) => {
        const invoice = await invoiceRepository.findByBookingId(booking.id);
        return [booking.id, invoice] as const;
      }),
  );
  const invoiceByBookingId = new Map(
    invoices.filter((entry) => entry[1]).map(([id, invoice]) => [id, invoice!]),
  );
  const uniqueLawyerIds = [
    ...new Set(bookings.map((booking) => booking.lawyerProfileId)),
  ];
  const lawyers = await lawyerProfileRepository.findByIds(uniqueLawyerIds);
  const lawyerSlugs = new Map(
    lawyers.map((profile) => [profile.id, profile.slug]),
  );
  const completedBookingIds = bookings
    .filter((booking) => booking.status === BookingStatus.COMPLETED)
    .map((booking) => booking.id);
  const existingReviews = await Promise.all(
    completedBookingIds.map((id) => reviewRepository.findByBookingId(id)),
  );
  const reviewedBookingIds = new Set(
    existingReviews.filter(Boolean).map((review) => review!.bookingId),
  );

  return (
    <>
      <DashboardPageHeading>{pageTitle}</DashboardPageHeading>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{b.intro}</p>
        <Link
          href="/lawyers"
          className={cn(buttonVariants({ size: "sm" }))}
        >
          {m.common.browseLawyers}
        </Link>
      </div>
      <div className="space-y-4">
        {bookings.length === 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>{b.emptyTitle}</CardTitle>
              <CardDescription>{b.emptyBody}</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          bookings.map((booking) => {
            const slug = lawyerSlugs.get(booking.lawyerProfileId);
            return (
              <Card key={booking.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">
                      {booking.bookingNumber}
                    </CardTitle>
                    <Badge variant={statusVariant(booking.status)}>
                      {formatBookingStatus(booking.status, locale)}
                    </Badge>
                  </div>
                  <CardDescription>
                    {formatDateTimeUlaanbaatar(booking.scheduledStartAt, locale)}{" "}
                    {m.common.utc}
                    {slug ? (
                      <>
                        {" · "}
                        <Link
                          href={`/lawyers/${slug}`}
                          className="underline underline-offset-4"
                        >
                          {b.lawyerProfile}
                        </Link>
                      </>
                    ) : null}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  <p className="whitespace-pre-wrap text-sm text-muted-foreground">
                    {booking.issueSummary}
                  </p>
                  {booking.declineReason ? (
                    <p className="text-sm text-destructive">
                      {b.declined} {booking.declineReason}
                    </p>
                  ) : booking.cancellationReason ? (
                    <p className="text-sm text-destructive">
                      {b.cancelled} {booking.cancellationReason}
                    </p>
                  ) : null}
                  {booking.status !== BookingStatus.PENDING_PAYMENT &&
                  booking.status !== BookingStatus.DRAFT ? (
                    <Link
                      href={`/client/bookings/${booking.id}`}
                      className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
                    >
                      {m.bookingMessages.open}
                    </Link>
                  ) : null}
                  {booking.status === BookingStatus.PENDING_PAYMENT
                    ? (() => {
                        const invoice = invoiceByBookingId.get(booking.id);
                        return (
                          <>
                            {invoice ? (
                              <ConsultationPaymentCard
                                invoiceId={invoice.id}
                                amountMnt={invoice.amountMnt}
                                qrImage={invoice.qrImage}
                                shortUrl={invoice.shortUrl}
                              />
                            ) : null}
                            <CancelBookingForm
                              bookingId={booking.id}
                              copy={m.bookingMessages}
                              saving={m.common.saving}
                            />
                          </>
                        );
                      })()
                    : null}
                  {booking.status === BookingStatus.COMPLETED ? (
                    reviewedBookingIds.has(booking.id) ? (
                      <p className="text-sm text-muted-foreground">
                        {m.review.alreadyReviewed}
                      </p>
                    ) : (
                      <div className="rounded-md border border-brand/12 p-3">
                        <p className="mb-2 text-sm font-medium">{m.review.prompt}</p>
                        <ReviewForm bookingId={booking.id} copy={m.review} />
                      </div>
                    )
                  ) : null}
                </CardContent>
              </Card>
            );
          })
        )}
      </div>
    </>
  );
}
