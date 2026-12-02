/**
 * Which pattern a shift belongs to, by its start time:
 * Days start 04:00–10:59, Afters 11:00–17:59, Nights 18:00–03:59.
 * Same split as the Planner (early / late / night).
 */
export type ShiftType = 'Days' | 'Afters' | 'Nights';

export function shiftType(start: string): ShiftType {
  const h = Number(start.slice(0, 2));
  if (h >= 4 && h < 11) return 'Days';
  if (h >= 11 && h < 18) return 'Afters';
  return 'Nights';
}
