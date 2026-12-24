/** What happens to a POP account's mail on the server, as Outlook asks it. */
import { useEffect, useState } from "react";
import { getAccount, setPopAccount } from "@/services/db/accounts";

export interface ServerCopy {
  /** null keeps mail on the server, 0 removes it once downloaded. */
  days: number | null;
  deleteOnRemove: boolean;
}

const DEFAULT_DAYS = 14;
const checkboxClass = "rounded border-border-primary text-accent focus:ring-accent";

export function PopServerCopyFields({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: ServerCopy;
  onChange: (value: ServerCopy) => void;
}) {
  const keep = value.days !== 0;
  const after = value.days !== null && value.days > 0;
  // Kept apart so that a number can be cleared and typed afresh
  const [days, setDays] = useState(String(value.days || DEFAULT_DAYS));

  return (
    <div className="space-y-2 text-sm text-text-secondary">
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          checked={keep}
          onChange={(e) => onChange({ ...value, days: e.target.checked ? null : 0 })}
          className={checkboxClass}
        />
        Leave a copy of messages on the server
      </label>

      <div className="flex items-center gap-2 pl-6">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={after}
            disabled={!keep}
            onChange={(e) =>
              onChange({ ...value, days: e.target.checked ? Number(days) || DEFAULT_DAYS : null })
            }
            className={checkboxClass}
          />
          Remove from server after
        </label>
        <input
          id={`${idPrefix}-days`}
          aria-label="Days to leave mail on the server"
          type="number"
          min={1}
          max={999}
          value={days}
          disabled={!after}
          onChange={(e) => {
            setDays(e.target.value);
            const n = Math.floor(Number(e.target.value));
            if (n >= 1) onChange({ ...value, days: Math.min(n, 999) });
          }}
          onBlur={() => setDays(String(value.days || DEFAULT_DAYS))}
          className="w-16 px-2 py-1 bg-bg-tertiary border border-border-primary rounded text-text-primary disabled:opacity-50"
        />
        days
      </div>

      <label className="flex items-center gap-2 pl-6">
        <input
          type="checkbox"
          checked={keep && value.deleteOnRemove}
          disabled={!keep}
          onChange={(e) => onChange({ ...value, deleteOnRemove: e.target.checked })}
          className={checkboxClass}
        />
        Remove from server when deleted from Trash
      </label>

      {!keep && (
        <p className="pl-6 text-xs text-warning">
          Mail is removed from the server once it is downloaded, including mail downloaded before.
        </p>
      )}
    </div>
  );
}

/** The same settings for an account that exists, saved when asked to. */
export function PopServerSettings({ accountId }: { accountId: string }) {
  const [saved, setSaved] = useState<ServerCopy | null>(null);
  const [value, setValue] = useState<ServerCopy | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    getAccount(accountId)
      .then((account) => {
        // Without a server there is nothing to set: mail brought over from a .pst
        if (!current || !account?.imap_host) return;
        const stored = {
          days: account.pop_delete_after_days ?? null,
          deleteOnRemove: !!account.pop_delete_on_remove,
        };
        setSaved(stored);
        setValue(stored);
      })
      .catch((err) => console.warn("Could not read the server settings:", err));
    return () => {
      current = false;
    };
  }, [accountId]);

  if (!saved || !value) return null;
  const changed = value.days !== saved.days || value.deleteOnRemove !== saved.deleteOnRemove;

  const save = async () => {
    setError(null);
    try {
      await setPopAccount(accountId, value.days, value.deleteOnRemove);
      setSaved(value);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="mt-3 pt-3 border-t border-border-secondary space-y-2">
      <PopServerCopyFields idPrefix={accountId} value={value} onChange={setValue} />
      {changed && (
        <button onClick={save} className="text-xs text-accent hover:text-accent-hover transition-colors">
          Save server settings
        </button>
      )}
      {error && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
