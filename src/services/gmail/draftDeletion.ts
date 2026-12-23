// Modified for RieMail by Rie Sources. See NOTICE.
import type { GmailClient } from "./client";
import { deleteThread as deleteThreadFromDb, getThreadLabelIds, setThreadLabels } from "../db/threads";
import { deleteMessage, getMessagesForThread } from "../db/messages";
import { getAccount } from "../db/accounts";
import { getEmailProvider } from "../email/providerFactory";
import { draftIdFromMessageId } from "../email/imapSmtpProvider";
import { findSpecialFolder } from "../imap/messageHelper";
import { getGmailClient } from "./tokenManager";

/** Delete a conversation's drafts, whichever kind of account it belongs to. */
export async function deleteThreadDrafts(accountId: string, threadId: string): Promise<void> {
  const account = await getAccount(accountId);
  if (account?.provider !== "imap" && account?.provider !== "pop3") {
    await deleteDraftsForThread(await getGmailClient(accountId), accountId, threadId);
    return;
  }

  const messages = await getMessagesForThread(accountId, threadId);
  const folder =
    account.provider === "imap" ? ((await findSpecialFolder(accountId, "\\Drafts")) ?? "Drafts") : null;
  // A reply draft shares its conversation with received mail, which stays
  const drafts = messages.filter((m) =>
    folder === null ? m.id.startsWith("pop-draft-") : m.imap_folder === folder,
  );
  const provider = await getEmailProvider(accountId);
  for (const draft of drafts) {
    await provider.deleteDraft(draftIdFromMessageId(draft.message_id_header) ?? draft.id);
    await deleteMessage(accountId, draft.id);
  }

  if (drafts.length === messages.length) {
    await deleteThreadFromDb(accountId, threadId);
  } else {
    const labels = await getThreadLabelIds(accountId, threadId);
    await setThreadLabels(accountId, threadId, labels.filter((l) => l !== "DRAFT"));
  }
}

/**
 * Delete all drafts for a given thread via the Gmail Drafts API, then remove the thread from local DB.
 * This is the correct way to delete drafts — using the Drafts API permanently removes them,
 * unlike modifyThread(["TRASH"]) which only trashes but leaves the DRAFT label intact.
 */
export async function deleteDraftsForThread(
  client: GmailClient,
  accountId: string,
  threadId: string,
): Promise<void> {
  const drafts = await client.listDrafts();
  const threadDrafts = drafts.filter((d) => d.message.threadId === threadId);
  for (const d of threadDrafts) {
    await client.deleteDraft(d.id);
  }
  await deleteThreadFromDb(accountId, threadId);
}
