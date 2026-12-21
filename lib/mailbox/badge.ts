export const MAILBOX_BADGE_COLORS = [
  "bg-sky-500 dark:bg-sky-400", "bg-emerald-600 dark:bg-emerald-400",
  "bg-violet-600 dark:bg-violet-400", "bg-amber-600 dark:bg-amber-400",
  "bg-rose-600 dark:bg-rose-400", "bg-cyan-600 dark:bg-cyan-400",
  "bg-indigo-600 dark:bg-indigo-400", "bg-teal-600 dark:bg-teal-400",
] as const;

export function mailboxBadgeColor(value: string): (typeof MAILBOX_BADGE_COLORS)[number] {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) hash = (hash * 31 + value.charCodeAt(index)) | 0;
  return MAILBOX_BADGE_COLORS[Math.abs(hash) % MAILBOX_BADGE_COLORS.length];
}
