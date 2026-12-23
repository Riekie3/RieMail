// Modified for RieMail by Rie Sources. See NOTICE.
/**
 * Store the messages found by an IMAP delta sync, and remove those it finds
 * deleted on the server.
 *
 * A delta sync only sees new messages, so each one has to be filed into the
 * conversation already on this PC, and that conversation updated from what it
 * held before plus what arrived.
 */
import type { ImapConfig, ImapMessage } from "./tauriCommands";
import { imapSearchAllUids } from "./tauriCommands";
import type { ParsedMessage } from "../gmail/messageParser";
import {
  upsertMessage,
  deleteMessage,
  findMessageRefs,
  getMessageRefsForThread,
  getImapUidsForFolder,
  clearImapUids,
  type MessageRef,
} from "../db/messages";
import {
  upsertThread,
  setThreadLabels,
  deleteThread,
  getThreadById,
  getThreadLabelIds,
  findExistingThreadIds,
} from "../db/threads";
import { upsertAttachment, getAttachmentsForMessage } from "../db/attachments";
import { withTransaction } from "../db/connection";
import { getPendingOpsForResource } from "../db/pendingOperations";
import {
  generateThreadId,
  parseReferences,
  type ThreadableMessage,
  type ThreadGroup,
} from "../threading/threadBuilder";

/** Number of conversations to write per transaction. */
const THREAD_BATCH_SIZE = 100;

/** ID prefix of the copy `ImapSmtpProvider` saves right after sending. */
const LOCAL_SENT_PREFIX = "imap-sent-";

export interface DeltaBatch {
  accountId: string;
  config: ImapConfig;
  /** New messages grouped among themselves by `buildThreads`. */
  threadGroups: ThreadGroup[];
  threadable: ThreadableMessage[];
  parsed: Map<string, ParsedMessage>;
  imapMessages: Map<string, ImapMessage>;
  /** Message-ID → labels of every folder copy in this batch. */
  labelsByRfcId: Map<string, Set<string>>;
  folderLabels: Map<string, string>;
  /** Folders whose UIDs the server has reassigned. */
  renumberedFolders: Set<string>;
  /** Filled with the messages this PC did not have, in any folder. */
  arrivals?: ParsedMessage[];
}

/** Message-IDs are saved with or without angle brackets depending on the source. */
export function normalizeMessageId(id: string): string {
  return id.trim().replace(/^<|>$/g, "");
}

/** The messages a message replies to, closest first. */
function referencedIds(message: ThreadableMessage): string[] {
  const ids = [
    ...parseReferences(message.inReplyTo),
    ...parseReferences(message.references).reverse(),
  ];
  return [...new Set(ids.map(normalizeMessageId))];
}

// ---------------------------------------------------------------------------
// What is already on this PC
// ---------------------------------------------------------------------------

interface LocalIndex {
  byId: Map<string, MessageRef>;
  byRfcId: Map<string, MessageRef[]>;
  threadIds: Set<string>;
}

async function indexLocalMail(batch: DeltaBatch): Promise<LocalIndex> {
  const rfcIds = new Set<string>();
  for (const message of batch.threadable) {
    rfcIds.add(normalizeMessageId(message.messageId));
    for (const id of referencedIds(message)) rfcIds.add(id);
  }

  const rows = await findMessageRefs(
    batch.accountId,
    batch.threadable.map((m) => m.id),
    [...rfcIds].flatMap((id) => [id, `<${id}>`]),
  );

  const byId = new Map<string, MessageRef>();
  const byRfcId = new Map<string, MessageRef[]>();
  for (const row of rows.sort((a, b) => a.date - b.date)) {
    if (byId.has(row.id)) continue;
    byId.set(row.id, row);
    if (!row.message_id_header) continue;
    const rfcId = normalizeMessageId(row.message_id_header);
    byRfcId.set(rfcId, [...(byRfcId.get(rfcId) ?? []), row]);
  }

  const threadIds = await findExistingThreadIds(batch.accountId, [
    ...batch.threadGroups.map((g) => g.threadId),
    ...[...rfcIds].map(generateThreadId),
  ]);

  return { byId, byRfcId, threadIds };
}

