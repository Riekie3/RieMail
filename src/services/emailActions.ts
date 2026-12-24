// Modified for RieMail by Rie Sources. See NOTICE.
import { useUIStore } from "@/stores/uiStore";
import { useAccountStore } from "@/stores/accountStore";
import { LOCAL_FOLDER_PREFIX } from "@/services/pop3/popStore";
import { useThreadStore } from "@/stores/threadStore";
import { getEmailProvider } from "@/services/email/providerFactory";
import { enqueuePendingOperation, deletePendingDraftCreate } from "@/services/db/pendingOperations";
import { useComposerStore } from "@/stores/composerStore";
import { classifyError } from "@/utils/networkErrors";
import { getDb } from "@/services/db/connection";
import { getMessageRefsForThread, type MessageRef } from "@/services/db/messages";
import { findSpecialFolder } from "@/services/imap/messageHelper";
import { navigateToThread, getSelectedThreadId } from "@/router/navigate";
import { COUNTS_CHANGED_EVENT } from "@/hooks/useUnreadCounts";

// ---------------------------------------------------------------------------
// Action types
// ---------------------------------------------------------------------------

export type EmailAction =
  | { type: "archive"; threadId: string; messageIds: string[] }
  | { type: "trash"; threadId: string; messageIds: string[] }
  | { type: "permanentDelete"; threadId: string; messageIds: string[] }
  | {
      type: "markRead";
      threadId: string;
      messageIds: string[];
      read: boolean;
    }
  | {
      type: "star";
      threadId: string;
      messageIds: string[];
      starred: boolean;
    }
  | {
      type: "spam";
      threadId: string;
      messageIds: string[];
      isSpam: boolean;
    }
  | {
      type: "moveToFolder";
      threadId: string;
      messageIds: string[];
      folderPath: string;
    }
  | { type: "addLabel"; threadId: string; labelId: string }
  | { type: "removeLabel"; threadId: string; labelId: string }
  | {
      type: "sendMessage";
      rawBase64Url: string;
      threadId?: string;
      /** The saved draft of this message, deleted once it has been sent. */
      draftId?: string;
      draftKey?: string;
    }
  | {
      type: "createDraft";
      rawBase64Url: string;
      threadId?: string;
      /** Names the message while its draft has no ID yet. */
      draftKey?: string;
    }
  | {
      type: "updateDraft";
      draftId: string;
      rawBase64Url: string;
      threadId?: string;
    }
  | { type: "deleteDraft"; draftId: string };

// ---------------------------------------------------------------------------
// Result type
// ---------------------------------------------------------------------------

export interface ActionResult {
  success: boolean;
  queued?: boolean;
  error?: string;
  data?: unknown;
}

// ---------------------------------------------------------------------------
// Optimistic UI helpers
// ---------------------------------------------------------------------------

function getNextThreadId(currentId: string): string | null {
  // Only auto-advance if the removed thread is the one being viewed
  const selectedId = getSelectedThreadId();
  if (selectedId !== currentId) return null;
  const { threads } = useThreadStore.getState();
  const idx = threads.findIndex((t) => t.id === currentId);
  if (idx === -1) return null;
  // Prefer next thread, fall back to previous
  const next = threads[idx + 1];
  if (next) return next.id;
  const prev = threads[idx - 1];
  if (prev) return prev.id;
  return null;
}

function applyOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "archive":
    case "trash":
    case "permanentDelete":
    case "spam":
    case "moveToFolder": {
      const nextId = getNextThreadId(action.threadId);
      store.removeThread(action.threadId);
      if (nextId) {
        navigateToThread(nextId);
      }
      break;
    }
    case "markRead":
      store.updateThread(action.threadId, { isRead: action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: action.starred });
      break;
    case "addLabel":
    case "removeLabel":
    case "sendMessage":
    case "createDraft":
    case "updateDraft":
    case "deleteDraft":
      // No universal optimistic update for these
      break;
  }
}

