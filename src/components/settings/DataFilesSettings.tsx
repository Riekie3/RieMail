/** Add, open, back up and close data files, and choose which each account uses. */
import { useCallback, useEffect, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {
  listDataFiles,
  createDataFile,
  closeDataFile,
  backUpDataFile,
  attachDataFile,
  dataFileOfAccount,
  setAccountPassword,
  type DataFile,
} from "@/services/dataFiles";
import {
  dataFileFilters,
  askForNewDataFile,
  openDataFileFromDisk,
  refreshAccounts,
} from "@/components/accounts/DataFilePicker";
import { WlmImport } from "@/components/accounts/WlmImport";
import { PstImport } from "@/components/accounts/PstImport";
import { getAllAccounts, type DbAccount } from "@/services/db/accounts";
import { invalidateProviderConfig, removeProvider } from "@/services/email/providerFactory";

const linkClass = "text-xs text-accent hover:text-accent-hover transition-colors disabled:opacity-50";

export function DataFilesSettings() {
  const [files, setFiles] = useState<DataFile[]>([]);
  const [accounts, setAccounts] = useState<DbAccount[]>([]);
  const [used, setUsed] = useState<Record<string, string>>({});
  const [passwordFor, setPasswordFor] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importingPst, setImportingPst] = useState(false);

  const load = useCallback(async () => {
    const all = (await getAllAccounts()).filter((a) => a.provider !== "caldav");
    const links: Record<string, string> = {};
    for (const a of all) links[a.id] = (await dataFileOfAccount(a.id))?.id ?? "";
    setFiles(await listDataFiles());
    setAccounts(all);
    setUsed(links);
  }, []);

  useEffect(() => {
    load().catch((err) => setMessage(String(err)));
  }, [load]);

  const run = async (work: () => Promise<string | void>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage((await work()) ?? null);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    }
    await load().catch(() => {});
    setBusy(false);
  };

  const handleNew = () =>
    run(async () => {
      const path = await askForNewDataFile("mail");
      if (path) await createDataFile(path);
    });

  const handleBackUp = (file: DataFile) =>
    run(async () => {
      const day = new Date().toISOString().slice(0, 10);
      const target = await save({
        title: "Back up data file",
        defaultPath: file.path.replace(/(\.riemail)?$/, ` backup ${day}.riemail`),
        filters: dataFileFilters,
      });
      if (!target) return;
      await backUpDataFile(file.id, target);
      return `Backed up to ${target}`;
    });

  const handleClose = (file: DataFile) =>
    run(async () => {
      const removed = await closeDataFile(file.id);
      removed.forEach(removeProvider);
      await refreshAccounts();
      return `Closed. Its mail stays in ${file.path}`;
    });

  const handlePassword = (accountId: string) =>
    run(async () => {
      await setAccountPassword(accountId, password);
      invalidateProviderConfig(accountId);
      setPasswordFor(null);
      setPassword("");
      await refreshAccounts();
      return "Password saved.";
    });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-4">
        <button onClick={() => run(async () => { await openDataFileFromDisk(); })} disabled={busy} className={linkClass}>
          Add data file…
        </button>
        <button onClick={handleNew} disabled={busy} className={linkClass}>
          New data file…
        </button>
        <button onClick={() => setImporting(true)} disabled={busy} className={linkClass}>
          Import from Windows Live Mail…
        </button>
        <button onClick={() => setImportingPst(true)} disabled={busy} className={linkClass}>
          Import from Outlook (.pst)…
        </button>
      </div>
      {importingPst && <PstImport onClose={() => { setImportingPst(false); load().catch(() => {}); }} />}
      {importing && <WlmImport onClose={() => { setImporting(false); load().catch(() => {}); }} />}

      {files.map((file) => (
        <div key={file.id} className="py-2.5 px-4 bg-bg-secondary rounded-lg">
          <div className="flex items-center justify-between gap-3">
            <div className="text-sm text-text-primary break-all">{file.path}</div>
            <div className="flex gap-3 shrink-0">
              <button onClick={() => handleBackUp(file)} disabled={busy} className={linkClass}>Back up…</button>
              <button onClick={() => handleClose(file)} disabled={busy} className={linkClass}>Close</button>
            </div>
          </div>
          {file.last_error && <p className="text-xs text-danger mt-1">{file.last_error}</p>}
        </div>
      ))}

      {accounts.map((account) => (
        <div key={account.id} className="space-y-1">
          <label className="flex items-center gap-2 text-xs text-text-secondary">
            <span className="w-48 truncate">{account.email}</span>
            <select
              value={used[account.id] ?? ""}
              disabled={busy || !!used[account.id]}
              onChange={(e) => run(() => attachDataFile(account.id, e.target.value))}
              className="flex-1 bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
            >
              <option value="">{files.length > 0 ? "No data file" : "No data file (make one first)"}</option>
              {files.map((f) => (
                <option key={f.id} value={f.id}>{f.path}</option>
              ))}
            </select>
          </label>
          {/* Mail imported without server settings has nothing to sign in to */}
          {account.provider !== "gmail_api" && account.auth_method !== "oauth2" && account.imap_host && (
            passwordFor === account.id ? (
              <div className="flex items-center gap-2">
                <input
                  type="password"
                  aria-label={`Password for ${account.email}`}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary"
                />
                <button onClick={() => handlePassword(account.id)} disabled={busy || !password} className={linkClass}>Save</button>
              </div>
            ) : (
              <button onClick={() => { setPasswordFor(account.id); setPassword(""); }} className={linkClass}>
                {account.imap_password ? "Change password" : "Enter password"}
              </button>
            )
          )}
        </div>
      ))}

      {message && <p className="text-xs text-text-secondary break-all">{message}</p>}
      <p className="text-xs text-text-tertiary">
        A data file holds your mail, so you can copy it to another PC and open it there. It never
        holds passwords. Close RieMail before copying the file. Attachments of IMAP and Gmail mail
        stay on the server.
      </p>
    </div>
  );
}
