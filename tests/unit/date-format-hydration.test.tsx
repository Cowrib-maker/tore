// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/application/actions/notification.actions", () => ({
  markAllNotificationsReadAction: vi.fn(),
  markNotificationReadAction: vi.fn(),
}));
vi.mock("@/application/actions/marketplace.actions", () => ({
  createBookingRequestAction: vi.fn(),
}));
// Plain anchor: the case table's links are irrelevant to date output.
vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return { default: ({ href, children, ...rest }: { href: string; children?: unknown }) => h("a", { href, ...rest }, children as never) };
});

import { LawyerWorkspaceCaseTable } from "@/components/case-review/lawyer-workspace-case-table";
import { BookingRequestForm } from "@/components/marketplace/booking-request-form";
import { NotificationList } from "@/components/marketplace/notification-list";
import { NotificationType } from "@/domain/enums";
import { marketplaceMn } from "@/i18n/dictionaries/marketplace/mn";
import { formatDateTimeUlaanbaatar, formatDateTimeUtc, MNT_NUMBER_LOCALE } from "@/lib/format-labels";
import { formatAbsoluteMn, formatRelativeMn, formatTimeMn } from "@/lib/format-relative-mn";

/**
 * Phase 4F defect: /client/notifications and /lawyers/[slug] logged hydration
 * mismatches. Both pages render client components that formatted dates with
 * `Intl.DateTimeFormat("mn-MN")`. Node (full ICU) knows Mongolian; the
 * browser's ICU did not and fell back to English, so server HTML and the
 * first client render differed.
 *
 * "Browser" below = the real Intl, except any `mn*` locale falls back to
 * en-US — the behaviour observed in the smoke-test browser.
 */
// Tell React this is a test environment that wraps updates in act().
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RealIntl = Intl;
const RealDateTimeFormat = Intl.DateTimeFormat;

function browserLikeIntl(): typeof Intl {
  const toBrowserLocale = (locales?: string | string[]) => {
    const list = locales === undefined ? [] : Array.isArray(locales) ? locales : [locales];
    const supported = list.filter((tag) => !/^mn\b/i.test(tag));
    return supported.length > 0 ? supported : "en-US";
  };
  const FallbackDateTimeFormat = function DateTimeFormat(
    locales?: string | string[],
    options?: Intl.DateTimeFormatOptions,
  ) {
    return new RealDateTimeFormat(toBrowserLocale(locales), options);
  } as unknown as typeof Intl.DateTimeFormat;
  Object.assign(FallbackDateTimeFormat, {
    supportedLocalesOf: (locales: string | string[]) =>
      RealDateTimeFormat.supportedLocalesOf(toBrowserLocale(locales)),
  });
  const fake = Object.create(RealIntl) as typeof Intl;
  Object.defineProperty(fake, "DateTimeFormat", { value: FallbackDateTimeFormat });
  return fake;
}

/**
 * Switch the runtime to the "browser": global Intl plus the built-in
 * toLocale* methods (they use the engine's own Intl, not globalThis.Intl).
 */
function enterBrowser(): void {
  vi.stubGlobal("Intl", browserLikeIntl());
  const toBrowser = (locales?: string | string[]) => {
    const list = locales === undefined ? [] : Array.isArray(locales) ? locales : [locales];
    const supported = list.filter((tag) => !/^mn\b/i.test(tag));
    return supported.length > 0 ? supported : "en-US";
  };
  for (const [proto, name] of [
    [Date.prototype, "toLocaleString"],
    [Date.prototype, "toLocaleDateString"],
    [Date.prototype, "toLocaleTimeString"],
    [Number.prototype, "toLocaleString"],
  ] as const) {
    const original = (proto as unknown as Record<string, (...args: unknown[]) => string>)[name]!;
    vi.spyOn(proto as never, name as never).mockImplementation(function (this: unknown, locales?: unknown, options?: unknown) {
      return original.call(this, toBrowser(locales as string | string[] | undefined), options);
    } as never);
  }
}

