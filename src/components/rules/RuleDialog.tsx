// Added for RieMail by Rie Sources.
/** Outlook-style rule making: "Always move", "Create Rule" and the advanced wizard. */
import { useEffect, useState, type ReactNode } from "react";
import { Play } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { useRuleDialogStore, type RuleRequest } from "@/stores/ruleDialogStore";
import { useLabelStore } from "@/stores/labelStore";
import { useAccountStore } from "@/stores/accountStore";
import {
  insertFilter, updateFilter,
  type FilterActions, type FilterConditions, type FilterCriteria, type RuleSound,
} from "@/services/db/filters";
import { ALL_CATEGORIES } from "@/services/db/threadCategories";
import { runRuleOnInbox } from "@/services/filters/filterEngine";
import { BUILT_IN_SOUNDS, playRuleSound, soundFromFile } from "@/services/filters/ruleSounds";
import { CONDITIONS, describeConditions, describeRule, type RuleSource } from "@/services/filters/ruleText";

export const RULES_CHANGED_EVENT = "riemail-rules-changed";

const INPUT = "flex-1 min-w-0 bg-bg-tertiary text-text-primary text-xs px-2 py-1 rounded border border-border-primary";
const BUTTON = "px-3 py-1.5 text-xs rounded-md transition-colors disabled:opacity-50";
const PRIMARY = `${BUTTON} font-medium text-white bg-accent hover:bg-accent-hover`;
const PLAIN = `${BUTTON} text-text-secondary border border-border-primary hover:text-text-primary`;

