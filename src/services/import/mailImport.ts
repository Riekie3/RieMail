/**
 * What every import from another program does: put a folder of messages into an
 * account's matching folder, a batch at a time, without repeating what is there.
 */
import { invoke } from "@tauri-apps/api/core";
import { getLabelsForAccount, upsertLabel } from "../db/labels";
import { findMessageRefs } from "../db/messages";
import { getThreadLabelIds } from "../db/threads";
import { generateThreadId } from "../threading/threadBuilder";
import { normalizeMessageId } from "../imap/deltaStore";
import { storeLocalMessage, IMPORTED_MARK, LOCAL_FOLDER_PREFIX } from "../pop3/popStore";
import type { ImapMessage } from "../imap/tauriCommands";

const BATCH = 50;

export interface ImportBatch {
  messages: { id: string; message: ImapMessage }[];
  problems: string[];
}

export interface ImportFolder {
  /** Tells this folder from every other one that could be imported. */
  key: string;
  /** With "/" between levels. */
  name: string;
  messages: number;
  read: (offset: number, limit: number, idPrefix: string) => Promise<ImportBatch>;
}

const STANDARD: Record<string, string> = {
  inbox: "INBOX",
  "sent items": "SENT",
  drafts: "DRAFT",
  "junk e-mail": "SPAM",
  "junk email": "SPAM",
  "deleted items": "TRASH",
};

/** Deleted mail goes last, so that no other mail joins a conversation in the bin. */
function order(folder: ImportFolder): number {
  const label = STANDARD[folder.name.toLowerCase()];
  return label === "TRASH" ? 2 : label === "SPAM" ? 1 : 0;
}

async function labelFor(accountId: string, name: string): Promise<string> {
  const standard = STANDARD[name.toLowerCase()];
  if (standard) return standard;

  const shown = name.replace(/^inbox\//i, "");
  const existing = (await getLabelsForAccount(accountId)).find((l) => l.name === shown);
  if (existing) return existing.id;

  const id = `folder-${crypto.randomUUID()}`;
  await upsertLabel({
    id,
    accountId,
    name: shown,
    type: "user",
    imapFolderPath: `${LOCAL_FOLDER_PREFIX}${id}`,
  });
  return id;
}

/** Whether the same message is already in that folder, brought in some other way. */
async function alreadyThere(accountId: string, id: string, messageId: string | null, label: string): Promise<boolean> {
  if (!messageId) return false;
  const header = normalizeMessageId(messageId);
  for (const row of await findMessageRefs(accountId, [], [header, `<${header}>`])) {
    if (row.id !== id && (await getThreadLabelIds(accountId, row.thread_id)).includes(label)) return true;
  }
  return false;
}

export async function importFolders(
  accountId: string,
  dataFilePath: string,
  folders: ImportFolder[],
  onBatch?: (handled: number) => void,
): Promise<{ messages: number; problems: string[] }> {
  const result = { messages: 0, problems: [] as string[] };

  for (const folder of [...folders].sort((a, b) => order(a) - order(b))) {
    const label = await labelFor(accountId, folder.name);
    // The same folder gives the same IDs, so importing twice adds nothing
    const prefix = `${label === "DRAFT" ? "pop-draft-" : ""}${IMPORTED_MARK}${accountId}-${generateThreadId(folder.key)}-`;

    for (let offset = 0; offset < folder.messages; offset += BATCH) {
      const batch = await folder.read(offset, BATCH, prefix);
      const repeated: string[] = [];
      for (const { id, message } of batch.messages) {
        if (await alreadyThere(accountId, id, message.message_id, label)) {
          repeated.push(id);
          continue;
        }
        await storeLocalMessage(accountId, { id, message, folder: label, imported: true });
        result.messages++;
      }
      if (repeated.length > 0) {
        await invoke("data_file_delete_raw", { path: dataFilePath, accountId, messageIds: repeated });
      }
      result.problems.push(...batch.problems);
      onBatch?.(Math.min(BATCH, folder.messages - offset));
    }
  }

  return result;
}
