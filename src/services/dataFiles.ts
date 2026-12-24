/**
 * Data files: the mail of one or more accounts in a file of the user's choosing,
 * like a .pst in Outlook. The work itself is in data_file.rs.
 */
import { invoke } from "@tauri-apps/api/core";
import { getDb } from "./db/connection";
import { getSetting, setSetting } from "./db/settings";
import { deleteAccount } from "./db/accounts";
import { encryptValue } from "@/utils/crypto";

export const DATA_FILE_EXTENSION = "riemail";

export interface DataFile {
  id: string;
  path: string;
  /** Why the file could not be saved to, the last time it was tried. */
  last_error: string | null;
}

interface Mailbox {
  accountId: string;
  email: string;
  displayName: string | null;
  provider: string;
  historyId: string | null;
  settings: string | null;
  messageCount: number;
}

interface DataFileContents {
  id: string;
  mailboxes: Mailbox[];
}

/** Server settings a data file may hold. Never a password. */
const SETTINGS_COLUMNS = [
  "imap_host",
  "imap_port",
  "imap_security",
  "imap_username",
  "smtp_host",
  "smtp_port",
  "smtp_security",
  "auth_method",
  "oauth_provider",
  "oauth_client_id",
  "accept_invalid_certs",
  "pop_delete_after_days",
  "pop_delete_on_remove",
];

export async function listDataFiles(): Promise<DataFile[]> {
  const db = await getDb();
  return db.select<DataFile[]>("SELECT * FROM data_files ORDER BY path");
}

export async function dataFileOfAccount(accountId: string): Promise<DataFile | null> {
  const db = await getDb();
  const rows = await db.select<DataFile[]>(
    "SELECT f.* FROM data_files f JOIN accounts a ON a.data_file_id = f.id WHERE a.id = $1",
    [accountId],
  );
  return rows[0] ?? null;
}

async function accountsIn(fileId: string): Promise<string[]> {
  const db = await getDb();
  const rows = await db.select<{ id: string }[]>(
    "SELECT id FROM accounts WHERE data_file_id = $1",
    [fileId],
  );
  return rows.map((r) => r.id);
}

async function setLink(accountId: string, fileId: string | null): Promise<void> {
  const db = await getDb();
  await db.execute("UPDATE accounts SET data_file_id = $1 WHERE id = $2", [fileId, accountId]);
}

/** Tells this PC apart from another that opens the same file. */
async function thisPc(): Promise<string> {
  let id = await getSetting("pc_id");
  if (!id) {
    id = crypto.randomUUID();
    await setSetting("pc_id", id);
  }
  return id;
}

async function remember(id: string, path: string): Promise<void> {
  const db = await getDb();
  await db.execute("INSERT INTO data_files (id, path) VALUES ($1, $2)", [id, path]);
}

export async function createDataFile(path: string): Promise<string> {
  const id = crypto.randomUUID();
  await invoke("data_file_create", { path, id });
  await remember(id, path);
  return id;
}

