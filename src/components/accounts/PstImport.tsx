/** Import an Outlook .pst file: show its folders, then copy the mail into an account. */
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { Modal } from "@/components/ui/Modal";
import { scanPst, importPst, type PstFolder } from "@/services/import/pstImport";
import { DataFilePicker, openChosenDataFile, refreshAccounts, NEW_DATA_FILE } from "./DataFilePicker";

interface PstImportProps {
  onClose: () => void;
}

const inputClass =
  "w-full px-3 py-2 bg-bg-secondary border border-border-primary rounded-lg text-sm text-text-primary outline-none focus:border-accent";

export function PstImport({ onClose }: PstImportProps) {
  const [path, setPath] = useState<string | null>(null);
  const [folders, setFolders] = useState<PstFolder[] | null>(null);
  const [email, setEmail] = useState("");
  const [dataFile, setDataFile] = useState(NEW_DATA_FILE);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [result, setResult] = useState<{ messages: number; problems: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = progress !== null;

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const chooseFile = async () => {
    setError(null);
    try {
      const chosen = await open({
        title: "Outlook data file",
        filters: [{ name: "Outlook data file", extensions: ["pst"] }],
      });
      if (typeof chosen !== "string") return;
      setFolders(null);
      setFolders(await scanPst(chosen));
      setPath(chosen);
      // Outlook names the file after the address
      const name = chosen.split(/[\\/]/).pop()?.replace(/\.pst$/i, "") ?? "";
      if (name.includes("@")) setEmail(name);
    } catch (err) {
      fail(err);
    }
  };

  const runImport = async () => {
    if (!path || !folders) return;
    setError(null);
    try {
      const fileId = await openChosenDataFile(dataFile, email.trim());
      if (fileId === null) return;
      setProgress([0, 0]);
      setResult(
        await importPst({
          path,
          folders,
          email,
          dataFileId: fileId,
          onProgress: (done, total) => setProgress([done, total]),
        }),
      );
      await refreshAccounts();
    } catch (err) {
      fail(err);
    }
    setProgress(null);
  };

  return (
    <Modal
      isOpen={true}
      // Closing part way would leave the import running with nothing to show it
      onClose={() => { if (!busy) onClose(); }}
      title="Import from Outlook"
      width="w-full max-w-lg"
    >
      <div className="p-4 space-y-3 text-sm text-text-secondary">
        {result ? (
          <>
            <p className="text-text-primary">Imported {result.messages} messages for {email.trim()}.</p>
            <p>
              To receive and send mail, add this address with Add Account. The imported mail stays
              with it.
            </p>
            {result.problems.length > 0 && (
              <ul className="max-h-32 overflow-y-auto text-xs text-danger">
                {result.problems.map((p, i) => <li key={i}>{p}</li>)}
              </ul>
            )}
          </>
        ) : (
          <>
            <p>Choose an Outlook data file (.pst). Close Outlook first. The file is not changed.</p>
            <button onClick={chooseFile} disabled={busy} className="text-accent hover:text-accent-hover">
              Choose file…
            </button>

            {folders && (
              <>
                <p className="text-xs break-all">{path}</p>
                <ul className="space-y-1 max-h-40 overflow-y-auto">
                  {folders.map((f) => (
                    <li key={f.id} className="flex justify-between gap-3">
                      <span className="text-text-primary truncate">{f.name}</span>
                      <span className="shrink-0 text-xs">{f.messages} messages</span>
                    </li>
                  ))}
                </ul>
                <div>
                  <label htmlFor="pst-email" className="block text-xs font-medium mb-1">
                    Email address for this mail
                  </label>
                  <input
                    id="pst-email"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <DataFilePicker value={dataFile} onChange={setDataFile} required />
                <p className="text-xs">An account that already has a data file keeps using it.</p>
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
            <button
              onClick={runImport}
              disabled={!folders?.length || !email.includes("@") || busy}
              className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50"
            >
              Import
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
