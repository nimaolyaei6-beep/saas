/**
 * Centralized list of allowed Event categories.
 * Stored as VARCHAR(50) in PostgreSQL so new categories can be added here
 * without requiring a database enum migration.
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
