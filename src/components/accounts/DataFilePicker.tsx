/** Where a new account keeps its mail: in the app only, an open data file, or a new one. */
import { useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  listDataFiles,
  createDataFile,
  attachDataFile,
  openDataFile,
  DATA_FILE_EXTENSION,
  type DataFile,
} from "@/services/dataFiles";
import { open } from "@tauri-apps/plugin-dialog";
import { getAllAccounts } from "@/services/db/accounts";
import { startBackgroundSync } from "@/services/gmail/syncManager";
import { useAccountStore } from "@/stores/accountStore";

export const NEW_DATA_FILE = "new";
const EXISTING_DATA_FILE = "existing";

export const dataFileFilters = [{ name: "RieMail data file", extensions: [DATA_FILE_EXTENSION] }];

export function askForNewDataFile(name: string): Promise<string | null> {
  return save({
    title: "New data file",
    defaultPath: `${name.replace(/[^\w.@-]+/g, "_") || "mail"}.${DATA_FILE_EXTENSION}`,
    filters: dataFileFilters,
  });
}

/** Show accounts that have just come from a file, or gone with one. */
export async function refreshAccounts(): Promise<void> {
  const accounts = (await getAllAccounts()).map((a) => ({
    id: a.id,
    email: a.email,
    displayName: a.display_name,
    avatarUrl: a.avatar_url,
    isActive: a.is_active === 1,
    provider: a.provider,
  }));
  const store = useAccountStore.getState();
  store.setAccounts(accounts, store.activeAccountId);
  startBackgroundSync(accounts.filter((a) => a.isActive).map((a) => a.id));
  window.dispatchEvent(new Event("riemail-sync-done"));
}

/** Ask for a data file and open it. Returns its ID, or null if none was chosen. */
export async function openDataFileFromDisk(): Promise<string | null> {
  const path = await open({ title: "Open data file", filters: dataFileFilters, multiple: false });
  if (typeof path !== "string") return null;
  const id = await openDataFile(path);
  await refreshAccounts();
  return id;
}

/**
 * Before the account is saved: open an existing file if asked, or, when the
 * account cannot do without one, make the new one. Null if that was cancelled.
 * `requiredFor` is the address of such an account.
 */
export async function openChosenDataFile(choice: string, requiredFor: string | null = null): Promise<string | null> {
  if (choice === EXISTING_DATA_FILE) return openDataFileFromDisk();
  if (choice !== NEW_DATA_FILE || !requiredFor) return choice;
  const path = await askForNewDataFile(requiredFor);
  return path ? createDataFile(path) : null;
}

/** Carry out the choice. Choosing a new file and then cancelling keeps the mail in the app. */
export async function applyDataFileChoice(accountId: string, email: string, choice: string): Promise<void> {
  if (!choice) return;
  let fileId = choice;
  if (choice === NEW_DATA_FILE) {
    const path = await askForNewDataFile(email);
    if (!path) return;
    fileId = await createDataFile(path);
  }
  await attachDataFile(accountId, fileId);
}

interface DataFilePickerProps {
  value: string;
  onChange: (value: string) => void;
  /** POP mail must be kept in a data file. */
  required?: boolean;
}

export function DataFilePicker({ value, onChange, required }: DataFilePickerProps) {
  const [files, setFiles] = useState<DataFile[]>([]);

  useEffect(() => {
    listDataFiles().then(setFiles).catch((err) => console.warn("Could not list data files:", err));
  }, []);

  return (
    <label className="block text-xs text-text-secondary">
      Keep this account's mail in
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full px-3 py-2 bg-bg-secondary border border-border-primary rounded-lg text-sm text-text-primary"
      >
        {!required && <option value="">RieMail on this PC only</option>}
        {files.map((f) => (
          <option key={f.id} value={f.id}>{f.path}</option>
        ))}
        <option value={NEW_DATA_FILE}>A new data file…</option>
        <option value={EXISTING_DATA_FILE}>A data file I already have…</option>
      </select>
    </label>
  );
}
