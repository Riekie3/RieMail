// Added for RieMail by Rie Sources.
import { useEffect, useState } from "react";
import { getUnreadCounts, type UnreadCounts } from "@/services/db/threads";
import { getCategoryUnreadCounts } from "@/services/db/threadCategories";

/** Raised after mail is read, moved or deleted on this PC. */
export const COUNTS_CHANGED_EVENT = "riemail-counts-changed";

export interface SidebarCounts extends UnreadCounts {
  /** Unread inbox conversations per category, for the split inbox. */
  categories: Record<string, number>;
}

const NONE: SidebarCounts = { labels: {}, all: 0, categories: {} };

/** The unread conversations of an account, kept current. */
export function useUnreadCounts(accountId: string | null): SidebarCounts {
  const [loaded, setLoaded] = useState<{ accountId: string; counts: SidebarCounts } | null>(null);

  useEffect(() => {
    if (!accountId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const [counts, categories] = await Promise.all([
          getUnreadCounts(accountId),
          getCategoryUnreadCounts(accountId),
        ]);
        if (!cancelled) {
          setLoaded({ accountId, counts: { ...counts, categories: Object.fromEntries(categories) } });
        }
      } catch (err) {
        console.error("Failed to count unread mail:", err);
      }
    };
    // Acting on several conversations raises one event each
    const reload = () => {
      clearTimeout(timer);
      timer = setTimeout(load, 100);
    };
    load();
    // Focus covers what was read in a pop-out window
    const events = [COUNTS_CHANGED_EVENT, "riemail-sync-done", "focus"];
    for (const name of events) window.addEventListener(name, reload);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, reload);
    };
  }, [accountId]);

  // Never show one account's numbers under another
  return loaded && loaded.accountId === accountId ? loaded.counts : NONE;
}
