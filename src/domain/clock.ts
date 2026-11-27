export type Clock = () => Date;

export const systemClock: Clock = () => new Date();

/** Calendar dates are local to IST; timestamps remain UTC ISO instants. */
export function dateInTimeZone(
  date: Date,
  timeZone = 'Asia/Kolkata',
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);

  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;

  if (!year || !month || !day) {
    throw new RangeError('Unable to format the calendar date.');
  }

  return `${year}-${month}-${day}`;
}
