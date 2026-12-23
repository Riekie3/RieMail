/**
 * Bring a Windows Live Mail folder into RieMail: its accounts, folders and mail,
 * kept in a data file. Passwords cannot be brought over; each account asks for
 * its own again, in Settings.
 */
import { invoke } from "@tauri-apps/api/core";
import { getAccountByEmail, insertImportedPopAccount } from "../db/accounts";
import { attachDataFile, dataFileOfAccount, listDataFiles } from "../dataFiles";
import { createPopFolders } from "../pop3/popStore";
import { importFolders, type ImportBatch } from "./mailImport";

export interface WlmFolder {
  path: string;
  name: string;
  messages: number;
}

export interface WlmAccount {
  name: string;
  email: string;
  displayName: string;
  kind: "pop3" | "imap";
  username: string;
  incomingHost: string;
  incomingPort: number;
  incomingSecurity: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: string;
  deleteAfterDays: number | null;
  folders: WlmFolder[];
}

export interface WlmScan {
  accounts: WlmAccount[];
  localFolders: WlmFolder[];
}

export function scanWlmFolder(folder: string): Promise<WlmScan> {
  return invoke<WlmScan>("wlm_scan", { folder });
}

export interface WlmImportOptions {
  root: string;
  /** The open data file that takes the mail of accounts new to this PC. */
  dataFileId: string;
  /** Delete from the server after as many days as Windows Live Mail did. */
  deleteFromServer: boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface WlmImportResult {
  messages: number;
  accounts: number;
  problems: string[];
}

export async function importWlm(scan: WlmScan, options: WlmImportOptions): Promise<WlmImportResult> {
  const chosen = (await listDataFiles()).find((f) => f.id === options.dataFileId);
  if (!chosen) throw new Error("Choose a data file for the imported mail.");

  const result: WlmImportResult = { messages: 0, accounts: 0, problems: [] };
  const accounts = scan.accounts.filter((a) => {
    if (a.kind === "pop3") return true;
    result.problems.push(`${a.email} is an IMAP account: add it with Add Account, its mail is on the server.`);
    return false;
  });
  // Mail that belonged to no account joins the first one
  const local = scan.localFolders.map((f) => ({ ...f, name: `Local ${f.name}` }));
  if (accounts.length === 0 && local.length > 0) {
    result.problems.push("Local folders were left out: there is no POP account to put them in.");
  }
  const work = accounts.map((account, i) => ({
    account,
    folders: [...account.folders, ...(i === 0 ? local : [])],
  }));
  const count = (folders: WlmFolder[]) => folders.reduce((n, f) => n + f.messages, 0);
  const total = work.reduce((sum, w) => sum + count(w.folders), 0);
  let done = 0;
  const progress = (handled: number) => {
    done += handled;
    options.onProgress?.(done, total);
  };

  for (const { account, folders } of work) {
    const existing = await getAccountByEmail(account.email);
    if (existing && existing.provider !== "pop3") {
      result.problems.push(`${account.email} is already set up another way, so its mail was not imported.`);
      progress(count(folders));
      continue;
    }

    const accountId = existing?.id ?? crypto.randomUUID();
    const linked = existing ? await dataFileOfAccount(accountId) : null;
    const file = linked ?? chosen;
    if (!existing) {
      await insertImportedPopAccount({
        id: accountId,
        email: account.email,
        displayName: account.displayName || null,
        username: account.username,
        incomingHost: account.incomingHost,
        incomingPort: account.incomingPort,
        incomingSecurity: account.incomingSecurity,
        smtpHost: account.smtpHost,
        smtpPort: account.smtpPort,
        smtpSecurity: account.smtpSecurity,
        deleteAfterDays: options.deleteFromServer ? account.deleteAfterDays : null,
      });
    }
    await createPopFolders(accountId);

    const imported = await importFolders(
      accountId,
      file.path,
      folders.map((folder) => ({
        key: folder.path,
        name: folder.name,
        messages: folder.messages,
        read: (offset, limit, idPrefix) =>
          invoke<ImportBatch>("wlm_read", {
            root: options.root,
            folder: folder.path,
            offset,
            limit,
            idPrefix,
            dataFile: file.path,
            accountId,
          }),
      })),
      progress,
    );
    result.messages += imported.messages;
    result.problems.push(...imported.problems);

    if (!linked) await attachDataFile(accountId, file.id);
    result.accounts++;
  }

  return result;
}