// ---------------------------------------------------------------------------
// Which conversation each new message belongs to
// ---------------------------------------------------------------------------

/** The existing conversation a message's own headers point to, if any. */
function findConversation(message: ThreadableMessage, local: LocalIndex): string | undefined {
  const ownId = normalizeMessageId(message.messageId);
  const refs = referencedIds(message);

  // Already stored, or stored as another copy.
  const stored = local.byId.get(message.id) ?? local.byRfcId.get(ownId)?.[0];
  if (stored) return stored.thread_id;

  for (const ref of refs) {
    const parent = local.byRfcId.get(ref)?.[0];
    if (parent) return parent.thread_id;
  }

  // A conversation named after a message we don't hold, e.g. its first message
  // is older than the sync period, or arrives after the reply to it.
  return [ownId, ...refs].map(generateThreadId).find((id) => local.threadIds.has(id));
}

/**
 * Map each new message to a thread ID. Existing conversations are only joined
 * through message headers, never through a matching subject.
 */
function placeMessages(batch: DeltaBatch, local: LocalIndex): Map<string, string> {
  const threadable = new Map(batch.threadable.map((m) => [m.id, m]));

  // Link new messages that reply to each other or to the same message.
  const parents = new Map<string, string>();
  const rootOf = (id: string): string => {
    const parent = parents.get(id);
    if (parent === undefined || parent === id) return id;
    const root = rootOf(parent);
    parents.set(id, root);
    return root;
  };
  for (const message of batch.threadable) {
    const ownId = normalizeMessageId(message.messageId);
    for (const ref of referencedIds(message)) {
      parents.set(rootOf(ref), rootOf(ownId));
    }
  }

  const direct = new Map<string, string>();
  const viaRelative = new Map<string, string>();
  for (const message of batch.threadable) {
    const found = findConversation(message, local);
    if (!found) continue;
    direct.set(message.id, found);
    viaRelative.set(rootOf(normalizeMessageId(message.messageId)), found);
  }

  const placement = new Map<string, string>();
  for (const group of batch.threadGroups) {
    const unplaced: ThreadableMessage[] = [];
    const joined = new Set<string>();

    for (const id of group.messageIds) {
      const message = threadable.get(id);
      if (!message) continue;
      const target =
        direct.get(id) ?? viaRelative.get(rootOf(normalizeMessageId(message.messageId)));
      if (target) {
        placement.set(id, target);
        joined.add(target);
      } else {
        unplaced.push(message);
      }
    }

    const first = unplaced[0];
    if (!first) continue;
    const taken = joined.has(group.threadId) || local.threadIds.has(group.threadId);
    const newThreadId = taken
      ? generateThreadId(normalizeMessageId(first.messageId))
      : group.threadId;
    for (const message of unplaced) placement.set(message.id, newThreadId);
  }

  return placement;
}

// ---------------------------------------------------------------------------
// Stored rows that the new messages replace
// ---------------------------------------------------------------------------

/**
 * Find stored copies to drop: the local copy of a sent message once the server
 * copy is here, and messages that have since moved to another folder.
 * A copy that is still on the server is kept.
 */
