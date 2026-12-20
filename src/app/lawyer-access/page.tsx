import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { logoutAction } from "@/application/actions/auth.actions";
import { requirePageSession } from "@/application/common/session";
import { AuthPageChrome } from "@/components/auth/auth-page-chrome";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { UserRole } from "@/domain/enums";
import { getHomepageProductHref } from "@/domain/services/homepage-routing";
import { getDashboardPath } from "@/domain/services/rbac";
import { getDictionary } from "@/i18n/get-dictionary";
import { getLocale } from "@/i18n/get-locale";

export async function generateMetadata(): Promise<Metadata> {
  const dict = await getDictionary();
  return { title: dict.lawyerAccess.title, robots: { index: false } };
}

/**
 * Where the homepage Lawyer card sends a signed-in citizen. Information only:
 * it grants nothing and writes nothing. Accounts that can already enter the
 * workspace are sent there; `/lawyer/*` keeps its own access checks.
 */
export default async function LawyerAccessPage() {
  const session = await requirePageSession();
  const role = session.user.role as UserRole;
  if (role !== UserRole.CLIENT) {
    redirect(getHomepageProductHref("lawyer", role));
  }

  const [dict, locale] = await Promise.all([getDictionary(), getLocale()]);
  const copy = dict.lawyerAccess;

  return (
    <AuthPageChrome locale={locale} dict={dict}>
      <Card className="mt-16 w-full max-w-lg">
        <CardHeader>
          <CardTitle>
            <h1>{copy.title}</h1>
          </CardTitle>
          <CardDescription>{copy.description}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-5 text-sm leading-relaxed">
          <section className="space-y-1">
            <h2 className="font-semibold">{copy.registerTitle}</h2>
            <p className="text-muted-foreground">{copy.registerBody}</p>
          </section>
          <section className="space-y-1">
            <h2 className="font-semibold">{copy.adminTitle}</h2>
            <p className="text-muted-foreground">{copy.adminBody}</p>
          </section>
          <p className="text-muted-foreground">{copy.noChangeNote}</p>
        </CardContent>
        <CardFooter className="flex flex-wrap gap-3">
          <Link
            href={getDashboardPath(UserRole.CLIENT)}
            className={buttonVariants()}
          >
            {copy.backToDashboard}
          </Link>
          <form action={logoutAction}>
            <Button type="submit" variant="outline">
              {copy.signOut}
            </Button>
          </form>
        </CardFooter>
      </Card>
    </AuthPageChrome>
  );
}
