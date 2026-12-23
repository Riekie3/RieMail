/**
 * Download new mail of a POP account, then delete from the server what the
 * account's setting says to, and only once it is safely in the data file.
 */
import { invoke } from "@tauri-apps/api/core";
import { getAccount, updateAccountSyncState, type DbAccount } from "../db/accounts";
import { getDb } from "../db/connection";
import { dataFileOfAccount, flushDataFiles } from "../dataFiles";
import { buildImapConfig } from "../imap/imapConfigBuilder";
import type { ImapMessage } from "../imap/tauriCommands";
import { handleNewMail } from "../newMail";
import type { ParsedMessage } from "../gmail/messageParser";
import { createPopFolders, storeLocalMessage, IMPORTED_MARK } from "./popStore";
import { findMessageRefs } from "../db/messages";
import { normalizeMessageId } from "../imap/deltaStore";

const BATCH = 20;

interface PopFetchResult {
  messages: { id: string; uidl: string; message: ImapMessage }[];
  remaining: number;
  serverUidls: string[];
  problems: string[];
}

export async function syncPopAccount(accountId: string): Promise<void> {
  const account = await getAccount(accountId);
  if (!account) throw new Error("Account not found");
  const file = await dataFileOfAccount(accountId);
  if (!file) {
    throw new Error("This POP account has no data file. Choose one in Settings, under Accounts.");
  }
  await createPopFolders(accountId);

  const db = await getDb();
  const config = buildImapConfig(account);
  const rows = await db.select<{ uidl: string }[]>(
    "SELECT uidl FROM pop3_uidls WHERE account_id = $1",
    [accountId],
  );
  const known = new Set(rows.map((r) => r.uidl));
  // Old mail arriving with a new account is not news
  const firstDownload = !account.history_id;
  const arrivals: ParsedMessage[] = [];

  for (;;) {
    const result = await invoke<PopFetchResult>("pop3_fetch", {
      config,
      dataFile: file.path,
      accountId,
      knownUidls: [...known],
      limit: BATCH,
    });
    const repeated: string[] = [];
    for (const { id, uidl, message } of result.messages) {
      const imported = await isImported(accountId, message.message_id);
      if (imported) repeated.push(id);
      const parsed = imported ? null : await storeLocalMessage(accountId, { id, message, folder: "INBOX" });
      await db.execute(
        `INSERT OR REPLACE INTO pop3_uidls (account_id, uidl, message_id, downloaded_at)
         VALUES ($1, $2, $3, unixepoch())`,
        [accountId, uidl, id],
      );
      known.add(uidl);
      if (!firstDownload && parsed) arrivals.push(parsed);
    }
    if (repeated.length > 0) {
      await invoke("data_file_delete_raw", { path: file.path, accountId, messageIds: repeated });
    }
    for (const problem of result.problems) console.warn(`[pop3] ${problem}`);

    if (result.messages.length === 0 || result.remaining === 0) {
      await deleteFromServer(account, config, result.serverUidls);
      break;
    }
    window.dispatchEvent(new Event("riemail-sync-done"));
  }

  await updateAccountSyncState(accountId, "pop3");
  await handleNewMail(accountId, arrivals);
}

/** Whether an imported copy of this message is already here. */
async function isImported(accountId: string, messageId: string | null): Promise<boolean> {
  if (!messageId) return false;
  const id = normalizeMessageId(messageId);
  const rows = await findMessageRefs(accountId, [], [id, `<${id}>`]);
  return rows.some((row) => row.id.includes(IMPORTED_MARK));
}

async function deleteFromServer(
  account: DbAccount,
  config: ReturnType<typeof buildImapConfig>,
  serverUidls: string[],
): Promise<void> {
  const db = await getDb();
  const onServer = new Set(serverUidls);
  const kept = await db.select<{ uidl: string; downloaded_at: number }[]>(
    "SELECT uidl, downloaded_at FROM pop3_uidls WHERE account_id = $1 AND deleted_from_server = 0",
    [account.id],
  );
  const gone = kept.filter((r) => !onServer.has(r.uidl)).map((r) => r.uidl);

  const days = account.pop_delete_after_days;
  if (days !== null && days !== undefined) {
    const before = Math.floor(Date.now() / 1000) - days * 86400;
    const due = kept.filter((r) => onServer.has(r.uidl) && r.downloaded_at <= before).map((r) => r.uidl);
    if (due.length > 0) {
      await flushDataFiles();
      const file = await dataFileOfAccount(account.id);
      // Left on the server while the data file cannot take the mail
      if (file && !file.last_error) {
        gone.push(...(await invoke<string[]>("pop3_delete", { config, uidls: due })));
      }
    }
  }

  for (const uidl of gone) {
    await db.execute(
      "UPDATE pop3_uidls SET deleted_from_server = 1 WHERE account_id = $1 AND uidl = $2",
      [account.id, uidl],
    );
  }
}