function leaveBrowser(): void {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

function inBrowser<T>(fn: () => T): T {
  enterBrowser();
  try {
    return fn();
  } finally {
    leaveBrowser();
  }
}

/** Server-render with Node's Intl, then hydrate with the browser's; return React's recoverable errors. */
async function hydrationErrors(element: ReactElement): Promise<{ html: string; errors: unknown[] }> {
  const html = renderToString(element);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.appendChild(container);
  const errors: unknown[] = [];
  const consoleError = vi.spyOn(console, "error").mockImplementation((...args) => {
    errors.push(args);
  });
  enterBrowser();
  try {
    let root: ReturnType<typeof hydrateRoot> | undefined;
    await act(async () => {
      root = hydrateRoot(container, element, {
        onRecoverableError: (error) => errors.push(error),
      });
    });
    await act(async () => root?.unmount());
  } finally {
    leaveBrowser();
    consoleError.mockRestore();
    container.remove();
  }
  return { html, errors };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const evening = new Date("2026-12-05T13:43:00.000Z"); // 21:43 in Ulaanbaatar
const justAfterMidnight = new Date("2026-01-08T16:05:00.000Z"); // 2026-01-09 00:05 in Ulaanbaatar

describe("formatDateTime* — Mongolian output is runtime-independent", () => {
  it("renders the Mongolian medium/short format", () => {
    expect(formatDateTimeUlaanbaatar(evening, "mn")).toBe("2026 оны 12-р сарын 5 21:43");
    expect(formatDateTimeUlaanbaatar(justAfterMidnight, "mn")).toBe("2026 оны 1-р сарын 9 00:05");
    expect(formatDateTimeUtc(evening, "mn")).toBe("2026 оны 12-р сарын 5 13:43");
  });

  it("matches Node's own mn-MN output, so the Mongolian UI format is preserved", () => {
    const nodeHasMongolian = new RealDateTimeFormat("mn-MN").resolvedOptions().locale.startsWith("mn");
    if (!nodeHasMongolian) return; // small-ICU Node: nothing to compare against
    for (const date of [evening, justAfterMidnight, new Date("2027-07-31T23:59:00.000Z")]) {
      for (const timeZone of ["Asia/Ulaanbaatar", "UTC"]) {
        const node = new RealDateTimeFormat("mn-MN", { dateStyle: "medium", timeStyle: "short", timeZone }).format(date);
        const ours = timeZone === "UTC" ? formatDateTimeUtc(date, "mn") : formatDateTimeUlaanbaatar(date, "mn");
        expect(ours).toBe(node);
      }
    }
  });

  it("is identical in a browser whose ICU has no Mongolian data", () => {
    const server = [formatDateTimeUlaanbaatar(evening, "mn"), formatDateTimeUtc(justAfterMidnight, "mn")];
    const browser = inBrowser(() => [
      formatDateTimeUlaanbaatar(evening, "mn"),
      formatDateTimeUtc(justAfterMidnight, "mn"),
    ]);
    expect(browser).toEqual(server);
  });

  it("(root cause) toLocaleDateString(\"mn-MN\") also differs in that browser (emulation covers it)", () => {
    const node = evening.toLocaleDateString("mn-MN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" });
    const browser = inBrowser(() => evening.toLocaleDateString("mn-MN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "UTC" }));
    const nodeHasMongolian = new RealDateTimeFormat("mn-MN").resolvedOptions().locale.startsWith("mn");
    if (nodeHasMongolian) expect(browser).not.toBe(node);
  });

  it("(root cause) Intl mn-MN itself differs between that browser and Node", () => {
    const options = { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Ulaanbaatar" } as const;
    const node = new RealDateTimeFormat("mn-MN", options).format(evening);
    const browser = inBrowser(() => new Intl.DateTimeFormat("mn-MN", options).format(evening));
    expect(browser).not.toBe(node);
  });
});

describe("hydration of the affected components (server Node ICU → browser without mn)", () => {
  it("the harness detects the old mn-MN formatting as a hydration mismatch (control)", async () => {
    function OldStyleDate() {
      return createElement(
        "span",
        null,
        new Intl.DateTimeFormat("mn-MN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Ulaanbaatar" }).format(evening),
      );
    }
    const nodeHasMongolian = new RealDateTimeFormat("mn-MN").resolvedOptions().locale.startsWith("mn");
    if (!nodeHasMongolian) return;
    const { errors } = await hydrationErrors(createElement(OldStyleDate));
    expect(errors.length).toBeGreaterThan(0);
    expect(String(errors[0])).toMatch(/hydrat/i);
  });

  it("NotificationList (/client/notifications) hydrates without mismatch and shows a Mongolian date", async () => {
    const element = createElement(NotificationList, {
      notifications: [
        {
          id: "n1",
          userId: "u",
          type: NotificationType.BOOKING_ACCEPTED,
          title: "Booking accepted",
          body: "x",
          metadata: { bookingId: "b1", bookingNumber: "BK-1" },
          readAt: null,
          createdAt: evening,
        },
      ] as never,
      copy: { ...marketplaceMn.notifications, saving: "s", updating: "u", utc: "UTC+8" } as never,
      locale: "mn",
    });
    const { html, errors } = await hydrationErrors(element);
    expect(html).toContain("2026 оны 12-р сарын 5 21:43");
    expect(errors).toEqual([]);
  });

  it("BookingRequestForm (/lawyers/[slug]) hydrates without mismatch and shows Mongolian slot times", async () => {
    const element = createElement(BookingRequestForm, {
      lawyerSlug: "lawyer-a",
      offerings: [
        {
          id: "o1",
          title: "Зөвлөгөө",
          durationMinutes: 30,
          priceMnt: 50000,
        },
      ] as never,
      slots: [
        { startAt: evening, endAt: new Date(evening.getTime() + 30 * 60_000) },
        { startAt: justAfterMidnight, endAt: new Date(justAfterMidnight.getTime() + 30 * 60_000) },
      ],
      practiceAreas: [],
      copy: {
        ...marketplaceMn.bookingRequest,
        submitting: marketplaceMn.common.submitting,
        selectPlaceholder: marketplaceMn.common.selectPlaceholder,
        minutesSuffix: marketplaceMn.common.minutesSuffix,
        utc: marketplaceMn.common.utc,
      },
      locale: "mn",
    });
    const { html, errors } = await hydrationErrors(element);
    expect(html).toContain("2026 оны 12-р сарын 5 21:43");
    expect(html).toContain("2026 оны 1-р сарын 9 00:05");
    expect(html).toMatch(/50,000(<!-- -->)? ₮/);
    expect(errors).toEqual([]);
  });
});

describe("Phase 4G.2: workspace relative/absolute dates and MNT amounts", () => {
  const old = "2026-11-20T16:30:00.000Z"; // 2026-11-21 00:30 in Ulaanbaatar
  const now = Date.parse("2026-12-05T13:43:00.000Z");

  it("formatAbsoluteMn / formatTimeMn match Node's mn-MN text in Ulaanbaatar time", () => {
    expect(formatAbsoluteMn(old)).toBe("2026.11.21");
    expect(formatTimeMn(old)).toBe("00:30");
    const nodeHasMongolian = new RealDateTimeFormat("mn-MN").resolvedOptions().locale.startsWith("mn");
    if (!nodeHasMongolian) return;
    for (const iso of [old, evening.toISOString(), justAfterMidnight.toISOString()]) {
      const d = new Date(iso);
      expect(formatAbsoluteMn(iso)).toBe(
        d.toLocaleDateString("mn-MN", { timeZone: "Asia/Ulaanbaatar", year: "numeric", month: "2-digit", day: "2-digit" }),
      );
      expect(formatTimeMn(iso)).toBe(
        d.toLocaleTimeString("mn-MN", { timeZone: "Asia/Ulaanbaatar", hour: "2-digit", minute: "2-digit", hour12: false }),
      );
    }
  });

  it("are identical in a browser without Mongolian ICU data", () => {
    const server = [formatAbsoluteMn(old), formatTimeMn(old), formatRelativeMn(old, now)];
    expect(inBrowser(() => [formatAbsoluteMn(old), formatTimeMn(old), formatRelativeMn(old, now)])).toEqual(server);
  });

  it("MNT amounts: same text as Node mn-MN, and the same in that browser", () => {
    expect((1250000).toLocaleString(MNT_NUMBER_LOCALE)).toBe("1,250,000");
    const nodeHasMongolian = new RealDateTimeFormat("mn-MN").resolvedOptions().locale.startsWith("mn");
    if (nodeHasMongolian) expect((1250000).toLocaleString(MNT_NUMBER_LOCALE)).toBe((1250000).toLocaleString("mn-MN"));
  });

  it("LawyerWorkspaceCaseTable (/lawyer/workspace) hydrates without mismatch for a case older than 7 days", async () => {
    const element = createElement(LawyerWorkspaceCaseTable, {
      now,
      cases: [
        {
          caseId: "c1", title: "Газрын маргаан", domain: "CIVIL", domainLabel: "Иргэний",
          analysisStatus: "ANALYZED", status: "SUPPORTED", statusLabel: "Дэмжигдсэн",
          conversationCount: 1, documentCount: 2, lastActivityAt: old,
        },
      ] as never,
    });
    const { html, errors } = await hydrationErrors(element);
    expect(html).toContain("2026.11.21");
    expect(errors).toEqual([]);
  });
});
