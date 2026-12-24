// Added for RieMail by Rie Sources.
import { create } from "zustand";
import type { DbFilterRule } from "@/services/db/filters";
import type { RuleSource } from "@/services/filters/ruleText";

export type RuleRequest = { accountId: string } & (
  /** "Always move messages from/to …" */
  | { kind: "move"; field: "from" | "sentTo"; value: string; label: string }
  /** "Create rule…" for a message */
  | { kind: "create"; source: RuleSource }
  /** The wizard, for a new rule or one being changed */
  | { kind: "wizard"; rule?: DbFilterRule }
);

interface RuleDialogState {
  request: RuleRequest | null;
  open: (request: RuleRequest) => void;
  close: () => void;
}

export const useRuleDialogStore = create<RuleDialogState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));
