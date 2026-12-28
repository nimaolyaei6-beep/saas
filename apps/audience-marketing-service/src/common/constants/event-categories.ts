/**
 * Matches Event Management's centralized EVENT_CATEGORIES list exactly.
 */
export const EVENT_CATEGORIES = [
  'CONCERT',
  'THEATER',
  'COMEDY',
  'FESTIVAL',
  'CONFERENCE',
  'OTHER',
] as const;

export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export function isValidEventCategory(value: string): value is EventCategory {
  return (EVENT_CATEGORIES as readonly string[]).includes(value);
}
