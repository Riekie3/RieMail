/**
 * Copy the mail of an Outlook .pst file into an account on this PC. The .pst is
 * only read.
 */
import { invoke } from "@tauri-apps/api/core";
import { getAccount, getAccountByEmail, insertImportedPopAccount } from "../db/accounts";
import { attachDataFile, dataFileOfAccount, listDataFiles } from "../dataFiles";
import { createPopFolders } from "../pop3/popStore";
import { importFolders, type ImportBatch } from "./mailImport";

export interface PstFolder {
  id: number;
  name: string;
  messages: number;
}

export function scanPst(path: string): Promise<PstFolder[]> {
  return invoke<PstFolder[]>("pst_scan", { path });
}

export interface PstImportOptions {
  path: string;
  folders: PstFolder[];
  /** The address of the account that takes the mail; it is made if there is none. */
  email: string;
  /** The open data file for it, unless the account already has one. */
  dataFileId: string;
  onProgress?: (done: number, total: number) => void;
}

export async function importPst(options: PstImportOptions): Promise<{ messages: number; problems: string[] }> {
  const email = options.email.trim();
  const existing = await getAccountByEmail(email);
  if (existing && existing.provider !== "pop3") {
    throw new Error(
      `${email} is an account whose mail stays on the server. Import into a POP account, or use another address.`,
    );
  }

  const linked = existing ? await dataFileOfAccount(existing.id) : null;
  const file = linked ?? (await listDataFiles()).find((f) => f.id === options.dataFileId);
  if (!file) throw new Error("Choose a data file for the imported mail.");

  const accountId = existing?.id ?? crypto.randomUUID();
  if (!existing) {
    await insertImportedPopAccount({ id: accountId, email, displayName: null });
  }
  await createPopFolders(accountId);

  const total = options.folders.reduce((n, f) => n + f.messages, 0);
  let done = 0;
  const result = await importFolders(
    accountId,
    file.path,
    options.folders.map((folder) => ({
      key: `${options.path}#${folder.id}`,
      name: folder.name,
      messages: folder.messages,
      read: (offset, limit, idPrefix) =>
        invoke<ImportBatch>("pst_read", {
          path: options.path,
          folder: folder.id,
          offset,
          limit,
          idPrefix,
          dataFile: file.path,
          accountId,
        }),
    })),
    (handled) => {
      done += handled;
      options.onProgress?.(done, total);
    },
  );

  if (!linked && (await getAccount(accountId))) await attachDataFile(accountId, file.id);
  return result;
}
