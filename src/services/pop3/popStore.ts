/**
 * Mail of a POP account lives only here, in the database and its data file. This
 * files messages that did not come from a server folder: downloads, sent mail
 * and drafts.
 */
import { upsertLabel } from "../db/labels";
import { findMessageRefs, getMessageRefsForThread, upsertMessage } from "../db/messages";
import {
  upsertThread,
  setThreadLabels,
  getThreadById,
  getThreadLabelIds,
  findExistingThreadIds,
} from "../db/threads";
import { upsertAttachment } from "../db/attachments";
import { getDb, withTransaction } from "../db/connection";
import { generateThreadId, parseReferences } from "../threading/threadBuilder";
import { imapMessageToParsedMessage } from "../imap/imapSync";
import { normalizeMessageId } from "../imap/deltaStore";
import type { ImapMessage } from "../imap/tauriCommands";
import type { ParsedMessage } from "../gmail/messageParser";

/** Part of the ID of every message imported from another program. */
export const IMPORTED_MARK = "imported-";

/** A label with a path is a folder: moving a conversation to it takes it out of the others. */
export const LOCAL_FOLDER_PREFIX = "local:";

const SYSTEM_FOLDERS = [
  ["INBOX", "Inbox"],
  ["SENT", "Sent"],
  ["DRAFT", "Drafts"],
  ["TRASH", "Trash"],
  ["SPAM", "Spam"],
] as const;

export async function createPopFolders(accountId: string): Promise<void> {
  for (const [id, name] of SYSTEM_FOLDERS) {
    await upsertLabel({
      id,
      accountId,
      name,
      type: "system",
      imapFolderPath: `${LOCAL_FOLDER_PREFIX}${id}`,
    });
  }
}

/** The conversation the message replies to, going by its headers, never its subject. */
async function conversationFor(accountId: string, message: ImapMessage, id: string): Promise<string> {
  const ids = [
    ...parseReferences(message.in_reply_to),
    ...parseReferences(message.references).reverse(),
  ].map(normalizeMessageId);

  if (ids.length > 0) {
    const rows = await findMessageRefs(accountId, [], ids.flatMap((i) => [i, `<${i}>`]));
    const parent = ids
      .map((i) => rows.find((r) => r.message_id_header && normalizeMessageId(r.message_id_header) === i))
      .find(Boolean);
    if (parent) return parent.thread_id;
  }

  // Named after the first message of the conversation, which may not be here yet
  const root = parseReferences(message.references)[0] ?? ids[0] ?? message.message_id ?? id;
  const names = [message.message_id ?? id, root, ...ids].map((i) => generateThreadId(normalizeMessageId(i)));
  const existing = await findExistingThreadIds(accountId, names);
  return names.find((n) => existing.has(n)) ?? generateThreadId(normalizeMessageId(root));
}

export interface LocalMessage {
  id: string;
  message: ImapMessage;
  /** The label of the folder it belongs in. */
  folder: string;
  /** The conversation it was written in, for sent mail and drafts. */
  threadId?: string;
  /** Copied from another program: keeps its read state and stays in its folder. */
  imported?: boolean;
}

/** Store a message, or a newer version of one already stored. */
export async function storeLocalMessage(accountId: string, item: LocalMessage): Promise<ParsedMessage> {
  const { id, message, folder, imported } = item;
  const { parsed } = imapMessageToParsedMessage(message, accountId, folder);
  parsed.id = id;
  // Imported mail says for itself whether it was read
  parsed.isRead = imported ? message.is_read : folder !== "INBOX";

  const stored = await findMessageRefs(accountId, [id], []);
  const threadId =
    item.threadId ?? stored[0]?.thread_id ?? (await conversationFor(accountId, message, id));
  parsed.threadId = threadId;

  await withTransaction(async () => {
    const existing = await getThreadById(accountId, threadId);
    const others = existing
      ? (await getMessageRefsForThread(accountId, threadId)).filter((row) => row.id !== id)
      : [];
    const newest = !existing || parsed.date >= (existing.last_message_at ?? 0);
    const isRead = existing && others.length > 0 ? existing.is_read === 1 && parsed.isRead : parsed.isRead;

    await upsertThread({
      id: threadId,
      accountId,
      subject: others.length > 0 ? existing!.subject : parsed.subject,
      snippet: newest ? parsed.snippet : existing.snippet,
      lastMessageAt: newest ? parsed.date : (existing.last_message_at ?? parsed.date),
      messageCount: others.length + 1,
      isRead,
      isStarred: existing?.is_starred === 1 || parsed.isStarred,
      isImportant: existing?.is_important === 1,
      hasAttachments: existing?.has_attachments === 1 || parsed.hasAttachments,
    });

    const labels = new Set(existing ? await getThreadLabelIds(accountId, threadId) : []);
    labels.add(folder);
    if (parsed.isStarred) labels.add("STARRED");
    // A new reply brings a conversation back out of the bin
    if (folder === "INBOX" && !imported) {
      labels.delete("TRASH");
      labels.delete("SPAM");
    }
    if (isRead) labels.delete("UNREAD");
    else labels.add("UNREAD");
    await setThreadLabels(accountId, threadId, [...labels]);

    await upsertMessage({
      ...parsed,
      accountId,
      messageIdHeader: message.message_id,
      referencesHeader: message.references,
      inReplyToHeader: message.in_reply_to,
    });

    const db = await getDb();
    await db.execute("DELETE FROM attachments WHERE account_id = $1 AND message_id = $2", [accountId, id]);
    for (const att of parsed.attachments) {
      await upsertAttachment({
        id: `${id}_${att.gmailAttachmentId}`,
        messageId: id,
        accountId,
        filename: att.filename,
        mimeType: att.mimeType,
        size: att.size,
        gmailAttachmentId: att.gmailAttachmentId,
        contentId: att.contentId,
        isInline: att.isInline,
      });
    }
  });

  return parsed;
}
