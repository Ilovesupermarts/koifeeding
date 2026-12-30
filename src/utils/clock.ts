/** The time on this device's clock as decimal hours in [0, 24). */
export function getLocalDecimalHours(date = new Date()): number {
  return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
}

/** Formats decimal hours (0..24) as 24-hour HH:MM (e.g. "07:15", "19:45"). */
export function formatDecimalHours(hours: number): string {
  const wrapped = ((hours % 24) + 24) % 24;
  const totalMinutes = Math.round(wrapped * 60) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}