function revertOptimisticUpdate(action: EmailAction): void {
  const store = useThreadStore.getState();
  switch (action.type) {
    case "markRead":
      store.updateThread(action.threadId, { isRead: !action.read });
      break;
    case "star":
      store.updateThread(action.threadId, { isStarred: !action.starred });
      break;
    // For removes (archive/trash/spam/move), we can't easily restore the thread
    // to the list from here. The next sync will fix it.
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Local DB updates (so offline reads reflect changes)
// ---------------------------------------------------------------------------

/** A POP account's folders exist only on this PC. */
function isLocalAccount(accountId: string): boolean {
  return useAccountStore.getState().accounts.some((a) => a.id === accountId && a.provider === "pop3");
}

/** The local folder an action files a conversation in, "" for none. */
function localFolder(action: EmailAction): string | undefined {
  if (action.type === "archive") return "";
  if (action.type === "trash") return `${LOCAL_FOLDER_PREFIX}TRASH`;
  if (action.type === "spam") return `${LOCAL_FOLDER_PREFIX}${action.isSpam ? "SPAM" : "INBOX"}`;
  return undefined;
}

async function applyLocalDbUpdate(
  accountId: string,
  action: EmailAction,
): Promise<void> {
  const db = await getDb();
  if (isLocalAccount(accountId) && "threadId" in action && action.threadId) {
    const folderPath = localFolder(action);
    if (folderPath !== undefined) {
      action = { type: "moveToFolder", threadId: action.threadId, messageIds: [], folderPath };
    }
  }
  switch (action.type) {
    case "markRead":
      await db.execute(
        "UPDATE threads SET is_read = $1 WHERE account_id = $2 AND id = $3",
        [action.read ? 1 : 0, accountId, action.threadId],
      );
      // "is:unread" searches read the messages, and no sync brings their flags up to date
      await db.execute(
        "UPDATE messages SET is_read = $1 WHERE account_id = $2 AND thread_id = $3",
        [action.read ? 1 : 0, accountId, action.threadId],
      );
      break;
    case "star":
      await db.execute(
        "UPDATE threads SET is_starred = $1 WHERE account_id = $2 AND id = $3",
        [action.starred ? 1 : 0, accountId, action.threadId],
      );
      if (action.starred) {
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'STARRED')",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'STARRED'",
          [accountId, action.threadId],
        );
      }
      break;
    case "archive":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
        [accountId, action.threadId],
      );
      break;
    case "trash":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
        [accountId, action.threadId],
      );
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'TRASH')",
        [accountId, action.threadId],
      );
      break;
    case "permanentDelete":
      await db.execute(
        "DELETE FROM threads WHERE account_id = $1 AND id = $2",
        [accountId, action.threadId],
      );
      break;
    case "spam":
      if (action.isSpam) {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'INBOX'",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'SPAM')",
          [accountId, action.threadId],
        );
      } else {
        await db.execute(
          "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = 'SPAM'",
          [accountId, action.threadId],
        );
        await db.execute(
          "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, 'INBOX')",
          [accountId, action.threadId],
        );
      }
      break;
    case "moveToFolder":
      // A conversation is in one folder: leave the others, except for sent mail and drafts
      await db.execute(
        `DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id IN (
           SELECT id FROM labels WHERE account_id = $1 AND imap_folder_path IS NOT NULL
             AND id NOT IN ('SENT', 'DRAFT'))`,
        [accountId, action.threadId],
      );
      await db.execute(
        `INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id)
         SELECT $1, $2, id FROM labels WHERE account_id = $1 AND imap_folder_path = $3`,
        [accountId, action.threadId, action.folderPath],
      );
      break;
    case "addLabel":
      await db.execute(
        "INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id) VALUES ($1, $2, $3)",
        [accountId, action.threadId, action.labelId],
      );
      break;
    case "removeLabel":
      await db.execute(
        "DELETE FROM thread_labels WHERE account_id = $1 AND thread_id = $2 AND label_id = $3",
        [accountId, action.threadId, action.labelId],
      );
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Core execution
// ---------------------------------------------------------------------------

/** Drafts created from the queue, by the key of the message they hold. */
const createdDrafts = new Map<string, string>();

/** Drop a draft that is still waiting to be created. Never throws. */
export async function forgetQueuedDraft(accountId: string, draftKey: string): Promise<void> {
  try {
    await deletePendingDraftCreate(accountId, draftKey);
  } catch (err) {
    console.warn("Could not remove a queued draft:", err);
  }
}

function getResourceId(action: EmailAction): string {
  // Lets the next save of the same message replace this one
  if (action.type === "createDraft" && action.draftKey) return action.draftKey;
  if ("threadId" in action && action.threadId) return action.threadId;
  if ("draftId" in action && action.draftId) return action.draftId;
  return crypto.randomUUID();
}

function actionToParams(action: EmailAction): Record<string, unknown> {
  // Strip the type field — it's stored separately as operation_type
  const { type: _, ...rest } = action;
  return rest;
}

