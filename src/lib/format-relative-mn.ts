import { DISPLAY_TIME_ZONE } from "@/lib/format-labels";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Mongolian relative-time label for a real timestamp — formatting only,
 * never a stand-in for missing data (callers must already have `iso`). */
export function formatRelativeMn(iso: string, now: number = Date.now()): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const diff = now - then;
  if (diff < 0) return formatAbsoluteMn(iso);
  if (diff < MINUTE) return "дөнгөж сая";
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} минутын өмнө`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} цагийн өмнө`;
  const days = Math.floor(diff / DAY);
  if (days === 1) return "өчигдөр";
  if (days < 7) return `${days} өдрийн өмнө`;
  return formatAbsoluteMn(iso);
}

/**
 * Ulaanbaatar wall-clock parts from numeric en-US formatting: available in
 * every runtime and independent of the server/browser time zone. `mn-MN`
 * plus the runtime zone rendered differently on the server ("2026.12.05",
 * UTC on Vercel) and in a browser without Mongolian ICU data ("12/05/2026")
 * — a hydration mismatch in the workspace case table.
 */
const UB_PARTS = new Intl.DateTimeFormat("en-US", {
  timeZone: DISPLAY_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function ubParts(date: Date): Record<string, string> {
  return Object.fromEntries(
    UB_PARTS.formatToParts(date).map((part) => [part.type, part.value]),
  );
}

/** "2026.12.05" — same text as Node's mn-MN 2-digit date, in Ulaanbaatar time. */
export function formatAbsoluteMn(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = ubParts(date);
  return `${parts.year}.${parts.month}.${parts.day}`;
}

/** Mongolian short time-of-day label ("14:00"), for schedule rows. */
export function formatTimeMn(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = ubParts(date);
  return `${parts.hour}:${parts.minute}`;
}
