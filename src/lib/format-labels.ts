import type { MarketplaceDictionary } from "@/i18n/marketplace-types";
import type { Locale } from "@/i18n/config";
import { defaultLocale } from "@/i18n/config";
import { getDictionarySync } from "@/i18n/get-dictionary-sync";
import { safeTimeZone, wallDateParts } from "@/domain/services/timezone";

type StatusLabels = MarketplaceDictionary["status"];
type Weekdays = MarketplaceDictionary["weekdays"];

/**
 * Shared label formatters — safe for Client and Server Components.
 * Relies only on get-dictionary-sync (no next/headers).
 */
function labels(locale?: Locale): MarketplaceDictionary {
  return getDictionarySync(locale ?? defaultLocale).marketplace;
}

function humanize(value: string): string {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function formatBookingStatus(
  status: string,
  locale?: Locale,
): string {
  const map = labels(locale).status.booking as Record<string, string>;
  return map[status] ?? humanize(status);
}

export function formatVerificationStatus(
  status: string,
  locale?: Locale,
): string {
  const map = labels(locale).status.verification as Record<string, string>;
  return map[status] ?? humanize(status);
}

export function formatCredentialStatus(
  status: string,
  locale?: Locale,
): string {
  const map = labels(locale).status.credential as Record<string, string>;
  return map[status] ?? humanize(status);
}

export function formatModality(modality: string, locale?: Locale): string {
  const c = labels(locale).common;
  if (modality === "ONLINE") return c.online;
  if (modality === "IN_PERSON") return c.inPerson;
  return humanize(modality);
}

export function formatWeekday(day: string, locale?: Locale): string {
  const map = labels(locale).weekdays as Record<string, string>;
  return map[day] ?? humanize(day);
}

/** Date.getDay() order (0 = Sunday) — indexes into the weekdays dictionary. */
const WEEKDAY_KEYS_BY_INDEX: (keyof Weekdays)[] = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

/**
 * "YYYY.MM.DD Weekday" label for the calendar day `instant` falls on in
 * `timeZone` — e.g. a lawyer's LawyerProfile.timezone, never the server
 * process's own local timezone. The (year, month, day) come from
 * `wallDateParts` (the same Intl-based day math `calendarDayWindowInTimeZone`
 * uses), and the weekday is derived from that pure calendar date — not from
 * `instant` directly — so the label and weekday can never disagree.
 * Callers compute this once (e.g. server-side) and hand the resulting string
 * to a client component to render verbatim, with no risk of it differing
 * between the Node SSR runtime's ICU and the browser's, and no risk of it
 * drifting from the same PR's timezone-aware booking counts.
 */
export function formatTodayLabelMn(
  instant: Date,
  timeZone: string,
  locale?: Locale,
): string {
  const { year, month, day } = wallDateParts(instant, safeTimeZone(timeZone));
  const weekdayIndex = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  const weekday = formatWeekday(WEEKDAY_KEYS_BY_INDEX[weekdayIndex]!, locale);
  return `${year}.${String(month).padStart(2, "0")}.${String(day).padStart(2, "0")} ${weekday}`;
}

export function formatNotificationType(
  type: string,
  locale?: Locale,
): string {
  const map = labels(locale).status.notificationType as Record<string, string>;
  return map[type] ?? humanize(type);
}

export function formatAuditAction(action: string, locale?: Locale): string {
  const map = labels(locale).status.auditAction as Record<string, string>;
  return map[action] ?? humanize(action);
}

/**
 * "2026 оны 12-р сарын 5 21:43" — the exact output of Node's full-ICU
 * `mn-MN` medium/short format, built from numeric `en-US` parts instead.
 * Browsers' bundled ICU often has no Mongolian locale data and silently fall
 * back to the user's default locale ("Dec 5, 2026, 9:43 PM"), so formatting
 * with `mn-MN` in a client component rendered differently on the server and
 * in the browser — a hydration mismatch and English dates in the Mongolian UI.
 * Numeric en-US parts are available in every runtime, so this is identical
 * everywhere.
 */
function formatMongolianDateTime(date: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year} оны ${parts.month}-р сарын ${parts.day} ${parts.hour}:${parts.minute}`;
}

function formatMediumShort(date: Date, timeZone: string, locale?: Locale): string {
  if (locale === "mn") return formatMongolianDateTime(date, timeZone);
  const tag = locale === "zh" ? "zh-CN" : locale === "ko" ? "ko-KR" : "en-GB";
  return new Intl.DateTimeFormat(tag, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(date);
}

export function formatDateTimeUtc(date: Date, locale?: Locale): string {
  return formatMediumShort(date, "UTC", locale);
}

/**
 * User-visible instants are shown in Asia/Ulaanbaatar (UTC+8, no DST since
 * 2017). Stored instants stay UTC; only the display changes.
 */
export const DISPLAY_TIME_ZONE = "Asia/Ulaanbaatar";

export function formatDateTimeUlaanbaatar(date: Date, locale?: Locale): string {
  return formatMediumShort(date, DISPLAY_TIME_ZONE, locale);
}

/**
 * Locale for MNT amounts rendered by client components. Node's `mn-MN`
 * number format is "50,000" — identical to en-US — but a browser without
 * Mongolian ICU data falls back to its own default locale ("50 000",
 * "50.000"), so `toLocaleString("mn-MN")` could differ between the server
 * HTML and hydration. en-US is the same text everywhere.
 */
export const MNT_NUMBER_LOCALE = "en-US";

export type { StatusLabels, Weekdays };
