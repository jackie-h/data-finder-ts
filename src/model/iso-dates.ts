/**
 * Dates and datetimes written as text, which must be ISO 8601, as in Python's `iso_dates`: `YYYY-MM-DD` and `YYYY-MM-DD HH:MM:SS` (`T` may stand for
 * the space, and a fraction of a second of up to 6 digits may follow). Nothing else is read: not `15/01/2024`, not `2024-1-5`, not `20240115`, and no
 * time zone. The messages are Python's, which a spec compares to the character. A value has no time zone: it is read as it is written, in UTC.
 */
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?$/;
const ZONE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d{1,6})?\s*(Z|[+-]\d{2}(:?\d{2})?)$/;

/** The instant of a day and a time that exist, or undefined. Date's own overflow (a 30th of February) is detected by reading the parts back. */
function instant(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, millisecond = 0): Date | undefined {
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, millisecond));
  date.setUTCFullYear(year); // Date.UTC reads a year below 100 as 19xx
  const same = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
    && date.getUTCHours() === hour && date.getUTCMinutes() === minute && date.getUTCSeconds() === second;
  return same ? date : undefined;
}

/** The kind of text `parseDate` is given, in the order Python tests it, for a caller that has a `DateOnly` class to make. */
export function parseDateParts(text: string): { year: number; month: number; day: number } {
  const match = DATE.exec(text);
  if (match === null) {
    if (DATETIME.test(text)) throw new Error(`A date has no time: give a date as YYYY-MM-DD, but '${text}' has one`);
    throw new Error(`A date written as text must be YYYY-MM-DD, such as 2024-01-15, but '${text}' is not`);
  }
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (instant(year, month, day) === undefined) throw new Error(`A date written as text must be a day that exists, but '${text}' is not`);
  return { year, month, day };
}

/** A datetime from `YYYY-MM-DD HH:MM:SS` (with a fraction of a second if there is one), or the date at midnight from `YYYY-MM-DD`. */
export function parseDateTimeParts(text: string): { date: Date; microOfSecond: number } {
  if (DATE.test(text)) {
    const { year, month, day } = parseDateParts(text);
    return { date: instant(year, month, day)!, microOfSecond: 0 };
  }
  const match = DATETIME.exec(text);
  if (match === null) {
    if (ZONE.test(text)) throw new Error(`A datetime written as text has no time zone, but '${text}' has one`);
    throw new Error(`A datetime written as text must be YYYY-MM-DD HH:MM:SS, such as 2024-01-15 10:30:00 (or just YYYY-MM-DD), but '${text}' is not`);
  }
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const microOfSecond = Number((match[7] ?? '0').padEnd(6, '0'));
  const date = instant(year, month, day, hour, minute, second, Math.floor(microOfSecond / 1000));
  if (date === undefined) throw new Error(`A datetime written as text must be a day and a time that exist, but '${text}' is not`);
  return { date, microOfSecond };
}