/** Set a key, or remove it when the value is undefined: a key present means "ticked". */
function withKey<T extends object, K extends keyof T>(object: T, key: K, value: T[K] | undefined): T {
  const next = { ...object };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

/** A ticked condition with nothing typed would otherwise be dropped, widening the rule. */
function filledIn(conditions: FilterConditions): boolean {
  return Object.values(conditions).every((v) => (typeof v === "string" ? v.trim() !== "" : Boolean(v)));
}

function actionsReady(actions: FilterActions): boolean {
  const values = Object.values(actions);
  return values.some(Boolean) && values.every((v) => v !== "");
}

function Tick({ checked, onChange, children }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-text-primary">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

function FolderSelect({ accountId, value, onChange, label }: {
  accountId: string;
  value: string;
  onChange: (id: string) => void;
  label: string;
}) {
  const labels = useLabelStore((s) => s.labels);
  const loadLabels = useLabelStore((s) => s.loadLabels);
  const createLabel = useLabelStore((s) => s.createLabel);
  // An IMAP account's folders come from its server
  const canCreate = useAccountStore((s) => s.accounts.find((a) => a.id === accountId)?.provider !== "imap");
  const [newName, setNewName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    loadLabels(accountId);
  }, [accountId, loadLabels]);

  const add = async () => {
    if (!newName?.trim()) return;
    try {
      onChange(await createLabel(accountId, newName.trim()));
      setNewName(null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={INPUT}>
          <option value="">Select folder…</option>
          {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        {canCreate && newName === null && (
          <button type="button" onClick={() => setNewName("")} className={PLAIN}>New folder</button>
        )}
      </div>
      {newName !== null && (
        <div className="flex items-center gap-2">
          <input
            autoFocus
            aria-label="New folder name"
            placeholder="Folder name"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            className={INPUT}
          />
          <button type="button" onClick={add} disabled={!newName.trim()} className={PLAIN}>Add</button>
        </div>
      )}
      {!canCreate && labels.length === 0 && (
        <p className="text-xs text-text-tertiary">This account has no folders yet. Create them on the mail server, then check for mail.</p>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

function SoundSelect({ value, onChange }: { value: RuleSound; onChange: (sound: RuleSound) => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        <select
          aria-label="Sound"
          value={value.data ? "file" : value.name}
          onChange={(e) => onChange({ name: e.target.value })}
          className={INPUT}
        >
          {Object.keys(BUILT_IN_SOUNDS).map((n) => <option key={n} value={n}>{n}</option>)}
          {value.data && <option value="file">{value.name}</option>}
        </select>
        <button type="button" aria-label="Play the sound" onClick={() => playRuleSound(value)} className={PLAIN}>
          <Play size={12} />
        </button>
        <label className={`${PLAIN} cursor-pointer`}>
          Browse…
          <input
            type="file"
            accept="audio/*"
            className="sr-only"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              try {
                onChange(await soundFromFile(file));
                setError(null);
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err));
              }
            }}
          />
        </label>
      </div>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

/** What a newly ticked condition starts with, taken from the message the rule is made from. */
function suggestion(key: keyof FilterConditions, source: RuleSource | undefined): string {
  if (!source) return "";
  if (key === "from" || key === "senderAddress") return source.senderAddress;
  if (key === "subject" || key === "subjectOrBody") return source.subject;
  if (key === "sentTo" || key === "recipientAddress") return source.recipients[0] ?? "";
  return "";
}

function ConditionList({ value, onChange, source }: {
  value: FilterConditions;
  onChange: (value: FilterConditions) => void;
  source: RuleSource | undefined;
}) {
  const set = (key: keyof FilterConditions, next: string | number | boolean | undefined) =>
    onChange(withKey(value, key, next as never));
  return (
    <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
      {CONDITIONS.map(({ key, type, label }) => {
        const current = value[key];
        const ticked = current !== undefined;
        return (
          <div key={key} className="space-y-1">
            <Tick
              checked={ticked}
              onChange={(on) => set(key, !on ? undefined : type === "flag" ? true : type === "number" ? 0 : suggestion(key, source))}
            >
              {label}
            </Tick>
            {ticked && type !== "flag" && (
              <div className="flex pl-5">
                <input
                  aria-label={label}
                  type={type === "text" ? "text" : type}
                  min={type === "number" ? 1 : undefined}
                  value={type === "number" ? (current || "") as number | string : current as string}
                  onChange={(e) => set(key, type === "number" ? Math.max(0, Number(e.target.value) || 0) : e.target.value)}
                  placeholder={type === "text" ? "Separate alternatives with ;" : undefined}
                  className={INPUT}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ActionList({ accountId, value, onChange, simple }: {
  accountId: string;
  value: FilterActions;
  onChange: (value: FilterActions) => void;
  /** Only the choices of the small "Create Rule" box. */
  simple?: boolean;
}) {
  const isGmail = useAccountStore((s) => s.accounts.find((a) => a.id === accountId)?.provider === "gmail_api");
  const labels = useLabelStore((s) => s.labels);
  const set = <K extends keyof FilterActions>(key: K, next: FilterActions[K] | undefined) =>
    onChange(withKey(value, key, next));
  const flag = (key: "alert" | "markRead" | "star" | "archive" | "trash" | "stop", label: string) => (
    <Tick checked={Boolean(value[key])} onChange={(on) => set(key, on || undefined)}>{label}</Tick>
  );

  const alert = flag("alert", "Show an alert");
  const sound = (
    <div className="space-y-1">
      <Tick checked={Boolean(value.sound)} onChange={(on) => set("sound", on ? { name: "Chime" } : undefined)}>
        Play a sound
      </Tick>
      {value.sound && <div className="pl-5"><SoundSelect value={value.sound} onChange={(s) => set("sound", s)} /></div>}
    </div>
  );
  const move = (
    <div className="space-y-1">
      <Tick checked={value.moveTo !== undefined} onChange={(on) => set("moveTo", on ? "" : undefined)}>
        Move the item to a folder
      </Tick>
      {value.moveTo !== undefined && (
        <div className="pl-5">
          <FolderSelect accountId={accountId} label="Folder to move to" value={value.moveTo} onChange={(id) => set("moveTo", id)} />
        </div>
      )}
    </div>
  );

  if (simple) return <div className="space-y-2">{alert}{sound}{move}</div>;

  return (
    <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
      {move}
      {/* On other accounts a label is a folder, so moving is all there is */}
      {isGmail && (
        <div className="space-y-1">
          <Tick checked={value.applyLabel !== undefined} onChange={(on) => set("applyLabel", on ? "" : undefined)}>
            Apply a label
          </Tick>
          {value.applyLabel !== undefined && (
            <div className="flex pl-5">
              <select aria-label="Label to apply" value={value.applyLabel} onChange={(e) => set("applyLabel", e.target.value)} className={INPUT}>
                <option value="">Select label…</option>
                {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </div>
          )}
        </div>
      )}
      <div className="space-y-1">
        <Tick checked={value.category !== undefined} onChange={(on) => set("category", on ? "Primary" : undefined)}>
          Put it in an inbox category
        </Tick>
        {value.category !== undefined && (
          <div className="flex pl-5">
            <select aria-label="Category" value={value.category} onChange={(e) => set("category", e.target.value)} className={INPUT}>
              {ALL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
        )}
      </div>
      {flag("markRead", "Mark it as read")}
      {flag("star", "Star it")}
      {flag("archive", "Archive it")}
      {flag("trash", "Move it to Trash")}
      {alert}
      {sound}
      {flag("stop", "Stop processing more rules")}
    </div>
  );
}

function draftFor(request: RuleRequest) {
  let criteria: FilterCriteria = {};
  let actions: FilterActions = {};
  let name = "";
  let enabled = true;
  if (request.kind === "move") {
    criteria = { [request.field]: request.value };
    actions = { moveTo: "" };
    name = `Move mail ${request.field === "from" ? "from" : "to"} ${request.label}`;
  } else if (request.kind === "wizard" && request.rule) {
    try { criteria = JSON.parse(request.rule.criteria_json) as FilterCriteria; } catch { /* start empty */ }
    try { actions = JSON.parse(request.rule.actions_json) as FilterActions; } catch { /* start empty */ }
    name = request.rule.name;
    enabled = request.rule.is_enabled === 1;
  }
  const { except = {}, ...conditions } = criteria;
  return { conditions, except: except as FilterConditions, actions, name, enabled };
}

const STEPS = ["Conditions", "Actions", "Exceptions", "Finish"];

function RuleForm({ request, onClose }: { request: RuleRequest; onClose: () => void }) {
  const [draft] = useState(() => draftFor(request));
  const [view, setView] = useState(request.kind);
  const [step, setStep] = useState(0);
  const [conditions, setConditions] = useState<FilterConditions>(draft.conditions);
  const [except, setExcept] = useState<FilterConditions>(draft.except);
  const [actions, setActions] = useState<FilterActions>(draft.actions);
  const [name, setName] = useState(draft.name);
  const [enabled, setEnabled] = useState(draft.enabled);
  // "Always move" means the mail already here too, as in Outlook
  const [runNow, setRunNow] = useState(request.kind === "move");
  const [everything, setEverything] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labels = useLabelStore((s) => s.labels);

  const source = request.kind === "create" ? request.source : undefined;
  const noConditions = Object.keys(conditions).length === 0;
  const valid = filledIn(conditions) && filledIn(except) && actionsReady(actions)
    && (!noConditions || (view === "wizard" && everything));
  const folderName = (id: string) => labels.find((l) => l.id === id)?.name ?? "a folder";

  const save = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const criteria: FilterCriteria = Object.keys(except).length > 0 ? { ...conditions, except } : conditions;
    const ruleName = name.trim() || describeConditions(conditions)[0] || "All mail";
    try {
      if (request.kind === "wizard" && request.rule) {
        await updateFilter(request.rule.id, { name: ruleName, criteria, actions, isEnabled: enabled });
      } else {
        await insertFilter({ accountId: request.accountId, name: ruleName, criteria, actions, isEnabled: enabled });
      }
      window.dispatchEvent(new Event(RULES_CHANGED_EVENT));
      if (!runNow) {
        onClose();
        return;
      }
      const count = await runRuleOnInbox(request.accountId, criteria, actions);
      setDone(`Rule saved. It applied to ${count} ${count === 1 ? "conversation" : "conversations"} already in the Inbox.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const title = view === "move" ? "Always Move Messages" : view === "create" ? "Create Rule" : "Rules Wizard";

  if (done) {
    return (
      <Modal isOpen onClose={onClose} title={title} width="w-[28rem]">
        <div className="p-4 space-y-3">
          <p role="status" className="text-xs text-text-primary">{done}</p>
          <div className="flex justify-end">
            <button onClick={onClose} className={PRIMARY}>Close</button>
          </div>
        </div>
      </Modal>
    );
  }

  const runNowTick = (
    <Tick checked={runNow} onChange={setRunNow}>Also apply it to mail already in the Inbox</Tick>
  );
  const cancel = <button onClick={onClose} disabled={busy} className={PLAIN}>Cancel</button>;
  const errorLine = error && <p role="alert" className="text-xs text-danger">{error}</p>;

  if (view === "move" && request.kind === "move") {
    return (
      <Modal isOpen onClose={onClose} title={title} width="w-[28rem]">
        <div className="p-4 space-y-3">
          <p className="text-xs text-text-primary">
            Move messages {request.field === "from" ? "from" : "sent to"} <strong>{request.label}</strong> to:
          </p>
          <FolderSelect
            accountId={request.accountId}
            label="Folder to move to"
            value={actions.moveTo ?? ""}
            onChange={(id) => setActions({ moveTo: id })}
          />
          {runNowTick}
          {errorLine}
          <div className="flex justify-end gap-2">
            <button onClick={save} disabled={!valid || busy} className={PRIMARY}>OK</button>
            {cancel}
          </div>
        </div>
      </Modal>
    );
  }

  if (view === "create" && source) {
    const set = (key: keyof FilterConditions, value: string | undefined) =>
      setConditions((c) => withKey(c, key, value as never));
    return (
      <Modal isOpen onClose={onClose} title={title} width="w-[30rem]">
        <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
          <fieldset className="space-y-2 border border-border-primary rounded-md p-3">
            <legend className="text-xs font-medium text-text-secondary px-1">
              When I get mail with all of the selected conditions
            </legend>
            {source.senderAddress && (
              <Tick checked={conditions.from !== undefined} onChange={(on) => set("from", on ? source.senderAddress : undefined)}>
                From {source.senderName}
              </Tick>
            )}
            <div className="flex items-center gap-2">
              <Tick checked={conditions.subject !== undefined} onChange={(on) => set("subject", on ? source.subject : undefined)}>
                Subject contains
              </Tick>
              <input
                aria-label="Subject words"
                value={conditions.subject ?? source.subject}
                onChange={(e) => set("subject", e.target.value)}
                className={INPUT}
              />
            </div>
            {source.recipients.length > 0 && (
              <div className="flex items-center gap-2">
                <Tick checked={conditions.sentTo !== undefined} onChange={(on) => set("sentTo", on ? source.recipients[0] : undefined)}>
                  Sent to
                </Tick>
                <select
                  aria-label="Recipient"
                  value={conditions.sentTo ?? source.recipients[0]}
                  onChange={(e) => set("sentTo", e.target.value)}
                  className={INPUT}
                >
                  {source.recipients.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
            )}
          </fieldset>
          <fieldset className="border border-border-primary rounded-md p-3">
            <legend className="text-xs font-medium text-text-secondary px-1">Do the following</legend>
            <ActionList accountId={request.accountId} value={actions} onChange={setActions} simple />
          </fieldset>
          {runNowTick}
          {errorLine}
          <div className="flex justify-end gap-2">
            <button onClick={save} disabled={!valid || busy} className={PRIMARY}>OK</button>
            {cancel}
            <button onClick={() => setView("wizard")} className={PLAIN}>Advanced Options…</button>
          </div>
        </div>
      </Modal>
    );
  }

  const wizardSource = request.kind === "create" ? request.source : undefined;
  return (
    <Modal isOpen onClose={onClose} title={title} width="w-[34rem]">
      <div className="p-4 space-y-3 max-h-[80vh] overflow-y-auto">
        <div className="flex gap-1" role="tablist">
          {STEPS.map((label, i) => (
            <button
              key={label}
              role="tab"
              aria-selected={step === i}
              onClick={() => setStep(i)}
              className={`${BUTTON} flex-1 ${step === i ? "bg-accent/15 text-accent font-medium" : "text-text-tertiary hover:text-text-primary"}`}
            >
              {i + 1}. {label}
            </button>
          ))}
        </div>

        {step === 0 && (
          <>
            <p className="text-xs text-text-secondary">Which conditions do you want to check? All ticked ones must match.</p>
            <ConditionList value={conditions} onChange={setConditions} source={wizardSource} />
          </>
        )}
        {step === 1 && (
          <>
            <p className="text-xs text-text-secondary">What do you want to do with the message?</p>
            <ActionList accountId={request.accountId} value={actions} onChange={setActions} />
          </>
        )}
        {step === 2 && (
          <>
            <p className="text-xs text-text-secondary">Are there any exceptions? A message matching one of these is left alone.</p>
            <ConditionList value={except} onChange={setExcept} source={wizardSource} />
          </>
        )}
        {step === 3 && (
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-xs text-text-secondary">
              Name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={describeConditions(conditions)[0] ?? "All mail"}
                className={INPUT}
              />
            </label>
            <Tick checked={enabled} onChange={setEnabled}>Turn on this rule</Tick>
            {runNowTick}
          </div>
        )}

        <div className="border border-border-primary rounded-md p-2">
          <p className="text-[0.625rem] uppercase tracking-wider text-text-tertiary mb-1">Rule description</p>
          <p className="text-xs text-text-primary break-words">
            After a message arrives: {describeRule(
              Object.keys(except).length > 0 ? { ...conditions, except } : conditions,
              actions,
              folderName,
            )}
          </p>
        </div>

        {noConditions && (
          <Tick checked={everything} onChange={setEverything}>
            Apply this rule to every message I receive
          </Tick>
        )}
        {errorLine}
        <div className="flex justify-end gap-2">
          {cancel}
          <button onClick={() => setStep((s) => s - 1)} disabled={step === 0} className={PLAIN}>‹ Back</button>
          <button onClick={() => setStep((s) => s + 1)} disabled={step === STEPS.length - 1} className={PLAIN}>Next ›</button>
          <button onClick={save} disabled={!valid || busy} className={PRIMARY}>Finish</button>
        </div>
      </div>
    </Modal>
  );
}

export function RuleDialog() {
  const request = useRuleDialogStore((s) => s.request);
  const close = useRuleDialogStore((s) => s.close);
  return request ? <RuleForm request={request} onClose={close} /> : null;
}
