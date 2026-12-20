export const DEFAULT_PLANNER_EVENT_ID = "event-hall-v2";

export const EVENT_OPTIONS = [DEFAULT_PLANNER_EVENT_ID] as const;

export function getUnlockEventId(): string {
  return DEFAULT_PLANNER_EVENT_ID;
}

export function shouldShowEventSelector(
  options: readonly string[] = EVENT_OPTIONS
): boolean {
  return options.length > 1;
}
