import Link from "next/link";
import {
  Bookmark,
  BriefcaseBusiness,
  FolderOpen,
  GraduationCap,
  Home,
  MessagesSquare,
  NotebookPen,
  PenSquare,
  Scale,
  Wallet,
} from "lucide-react";
import type { ReactNode } from "react";

import { BRAND_LOGO_LANDING } from "@/components/brand/tokens";
import { BrandLink } from "@/components/layout/brand-link";
import {
  WorkspaceSideNav,
  type WorkspaceSideNavItem,
} from "@/components/workspace/workspace-side-nav";
import type { Dictionary } from "@/i18n/types";
import { isStudentExamV1Enabled } from "@/lib/feature-flags";
import { cn } from "@/lib/utils";

/**
 * Shared sidebar item list for every Student route that opts into the
 * persistent sidebar (see `sidebar` prop below). "Хуулийн сан" covers
 * the hub + track/lesson/quiz pages, since browsing tracks is that
 * feature; the rest mirror the hub's own honest quick-actions —
 * Тэмдэглэл/Хадгалсан have no backend yet and stay inert.
 */
export function studentSidebarItems(
  active: "home" | "library" | "lawyer-exam",
): WorkspaceSideNavItem[] {
  return [
    { key: "home", icon: Home, label: "Нүүр", href: "/student", active: active === "home" },
    { key: "ai", icon: MessagesSquare, label: "AI туслах", href: "/#chat" },
    {
      key: "library",
      icon: GraduationCap,
      label: "Хуулийн сан",
      href: "/student#tracks",
      active: active === "library",
    },
    { key: "case-study", icon: BriefcaseBusiness, label: "Кейс судалгаа", comingSoonLabel: "Тун удахгүй" },
    { key: "tests", icon: PenSquare, label: "Шалгалтын тест", href: "/student#modules" },
    // Gated by TORE_STUDENT_EXAM_V1: while it is off the route 404s, so the
    // item uses the same inert coming-soon state as the other unbuilt items.
    isStudentExamV1Enabled()
      ? {
          key: "lawyer-exam",
          icon: Scale,
          label: "Хуульчийн шалгалт",
          href: "/student/lawyer-exam",
          active: active === "lawyer-exam",
        }
      : { key: "lawyer-exam", icon: Scale, label: "Хуульчийн шалгалт", comingSoonLabel: "Тун удахгүй" },
    { key: "materials", icon: FolderOpen, label: "Хичээлийн материал", href: "/student#modules" },
    { key: "notes", icon: NotebookPen, label: "Тэмдэглэл", comingSoonLabel: "Тун удахгүй" },
    { key: "saved", icon: Bookmark, label: "Хадгалсан", comingSoonLabel: "Тун удахгүй" },
    { key: "billing", icon: Wallet, label: "Багц & төлбөр", href: "/billing" },
  ];
}

export function StudentShell({
  brand,
  backHref,
  backLabel,
  children,
  sidebar,
  sidebarFooter,
  wideContent,
  siteHeader,
  rail,
}: {
  brand: Dictionary["common"]["brand"];
  backHref: string;
  backLabel: string;
  children: ReactNode;
  /**
   * Optional persistent sidebar nav. Omitted entirely on routes that
   * don't opt in (e.g. the in-progress case-study page), so this stays
   * a purely additive, backward-compatible layout change — every
   * existing call site renders byte-identical unless it passes this.
   */
  sidebar?: WorkspaceSideNavItem[];
  sidebarFooter?: ReactNode;
  /**
   * Lets the hub page use the full available width next to the sidebar
   * (matching the Firm/Team workspace composition) — lesson/quiz pages
   * keep the narrower max-w-3xl reading column by omitting this.
   */
  wideContent?: boolean;
  /**
   * Workspace layout (the Student hub): replaces the plain header with the
   * site-wide header and lays out sidebar | content | optional right rail on
   * a wide canvas. Other Student routes omit this and render unchanged.
   */
  siteHeader?: ReactNode;
  rail?: ReactNode;
}) {
  if (siteHeader) {
    return (
      <div className="min-h-screen shrink-0 bg-[#F8FAFC] text-[#0A0F14]">
        {/* shrink-0 above: <body> is a fixed-height flex column, so without it the
            wrapper shrinks to the viewport height and its background stops short. */}
        {/* The landing CSS variables the header uses are scoped to .landing-page. */}
        <div className="landing-page sticky top-0 z-40">{siteHeader}</div>
        <div
          className={cn(
            "mx-auto grid w-full max-w-[1600px] gap-6 px-4 py-6 lg:px-6",
            sidebar
              ? rail
                ? "md:grid-cols-[240px_minmax(0,1fr)] xl:grid-cols-[240px_minmax(0,1fr)_320px]"
                : "md:grid-cols-[240px_minmax(0,1fr)]"
              : "",
          )}
        >
          {sidebar ? (
            <WorkspaceSideNav
              icon={GraduationCap}
              title="TORE Student"
              subtitle="Хуулийн оюутан"
              items={sidebar}
              footer={sidebarFooter}
              className="hidden border-0 bg-transparent p-0 md:flex md:row-span-2 md:self-start xl:row-span-1 md:sticky md:top-24"
            />
          ) : null}
          <main className="flex min-w-0 flex-col">{children}</main>
          {rail ? (
            <aside className="flex min-w-0 flex-col gap-5 md:col-start-2 xl:col-start-3 xl:row-start-1">
              {rail}
            </aside>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F6F2] text-[#0A0F14]">
      <header className="border-b border-[#0B1F3A]/8 bg-[#F7F6F2]/90 backdrop-blur-xl">
        <div
          className={cn(
            "mx-auto flex h-16 items-center justify-between px-5 sm:px-8",
            sidebar ? "max-w-6xl" : "max-w-3xl",
          )}
        >
          <BrandLink brand={brand} logo={BRAND_LOGO_LANDING} />
          <Link
            href={backHref}
            className="text-[13px] font-medium text-[#5C6570] transition hover:text-[#0B1F3A]"
          >
            {backLabel}
          </Link>
        </div>
      </header>
      <main
        className={cn(
          "mx-auto px-5 py-12 sm:px-8 sm:py-16",
          sidebar ? "max-w-6xl" : "max-w-3xl",
        )}
      >
        {sidebar ? (
          <div className="grid gap-6 lg:grid-cols-[272px_1fr] lg:items-start">
            <WorkspaceSideNav
              icon={GraduationCap}
              title="TORE Student"
              subtitle="Хуулийн оюутан"
              items={sidebar}
              footer={sidebarFooter}
              className="lg:sticky lg:top-24"
            />
            <div className={cn("min-w-0", wideContent ? "" : "max-w-3xl")}>{children}</div>
          </div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
