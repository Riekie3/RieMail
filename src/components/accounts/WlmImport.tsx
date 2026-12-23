/** Import a Windows Live Mail folder: show what is in it, then copy it into a data file. */
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "@/components/ui/Modal";
import { scanWlmFolder, importWlm, type WlmScan, type WlmImportResult } from "@/services/import/wlmImport";
import { DataFilePicker, openChosenDataFile, refreshAccounts, NEW_DATA_FILE } from "./DataFilePicker";

interface WlmImportProps {
  onClose: () => void;
}

const buttonClass =
  "px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-50";

export function WlmImport({ onClose }: WlmImportProps) {
  const [root, setRoot] = useState<string | null>(null);
  const [scan, setScan] = useState<WlmScan | null>(null);
  const [dataFile, setDataFile] = useState(NEW_DATA_FILE);
  const [deleteFromServer, setDeleteFromServer] = useState(false);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<WlmImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = progress !== null;

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const chooseFolder = async () => {
    setError(null);
    try {
      const path = await open({ title: "Windows Live Mail folder", directory: true });
      if (typeof path !== "string") return;
      setScan(await scanWlmFolder(path));
      setRoot(path);
    } catch (err) {
      fail(err);
    }
  };

  const runImport = async () => {
    if (!scan || !root) return;
    setError(null);
    try {
      const fileId = await openChosenDataFile(dataFile, "windows-live-mail");
      if (fileId === null) return;
      setProgress([0, 0]);
      setResult(
        await importWlm(scan, {
          root,
          dataFileId: fileId,
          deleteFromServer,
          onProgress: (done, total) => setProgress([done, total]),
        }),
      );
      await refreshAccounts();
    } catch (err) {
      fail(err);
    }
    setProgress(null);
  };

  const count = (folders: { messages: number }[]) => folders.reduce((n, f) => n + f.messages, 0);
  const expiring = scan?.accounts.filter((a) => a.deleteAfterDays !== null) ?? [];
  const unprotected = scan?.accounts.some((a) => a.incomingSecurity === "none" || a.smtpSecurity === "none");

  return (
    <Modal
      isOpen={true}
      // Closing part way would leave the import running with nothing to show it
      onClose={() => { if (!busy) onClose(); }}
      title="Import from Windows Live Mail"
      width="w-full max-w-lg"
    >
      <div className="p-4 space-y-3 text-sm text-text-secondary">
        {result ? (
          <>
            <p className="text-text-primary">
              Imported {result.messages} messages into {result.accounts} {result.accounts === 1 ? "account" : "accounts"}.
            </p>
            <p>
              To receive and send mail, enter each account's password in Settings, under Accounts.
              Windows Live Mail locks saved passwords to the old PC.
            </p>
            {result.problems.length > 0 && (
              <ul className="max-h-32 overflow-y-auto text-xs text-danger">
                {result.problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
          </>
        ) : (
          <>
            <p>
              Choose the folder that holds your Windows Live Mail: the one with a folder for each
              account. Nothing in it is changed.
            </p>
            <button onClick={chooseFolder} disabled={busy} className="text-accent hover:text-accent-hover">
              Choose folder…
            </button>

            {scan && (
              <>
                <p className="text-xs break-all">{root}</p>
                <ul className="space-y-1">
                  {scan.accounts.map((a) => (
                    <li key={a.email} className="flex justify-between gap-3">
                      <span className="text-text-primary truncate">{a.email}</span>
                      <span className="shrink-0 text-xs">{a.kind.toUpperCase()}, {count(a.folders)} messages</span>
                    </li>
                  ))}
                  {scan.localFolders.length > 0 && (
                    <li className="flex justify-between gap-3">
                      <span className="text-text-primary">Local folders</span>
                      <span className="text-xs">{count(scan.localFolders)} messages</span>
                    </li>
                  )}
                </ul>
                <DataFilePicker value={dataFile} onChange={setDataFile} required />
                {expiring.length > 0 && (
                  <label className="flex items-start gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={deleteFromServer}
                      onChange={(e) => setDeleteFromServer(e.target.checked)}
                    />
                    <span>
                      Delete old mail from the server as Windows Live Mail did (
                      {expiring.map((a) => `${a.email}: after ${a.deleteAfterDays} days`).join("; ")}).
                      Left unticked, mail stays on the server.
                    </span>
                  </label>
                )}
                {unprotected && (
                  <p className="text-xs text-danger">
                    These settings send your password without encryption. If your provider offers SSL (ports 995 and 465), do not enter the password in Settings after importing. Use Add Account with the same address and the SSL settings instead: the imported mail stays with it.
                  </p>
                )}
              </>
            )}
          </>
        )}

        {busy && (
          <p className="text-text-primary">
            Importing {progress[0]} of {progress[1]} messages… Keep RieMail open.
          </p>
        )}
        {error && <p className="text-danger text-xs">{error}</p>}

        <div className="flex justify-end gap-3 pt-2">
          <button onClick={onClose} disabled={busy} className="px-4 py-2 hover:text-text-primary disabled:opacity-50">
            {result ? "Close" : "Cancel"}
          </button>
          {!result && (
            <button onClick={runImport} disabled={!scan || busy} className={buttonClass}>Import</button>
          )}
        </div>
      </div>
    </Modal>
  );
}
