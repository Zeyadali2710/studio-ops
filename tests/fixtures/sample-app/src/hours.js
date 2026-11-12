// Seeded defect (proactive scenario): closing time must be exclusive.
export function isOpen(minute, openMinute, closeMinute) {
  return minute >= openMinute && minute <= closeMinute;
}
