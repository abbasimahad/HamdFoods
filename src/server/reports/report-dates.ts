/** Factory local time is PKT (UTC+5, no daylight saving); see factory-local-time.ts. */
const FACTORY_UTC_OFFSET_MS = 5 * 60 * 60 * 1000;

/** The UTC instant of 00:00 factory-local time on a YYYY-MM-DD date. */
export function startOfFactoryLocalDay(dateOnly: string): Date {
  return new Date(Date.parse(`${dateOnly}T00:00:00.000Z`) - FACTORY_UTC_OFFSET_MS);
}

/** A YYYY-MM-DD date as the UTC-midnight Date stored in @db.Date columns. */
export function businessDay(dateOnly: string): Date {
  return new Date(`${dateOnly}T00:00:00.000Z`);
}

/** The first day of the month that is `monthsBack` months before the given YYYY-MM-DD date. */
export function monthStart(dateOnly: string, monthsBack = 0): string {
  const date = new Date(`${dateOnly.slice(0, 7)}-01T00:00:00.000Z`);
  date.setUTCMonth(date.getUTCMonth() - monthsBack);
  return date.toISOString().slice(0, 10);
}

/** The last day of the month of a YYYY-MM-DD date. */
export function monthEnd(dateOnly: string): string {
  const date = new Date(`${dateOnly.slice(0, 7)}-01T00:00:00.000Z`);
  date.setUTCMonth(date.getUTCMonth() + 1);
  date.setUTCDate(0);
  return date.toISOString().slice(0, 10);
}
