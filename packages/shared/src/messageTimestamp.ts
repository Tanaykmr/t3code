// @effect-diagnostics globalDate:off -- Message times are formatted from wall-clock "now" in the viewer's zone via Intl.
// Formatters pin the default zone when built, and Hermes keeps Date's local offset until a cold
// start (react/react-native#59131), so formatting and day checks follow the zone Intl reports.
function buildFormatters(timeZone: string, locale?: string, is24Hour?: boolean) {
  return {
    timeZone,
    calendarDay: new Intl.DateTimeFormat("en-CA", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      timeZone,
    }),
    weekday: new Intl.DateTimeFormat(locale, { weekday: "short", timeZone }),
    time: new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone,
      ...(is24Hour === undefined ? {} : { hourCycle: is24Hour ? "h23" : "h12" }),
    }),
    date: new Intl.DateTimeFormat(locale, { month: "numeric", day: "numeric", timeZone }),
    dateWithYear: new Intl.DateTimeFormat(locale, {
      month: "numeric",
      day: "numeric",
      year: "numeric",
      timeZone,
    }),
    year: new Intl.DateTimeFormat(locale, { year: "numeric", timeZone }),
  };
}

// Reading the zone builds a formatter (tens of µs), so feed rows share one read per second.
const ZONE_RECHECK_MS = 1_000;
let formatters: ReturnType<typeof buildFormatters> | null = null;
let zoneCheckedAt = 0;
function currentFormatters() {
  const now = Date.now();
  if (formatters && Math.abs(now - zoneCheckedAt) < ZONE_RECHECK_MS) return formatters;
  zoneCheckedAt = now;
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!formatters || formatters.timeZone !== timeZone) formatters = buildFormatters(timeZone);
  return formatters;
}

/** Time only for today's messages; older ones lead with the day and month. */
export function formatMessageTimestamp(
  input: string,
  nowMs: number = Date.now(),
  f: ReturnType<typeof buildFormatters> = currentFormatters(),
): string {
  const timestamp = Date.parse(input);
  if (Number.isNaN(timestamp)) return "";
  const time = f.time.format(timestamp);
  const dateWithYear = f.dateWithYear.format(timestamp);
  if (dateWithYear === f.dateWithYear.format(nowMs)) return time;
  const sameYear = f.year.format(timestamp) === f.year.format(nowMs);
  return `${sameYear ? f.date.format(timestamp) : dateWithYear} ${time}`;
}

/** `is24Hour` overrides the locale's hour cycle with the system clock preference when known. */
export function createMessageTimeFormatter(
  is24Hour: boolean | undefined,
  locale?: string,
  inbox?: { readonly yesterday: string },
) {
  let cached: ReturnType<typeof buildFormatters> | null = null;
  return (input: string, nowMs: number = Date.now()): string => {
    const { timeZone } = currentFormatters();
    if (cached?.timeZone !== timeZone) cached = buildFormatters(timeZone, locale, is24Hour);
    if (inbox === undefined) return formatMessageTimestamp(input, nowMs, cached);
    const timestamp = Date.parse(input);
    if (Number.isNaN(timestamp)) return "";
    const daysAgo =
      (Date.parse(cached.calendarDay.format(nowMs)) -
        Date.parse(cached.calendarDay.format(timestamp))) /
      86_400_000;
    if (daysAgo === 0) return cached.time.format(timestamp);
    if (daysAgo === 1) return inbox.yesterday;
    if (daysAgo > 1 && daysAgo < 7) return cached.weekday.format(timestamp);
    return cached.year.format(timestamp) === cached.year.format(nowMs)
      ? cached.date.format(timestamp)
      : cached.dateWithYear.format(timestamp);
  };
}