async function executeViaProvider(
  accountId: string,
  action: EmailAction,
): Promise<unknown> {
  const provider = await getEmailProvider(accountId);
  switch (action.type) {
    case "archive":
      return provider.archive(action.threadId, action.messageIds);
    case "trash":
      return provider.trash(action.threadId, action.messageIds);
    case "permanentDelete":
      return provider.permanentDelete(action.threadId, action.messageIds);
    case "markRead":
      return provider.markRead(
        action.threadId,
        action.messageIds,
        action.read,
      );
    case "star":
      return provider.star(
        action.threadId,
        action.messageIds,
        action.starred,
      );
    case "spam":
      return provider.spam(
        action.threadId,
        action.messageIds,
        action.isSpam,
      );
    case "moveToFolder":
      return provider.moveToFolder(
        action.threadId,
        action.messageIds,
        action.folderPath,
      );
    case "addLabel":
      return provider.addLabel(action.threadId, action.labelId);
    case "removeLabel":
      return provider.removeLabel(action.threadId, action.labelId);
    case "sendMessage": {
      const sent = await provider.sendMessage(action.rawBase64Url, action.threadId);
      // Only now: a send that is refused, even after waiting in the queue, keeps its draft
      const draftId = action.draftId ?? (action.draftKey ? createdDrafts.get(action.draftKey) : undefined);
      if (draftId) await discardSentDraft(accountId, draftId);
      else if (action.draftKey) await forgetQueuedDraft(accountId, action.draftKey);
      return sent;
    }
    case "createDraft":
      return provider.createDraft(action.rawBase64Url, action.threadId);
    case "updateDraft":
      return provider.updateDraft(
        action.draftId,
        action.rawBase64Url,
        action.threadId,
      );
    case "deleteDraft":
      return provider.deleteDraft(action.draftId);
  }
}

/** Never throws: the message has gone out, and reporting a failure would get it sent twice. */
async function discardSentDraft(accountId: string, draftId: string): Promise<void> {
  try {
    await executeEmailAction(accountId, { type: "deleteDraft", draftId });
  } catch (err) {
    console.warn(`Could not delete draft ${draftId} of a sent message:`, err);
  }
}

/**
 * Which messages of a conversation an action is for, when the caller named none.
 * Mail servers act on messages, and the screens only know conversations.
 */
async function threadMessageIds(
  accountId: string,
  action: Extract<EmailAction, { messageIds: string[] }>,
): Promise<string[]> {
  const rows: MessageRef[] = await getMessageRefsForThread(accountId, action.threadId);
  const special = async (use: string, name: string) =>
    (await findSpecialFolder(accountId, use)) ?? name;
  // A row with no folder is not filed on a server that way, so it is never left out
  const only = (folders: string[]) =>
    rows.filter((r) => !r.imap_folder || folders.includes(r.imap_folder));
  const exceptSent = async () => {
    const sent = await special("\\Sent", "Sent");
    const others = rows.filter((r) => r.imap_folder !== sent);
    return others.length > 0 ? others : rows;
  };

  let chosen = rows;
  switch (action.type) {
    case "archive":
      chosen = only(["INBOX"]);
      break;
    case "trash":
    case "moveToFolder":
      chosen = await exceptSent();
      break;
    case "spam":
      chosen = only([action.isSpam ? "INBOX" : await special("\\Junk", "Junk")]);
      break;
    case "permanentDelete":
      // A POP conversation is here as a whole, and goes as a whole
      if (isLocalAccount(accountId)) break;
      // Never destroy mail that is still filed somewhere else
      chosen = only([await special("\\Trash", "Trash"), await special("\\Junk", "Junk")]);
      break;
  }
  return chosen.map((r) => r.id);
}

export async function executeEmailAction(
  accountId: string,
  action: EmailAction,
): Promise<ActionResult> {
  // Looked up first: deleting a conversation here removes its messages
  if ("messageIds" in action && action.messageIds.length === 0) {
    try {
      action = { ...action, messageIds: await threadMessageIds(accountId, action) };
    } catch (err) {
      console.warn("Could not look up the messages of a conversation:", err);
    }
  }

  // 1. Optimistic UI update
  applyOptimisticUpdate(action);

  // 2. Local DB update
  try {
    await applyLocalDbUpdate(accountId, action);
  } catch (err) {
    console.warn("Local DB update failed:", err);
  }
  if ("threadId" in action && action.type !== "sendMessage" && action.type !== "createDraft"
    && action.type !== "updateDraft") {
    window.dispatchEvent(new Event(COUNTS_CHANGED_EVENT));
  }

  // 3. If offline, queue. What needs no server is done either way.
  const needsServer = !(isLocalAccount(accountId) && action.type !== "sendMessage");
  if (!useUIStore.getState().isOnline && needsServer) {
    await enqueuePendingOperation(
      accountId,
      action.type,
      getResourceId(action),
      actionToParams(action),
    );
    return { success: true, queued: true };
  }

  // 4. Try online execution
  try {
    const data = await executeViaProvider(accountId, action);
    return { success: true, data };
  } catch (err) {
    const classified = classifyError(err);

    if (classified.isRetryable) {
      // Queue for retry
      await enqueuePendingOperation(
        accountId,
        action.type,
        getResourceId(action),
        actionToParams(action),
      );
      return { success: true, queued: true };
    }

    // Permanent error — revert optimistic update
    revertOptimisticUpdate(action);
    console.error(`Email action ${action.type} failed permanently:`, err);
    return { success: false, error: classified.message };
  }
}

