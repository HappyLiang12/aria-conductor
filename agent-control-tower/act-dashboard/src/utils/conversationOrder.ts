const ACTIVITY_FIELDS = [
  'lastMessageAt',
  'lastActivityAt',
  'updatedAt',
  'lastTimestamp',
  'createdAt',
] as const;

function activityTime(item: object): number | null {
  const record = item as unknown as Record<string, unknown>;
  for (const field of ACTIVITY_FIELDS) {
    const value = record[field];
    if (typeof value !== 'string' || value.trim() === '') continue;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

/**
 * Newest-first order by a row's last-activity timestamp. Rows with a missing
 * or unparseable timestamp sink to the bottom; ties and undated rows keep
 * their input order.
 */
export function sortByRecentActivity<T extends object>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index, time: activityTime(item) }))
    .sort((a, b) => {
      if (a.time === null && b.time === null) return a.index - b.index;
      if (a.time === null) return 1;
      if (b.time === null) return -1;
      if (a.time !== b.time) return b.time - a.time;
      return a.index - b.index;
    })
    .map(({ item }) => item);
}
