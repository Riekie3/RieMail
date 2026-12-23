/** What happens to mail that has just arrived, for accounts other than Gmail. */
import type { ParsedMessage } from "./gmail/messageParser";
import { applyFiltersToMessages } from "./filters/filterEngine";
import { shouldNotifyForMessage, queueNewEmailNotification } from "./notifications/notificationManager";
import { getSetting } from "./db/settings";
import { getMutedThreadIds } from "./db/threads";
import { getThreadCategory } from "./db/threadCategories";
import { getVipSenders } from "./db/notificationVips";
import { archiveThread } from "./emailActions";

async function notify(accountId: string, messages: ParsedMessage[]): Promise<void> {
  const smart = (await getSetting("smart_notifications")) !== "false";
  const categories = new Set(
    ((await getSetting("notify_categories")) ?? "Primary").split(",").map((s) => s.trim()).filter(Boolean),
  );
  const vips = smart ? await getVipSenders(accountId) : new Set<string>();
  for (const message of messages) {
    const from = message.fromAddress ?? undefined;
    const category = await getThreadCategory(accountId, message.threadId);
    if (!shouldNotifyForMessage(smart, categories, vips, category, from)) continue;
    queueNewEmailNotification(
      message.fromName ?? message.fromAddress ?? "Unknown",
      message.subject ?? "",
      message.threadId,
      accountId,
      from,
    );
  }
}

/** Never throws: the mail is already stored, and a rule must not fail the sync. */
export async function handleNewMail(accountId: string, messages: ParsedMessage[]): Promise<void> {
  const inbox = messages.filter((m) => m.labelIds.includes("INBOX"));
  if (inbox.length === 0) return;
  try {
    const muted = await getMutedThreadIds(accountId);
    for (const threadId of new Set(inbox.map((m) => m.threadId))) {
      if (muted.has(threadId)) await archiveThread(accountId, threadId, []);
    }
    const heard = inbox.filter((m) => !muted.has(m.threadId));
    await notify(accountId, heard.filter((m) => !m.isRead));
    await applyFiltersToMessages(accountId, heard);
  } catch (err) {
    console.error("Could not apply rules to new mail:", err);
  }
  import("./smartLabels/smartLabelManager")
    .then((m) => m.applySmartLabelsToMessages(accountId, inbox))
    .catch((err) => console.error("Smart label error:", err));
  import("./ai/categorizationManager")
    .then((m) => m.categorizeNewThreads(accountId))
    .catch((err) => console.error("Categorization error:", err));
}