async function findReplacedRows(batch: DeltaBatch, local: LocalIndex): Promise<MessageRef[]> {
  const incomingIds = new Set(batch.threadable.map((m) => m.id));
  const folderUids = new Map<string, Set<number> | null>();

  async function isGone(folder: string, uid: number): Promise<boolean> {
    let uids = folderUids.get(folder);
    if (uids === undefined) {
      try {
        uids = new Set(await imapSearchAllUids(batch.config, folder));
      } catch (err) {
        console.warn(`[imapSync] Could not check ${folder} for moved messages:`, err);
        uids = null;
      }
      folderUids.set(folder, uids);
    }
    return uids !== null && !uids.has(uid);
  }

  const replaced = new Map<string, MessageRef>();
  for (const message of batch.threadable) {
    for (const row of local.byRfcId.get(normalizeMessageId(message.messageId)) ?? []) {
      if (incomingIds.has(row.id) || replaced.has(row.id)) continue;

      if (row.id.startsWith(LOCAL_SENT_PREFIX)) {
        replaced.set(row.id, row);
      } else if (row.imap_folder !== null && row.imap_uid !== null) {
        if (
          batch.renumberedFolders.has(row.imap_folder) ||
          (await isGone(row.imap_folder, row.imap_uid))
        ) {
          replaced.set(row.id, row);
        }
      }
    }
  }

  return [...replaced.values()];
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

async function saveMessage(
  accountId: string,
  parsed: ParsedMessage,
  imapMsg: ImapMessage | undefined,
): Promise<void> {
  await upsertMessage({
    id: parsed.id,
    accountId,
    threadId: parsed.threadId,
    fromAddress: parsed.fromAddress,
    fromName: parsed.fromName,
    toAddresses: parsed.toAddresses,
    ccAddresses: parsed.ccAddresses,
    bccAddresses: parsed.bccAddresses,
    replyTo: parsed.replyTo,
    subject: parsed.subject,
    snippet: parsed.snippet,
    date: parsed.date,
    isRead: parsed.isRead,
    isStarred: parsed.isStarred,
    bodyHtml: parsed.bodyHtml,
    bodyText: parsed.bodyText,
    rawSize: parsed.rawSize,
    internalDate: parsed.internalDate,
    listUnsubscribe: parsed.listUnsubscribe,
    listUnsubscribePost: parsed.listUnsubscribePost,
    authResults: parsed.authResults,
    messageIdHeader: imapMsg?.message_id ?? null,
    referencesHeader: imapMsg?.references ?? null,
    inReplyToHeader: imapMsg?.in_reply_to ?? null,
    imapUid: imapMsg?.uid ?? null,
    imapFolder: imapMsg?.folder ?? null,
  });

  for (const att of parsed.attachments) {
    await upsertAttachment({
      id: `${parsed.id}_${att.gmailAttachmentId}`,
      messageId: parsed.id,
      accountId,
      filename: att.filename,
      mimeType: att.mimeType,
      size: att.size,
      gmailAttachmentId: att.gmailAttachmentId,
      contentId: att.contentId,
      isInline: att.isInline,
    });
  }
}

/** Write one conversation: drop replaced rows, add new ones, update the summary. */
async function writeThread(
  batch: DeltaBatch,
  local: LocalIndex,
  threadId: string,
  incoming: ParsedMessage[],
  replaced: MessageRef[],
  hasPendingOps: boolean,
): Promise<void> {
  const { accountId } = batch;
  const existing = await getThreadById(accountId, threadId);
  const stored = existing ? await getMessageRefsForThread(accountId, threadId) : [];

  const superseded = new Set([...replaced.map((r) => r.id), ...incoming.map((m) => m.id)]);
  const others = stored.filter((row) => !superseded.has(row.id));

  for (const row of replaced) {
    await deleteMessage(accountId, row.id);
  }

  const messages = [
    ...others,
    ...incoming.map((m) => ({
      subject: m.subject,
      snippet: m.snippet,
      date: m.date,
      imap_folder: batch.imapMessages.get(m.id)?.folder ?? null,
    })),
  ].sort((a, b) => a.date - b.date);

  const first = messages[0];
  const last = messages[messages.length - 1];
  if (!first || !last) {
    await deleteThread(accountId, threadId);
    return;
  }

  const labels = new Set<string>();
  for (const message of incoming) {
    for (const label of message.labelIds) labels.add(label);
    const rfcId = batch.imapMessages.get(message.id)?.message_id;
    for (const label of (rfcId && batch.labelsByRfcId.get(rfcId)) || []) labels.add(label);
  }

  let isRead = incoming.every((m) => m.isRead);
  let isStarred = incoming.some((m) => m.isStarred);
  let hasAttachments = incoming.some((m) => m.hasAttachments);

  // Keep what this PC already knows about the conversation, including changes
  // not yet sent to the server. Only when the server sends the whole
  // conversation again do its values replace ours.
  const serverHasEverything =
    incoming.length > 0 && others.length === 0 && replaced.length === 0 && !hasPendingOps;

  if (existing && !serverHasEverything) {
    // Copies of mail we already hold don't change read or starred state.
    const arrivals = incoming.filter((m) => {
      const rfcId = batch.imapMessages.get(m.id)?.message_id;
      return !local.byId.has(m.id) && !(rfcId && local.byRfcId.has(normalizeMessageId(rfcId)));
    });
    isRead = existing.is_read === 1 && arrivals.every((m) => m.isRead);
    isStarred = existing.is_starred === 1 || arrivals.some((m) => m.isStarred);
    hasAttachments = existing.has_attachments === 1 || hasAttachments;

    const kept = new Set(await getThreadLabelIds(accountId, threadId));
    // Drop the label of a folder that the last message has moved out of.
    for (const row of replaced) {
      if (row.imap_folder && !messages.some((m) => m.imap_folder === row.imap_folder)) {
        const label = batch.folderLabels.get(row.imap_folder);
        if (label) kept.delete(label);
      }
    }
    for (const label of kept) labels.add(label);

    if (isRead) labels.delete("UNREAD");
    else labels.add("UNREAD");
    if (isStarred) labels.add("STARRED");
    else labels.delete("STARRED");
  }

  await upsertThread({
    id: threadId,
    accountId,
    subject: first.subject,
    snippet: last.snippet,
    lastMessageAt: last.date,
    messageCount: messages.length,
    isRead,
    isStarred,
    isImportant: existing?.is_important === 1,
    hasAttachments,
  });
  await setThreadLabels(accountId, threadId, [...labels]);

  // Sequentially, to avoid concurrent DB writes
  for (const message of incoming) {
    await saveMessage(accountId, message, batch.imapMessages.get(message.id));
  }
}

export async function storeDeltaMessages(batch: DeltaBatch): Promise<ParsedMessage[]> {
  const local = await indexLocalMail(batch);
  const placement = placeMessages(batch, local);
  const replacedRows = await findReplacedRows(batch, local);

  // Rows the resync does not bring back keep no UID: they may be older than
  // the sync period, and must not later count as deleted.
  for (const folder of batch.renumberedFolders) {
    await clearImapUids(batch.accountId, folder);
  }

  const changes = new Map<string, { incoming: ParsedMessage[]; replaced: MessageRef[] }>();
  const changeFor = (threadId: string) => {
    let change = changes.get(threadId);
    if (!change) {
      change = { incoming: [], replaced: [] };
      changes.set(threadId, change);
    }
    return change;
  };

  const isHeld = (id: string) => {
    const rfcId = batch.imapMessages.get(id)?.message_id;
    return local.byId.has(id) || !!(rfcId && local.byRfcId.has(normalizeMessageId(rfcId)));
  };

  const storedMessages: ParsedMessage[] = [];
  for (const [id, threadId] of placement) {
    const message = batch.parsed.get(id);
    if (!message) continue;
    message.threadId = threadId;
    changeFor(threadId).incoming.push(message);
    storedMessages.push(message);
    if (!isHeld(id)) batch.arrivals?.push(message);
  }
  for (const row of replacedRows) {
    changeFor(row.thread_id).replaced.push(row);
  }

  const entries = [...changes];
  for (let i = 0; i < entries.length; i += THREAD_BATCH_SIZE) {
    const slice = entries.slice(i, i + THREAD_BATCH_SIZE);

    // Checked outside the transaction
    const pending = new Set<string>();
    for (const [threadId] of slice) {
      const ops = await getPendingOpsForResource(batch.accountId, threadId);
      if (ops.length > 0) pending.add(threadId);
    }

    await withTransaction(async () => {
      for (const [threadId, change] of slice) {
        await writeThread(
          batch,
          local,
          threadId,
          change.incoming,
          change.replaced,
          pending.has(threadId),
        );
      }
    });
  }

  return storedMessages;
}

// ---------------------------------------------------------------------------
// Messages deleted on the server
// ---------------------------------------------------------------------------

/**
 * Message rows missing at the last check, per account. Only a second miss
 * removes one: a message moved while the folders were being checked can be
 * listed in neither, and the next sync finds it again.
 */
const missingLastCheck = new Map<string, Set<string>>();

export function forgetMissingMessages(): void {
  missingLastCheck.clear();
}

/** Remove messages from one conversation and bring its summary up to date. */
async function removeFromThread(
  accountId: string,
  threadId: string,
  removed: MessageRef[],
  folderLabels: Map<string, string>,
): Promise<void> {
  const existing = await getThreadById(accountId, threadId);
  const gone = new Set(removed.map((row) => row.id));
  const left = (await getMessageRefsForThread(accountId, threadId)).filter(
    (row) => !gone.has(row.id),
  );

  for (const row of removed) {
    await deleteMessage(accountId, row.id);
  }

  if (!existing) return;
  const first = left[0];
  const last = left[left.length - 1];
  if (!first || !last) {
    await deleteThread(accountId, threadId);
    return;
  }

  // Unread and starred only change if the removed mail was what carried them
  const isRead =
    existing.is_read === 1 ||
    (removed.some((row) => !row.is_read) && left.every((row) => row.is_read));
  const isStarred =
    existing.is_starred === 1 &&
    (left.some((row) => row.is_starred) || !removed.some((row) => row.is_starred));

  let hasAttachments = false;
  if (existing.has_attachments === 1) {
    for (const row of left) {
      hasAttachments = (await getAttachmentsForMessage(accountId, row.id)).length > 0;
      if (hasAttachments) break;
    }
  }

  const labels = new Set(await getThreadLabelIds(accountId, threadId));
  const labelOf = (row: MessageRef) =>
    row.id.startsWith(LOCAL_SENT_PREFIX) ? "SENT" : folderLabels.get(row.imap_folder ?? "");
  const stillUsed = new Set(left.map(labelOf));
  for (const row of removed) {
    const label = labelOf(row);
    if (label && !stillUsed.has(label)) labels.delete(label);
  }
  if (isRead) labels.delete("UNREAD");
  else labels.add("UNREAD");
  if (isStarred) labels.add("STARRED");
  else labels.delete("STARRED");

  await upsertThread({
    id: threadId,
    accountId,
    subject: first.subject,
    snippet: last.snippet,
    lastMessageAt: last.date,
    messageCount: left.length,
    isRead,
    isStarred,
    isImportant: existing.is_important === 1,
    hasAttachments,
  });
  await setThreadLabels(accountId, threadId, [...labels]);
}

/**
 * Remove stored messages that are no longer on the server. `folderUids` must
 * only hold complete listings: anything a listing leaves out counts as deleted.
 */
export async function removeDeletedMessages(
  accountId: string,
  folderUids: Map<string, number[]>,
  folderLabels: Map<string, string>,
): Promise<void> {
  const missingBefore = missingLastCheck.get(accountId);
  const missing = new Set<string>();
  const confirmed: string[] = [];

  for (const [folder, uids] of folderUids) {
    const onServer = new Set(uids);
    for (const row of await getImapUidsForFolder(accountId, folder)) {
      if (onServer.has(row.imap_uid)) continue;
      if (missingBefore?.has(row.id)) confirmed.push(row.id);
      else missing.add(row.id);
    }
  }
  missingLastCheck.set(accountId, missing);
  if (confirmed.length === 0) return;

  const byThread = new Map<string, MessageRef[]>();
  for (const row of await findMessageRefs(accountId, confirmed, [])) {
    byThread.set(row.thread_id, [...(byThread.get(row.thread_id) ?? []), row]);
  }

  const entries = [...byThread];
  for (let i = 0; i < entries.length; i += THREAD_BATCH_SIZE) {
    // Checked outside the transaction. A change still waiting to be sent may
    // need the message, so it stays until that is done.
    const ready: [string, MessageRef[]][] = [];
    for (const [threadId, rows] of entries.slice(i, i + THREAD_BATCH_SIZE)) {
      const ops = await getPendingOpsForResource(accountId, threadId);
      if (ops.length === 0) ready.push([threadId, rows]);
      else for (const row of rows) missing.add(row.id);
    }

    await withTransaction(async () => {
      for (const [threadId, rows] of ready) {
        await removeFromThread(accountId, threadId, rows, folderLabels);
      }
    });
  }
}