// ---------------------------------------------------------------------------
// Execute a queued operation (used by queue processor)
// ---------------------------------------------------------------------------

export async function executeQueuedAction(
  accountId: string,
  operationType: string,
  params: Record<string, unknown>,
): Promise<void> {
  const action = { type: operationType, ...params } as EmailAction;
  const result = await executeViaProvider(accountId, action);

  if (action.type === "createDraft" && action.draftKey) {
    const draftId = (result as { draftId?: string } | undefined)?.draftId;
    if (!draftId) return;
    createdDrafts.set(action.draftKey, draftId);
    // A message still being written must update this draft, not create another
    const composer = useComposerStore.getState();
    if (composer.draftKey === action.draftKey && !composer.draftId) composer.setDraftId(draftId);
  }
}

// ---------------------------------------------------------------------------
// Convenience wrappers
// ---------------------------------------------------------------------------

export function archiveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "archive",
    threadId,
    messageIds,
  });
}

export function trashThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "trash",
    threadId,
    messageIds,
  });
}

export function permanentDeleteThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "permanentDelete",
    threadId,
    messageIds,
  });
}

export function markThreadRead(
  accountId: string,
  threadId: string,
  messageIds: string[],
  read: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "markRead",
    threadId,
    messageIds,
    read,
  });
}

export function starThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  starred: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "star",
    threadId,
    messageIds,
    starred,
  });
}

export function spamThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  isSpam: boolean,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "spam",
    threadId,
    messageIds,
    isSpam,
  });
}

export function moveThread(
  accountId: string,
  threadId: string,
  messageIds: string[],
  folderPath: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "moveToFolder",
    threadId,
    messageIds,
    folderPath,
  });
}

/** Move a conversation to a folder, or on Gmail to a label, named by its label ID. */
export async function moveThreadToLabel(
  accountId: string,
  threadId: string,
  labelId: string,
): Promise<ActionResult> {
  const db = await getDb();
  const rows = await db.select<{ imap_folder_path: string | null }[]>(
    "SELECT imap_folder_path FROM labels WHERE account_id = $1 AND id = $2",
    [accountId, labelId],
  );
  const path = rows[0]?.imap_folder_path;
  if (path) return moveThread(accountId, threadId, [], path);

  const added = await addThreadLabel(accountId, threadId, labelId);
  if (!added.success || labelId === "INBOX") return added;
  return removeThreadLabel(accountId, threadId, "INBOX");
}

export function addThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "addLabel",
    threadId,
    labelId,
  });
}

export function removeThreadLabel(
  accountId: string,
  threadId: string,
  labelId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "removeLabel",
    threadId,
    labelId,
  });
}

export async function sendEmail(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
  draftId?: string,
  draftKey?: string,
): Promise<ActionResult> {
  const result = await executeEmailAction(accountId, {
    type: "sendMessage",
    rawBase64Url,
    threadId,
    draftId,
    draftKey,
  });

  // Notify the UI to refresh (so sent message appears in Sent folder)
  if (result.success) {
    window.dispatchEvent(new Event("riemail-sync-done"));
  }

  return result;
}

export async function createDraft(
  accountId: string,
  rawBase64Url: string,
  threadId?: string,
  draftKey?: string,
): Promise<ActionResult> {
  // An earlier save of this message that is still waiting is replaced by this one
  if (draftKey) await forgetQueuedDraft(accountId, draftKey);
  return executeEmailAction(accountId, {
    type: "createDraft",
    rawBase64Url,
    threadId,
    draftKey,
  });
}

export function updateDraft(
  accountId: string,
  draftId: string,
  rawBase64Url: string,
  threadId?: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, {
    type: "updateDraft",
    draftId,
    rawBase64Url,
    threadId,
  });
}

export function deleteDraft(
  accountId: string,
  draftId: string,
): Promise<ActionResult> {
  return executeEmailAction(accountId, { type: "deleteDraft", draftId });
}
