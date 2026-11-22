const DAY_MS = 24 * 60 * 60 * 1000;

/** The UTC day of a timestamp, as `YYYY-MM-DD`. */
export const dayOf = (millis: number): string => new Date(millis).toISOString().slice(0, 10);

/** The UTC day `days` days before a timestamp. */
export const daysBefore = (millis: number, days: number): string => dayOf(millis - days * DAY_MS);

/** The last `count` UTC days, oldest first, ending with the day of `millis`. */
export const lastDays = (millis: number, count: number): ReadonlyArray<string> =>
  Array.from({ length: count }, (_, index) => daysBefore(millis, count - 1 - index));

export const millisBefore = (millis: number, days: number): number => millis - days * DAY_MS;