async function addMailbox(path: string, fileId: string, mailbox: Mailbox): Promise<void> {
  const db = await getDb();
  const settings = JSON.parse(mailbox.settings ?? "{}") as Record<string, unknown>;
  const columns = SETTINGS_COLUMNS.filter((c) => settings[c] !== undefined && settings[c] !== null);
  const values: unknown[] = [
    mailbox.accountId,
    mailbox.email,
    mailbox.displayName,
    mailbox.provider,
    mailbox.historyId,
    ...columns.map((c) => settings[c]),
  ];
  const names = ["id", "email", "display_name", "provider", "history_id", ...columns];
  await db.execute(
    `INSERT INTO accounts (${names.join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
    values,
  );
  // Linked only once loaded, so that reading the file is not noted as a change to it
  await invoke("data_file_load", { path, accountId: mailbox.accountId, pc: await thisPc() });
  await setLink(mailbox.accountId, fileId);
}

/** Open a data file from another PC, or one closed earlier. Returns its ID. */
export async function openDataFile(path: string): Promise<string> {
  const contents = await invoke<DataFileContents>("data_file_inspect", { path });
  const open = (await listDataFiles()).find((f) => f.id === contents.id);
  if (open) {
    throw new Error(
      open.path === path
        ? "This data file is already open."
        : `This is a copy of ${open.path}, which is open. Close that one first to use this copy.`,
    );
  }

  const db = await getDb();
  for (const mailbox of contents.mailboxes) {
    const clash = await db.select<{ id: string }[]>(
      "SELECT id FROM accounts WHERE id = $1 OR lower(email) = lower($2)",
      [mailbox.accountId, mailbox.email],
    );
    if (clash.length > 0) {
      throw new Error(
        `An account for ${mailbox.email} is already set up. Remove it first, then open this file.`,
      );
    }
  }

  await remember(contents.id, path);
  try {
    for (const mailbox of contents.mailboxes) {
      await addMailbox(path, contents.id, mailbox);
    }
  } catch (err) {
    // Leave nothing half open. None of these accounts was here before.
    for (const { accountId } of contents.mailboxes) {
      await setLink(accountId, null);
      await deleteAccount(accountId);
    }
    await db.execute("DELETE FROM data_files WHERE id = $1", [contents.id]);
    throw err;
  }
  return contents.id;
}

/**
 * The account a data file brought to this PC for this address, still waiting to
 * be signed in. Adding the account again completes it, and keeps its mail.
 */
export async function findAccountFromDataFile(email: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select<{ id: string }[]>(
    `SELECT id FROM accounts WHERE lower(email) = lower($1) AND data_file_id IS NOT NULL
       AND imap_password IS NULL AND access_token IS NULL`,
    [email],
  );
  return rows[0]?.id ?? null;
}

async function flushFile(file: DataFile): Promise<boolean> {
  const db = await getDb();
  const result = await invoke<{ upTo: number; changedElsewhere: boolean }>("data_file_flush", {
    path: file.path,
    id: file.id,
    pc: await thisPc(),
  });
  await db.execute(
    `DELETE FROM data_file_changes WHERE seq <= $1
       AND account_id IN (SELECT id FROM accounts WHERE data_file_id = $2)`,
    [result.upTo, file.id],
  );
  if (!result.changedElsewhere) return false;

  // What waited here is saved; now take what the other PC wrote
  for (const accountId of await accountsIn(file.id)) {
    await setLink(accountId, null);
    try {
      await invoke("data_file_load", { path: file.path, accountId, pc: await thisPc() });
    } finally {
      await setLink(accountId, file.id);
    }
  }
  return true;
}

let flushing: Promise<void> = Promise.resolve();

/** One at a time: two at once could clear a change that was not yet saved. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = flushing.then(work);
  flushing = result.then(() => {}, () => {});
  return result;
}

async function saveAll(): Promise<void> {
  const db = await getDb();
  let reloaded = false;
  for (const file of await listDataFiles()) {
    let error: string | null = null;
    try {
      reloaded = (await flushFile(file)) || reloaded;
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
      console.warn(`Could not save to ${file.path}:`, error);
    }
    await db.execute("UPDATE data_files SET last_error = $1 WHERE id = $2", [error, file.id]);
  }
  if (reloaded) window.dispatchEvent(new Event("riemail-sync-done"));
}

/** Save what has changed to every data file that can be reached. */
export function flushDataFiles(): Promise<void> {
  return inTurn(saveAll);
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startDataFileSaver(): void {
  stopDataFileSaver();
  const save = () => {
    flushDataFiles().catch((err) => console.error("Could not save data files:", err));
  };
  save();
  timer = setInterval(save, 10_000);
}

export function stopDataFileSaver(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Keep an account's mail in a data file from now on. */
export function attachDataFile(accountId: string, fileId: string): Promise<void> {
  return inTurn(async () => {
    const file = (await listDataFiles()).find((f) => f.id === fileId);
    if (!file) throw new Error("That data file is not open.");
    await setLink(accountId, fileId);
    try {
      await invoke("data_file_export", { path: file.path, accountId });
      await flushFile(file);
    } catch (err) {
      await setLink(accountId, null);
      throw err;
    }
  });
}

/** Before an account is removed: its file keeps the mail, so removing it here must not empty the file. */
export function releaseAccount(accountId: string): Promise<void> {
  return inTurn(async () => {
    const file = await dataFileOfAccount(accountId);
    if (!file) return;
    try {
      await flushFile(file);
    } catch (err) {
      console.warn(`Removing an account whose latest changes could not be saved to ${file.path}:`, err);
    }
    await setLink(accountId, null);
    const db = await getDb();
    await db.execute("DELETE FROM data_file_changes WHERE account_id = $1", [accountId]);
  });
}

/** Save and close a data file, removing its accounts from this PC. Returns their IDs. */
export async function closeDataFile(fileId: string): Promise<string[]> {
  const file = (await listDataFiles()).find((f) => f.id === fileId);
  if (!file) return [];
  // Fails, and closes nothing, if the file cannot take the latest changes
  await inTurn(() => flushFile(file));

  const ids = await accountsIn(fileId);
  for (const accountId of ids) {
    await releaseAccount(accountId);
    await deleteAccount(accountId);
  }
  const db = await getDb();
  await db.execute("DELETE FROM data_files WHERE id = $1", [fileId]);
  return ids;
}

/** A copy of a data file, to keep somewhere safe. */
export async function backUpDataFile(fileId: string, target: string): Promise<void> {
  const files = await listDataFiles();
  const file = files.find((f) => f.id === fileId);
  if (!file) throw new Error("That data file is not open.");
  if (files.some((f) => f.path.toLowerCase() === target.toLowerCase())) {
    throw new Error("Choose another name: a data file that is in use would be replaced.");
  }
  await inTurn(async () => {
    await flushFile(file);
    await invoke("data_file_copy", { path: file.path, target });
  });
}

/** For an account opened from a data file, which holds no password. */
export async function setAccountPassword(accountId: string, password: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    "UPDATE accounts SET imap_password = $1, smtp_password = NULL, updated_at = unixepoch() WHERE id = $2",
    [await encryptValue(password), accountId],
  );
}
