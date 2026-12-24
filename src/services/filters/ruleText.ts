// Added for RieMail by Rie Sources.
/** The wording of rule conditions and actions, shared by the wizard and the rule list. */
import type { FilterActions, FilterConditions, FilterCriteria } from "../db/filters";
import type { DbMessage } from "../db/messages";
import { addressesIn } from "./filterEngine";

export interface ConditionDef {
  key: keyof FilterConditions;
  type: "text" | "flag" | "number" | "date";
  label: string;
}

export const CONDITIONS: ConditionDef[] = [
  { key: "from", type: "text", label: "from these people or addresses" },
  { key: "subject", type: "text", label: "with these words in the subject" },
  { key: "sentTo", type: "text", label: "sent to these people or addresses" },
  { key: "subjectOrBody", type: "text", label: "with these words in the subject or body" },
  { key: "onlyToMe", type: "flag", label: "sent only to me" },
  { key: "nameInTo", type: "flag", label: "where my name is in the To box" },
  { key: "nameInCc", type: "flag", label: "where my name is in the Cc box" },
  { key: "nameInToOrCc", type: "flag", label: "where my name is in the To or Cc box" },
  { key: "nameNotInTo", type: "flag", label: "where my name is not in the To box" },
  { key: "body", type: "text", label: "with these words in the body" },
  { key: "to", type: "text", label: "with these words in the To line" },
  { key: "recipientAddress", type: "text", label: "with these words in a recipient's address" },
  { key: "senderAddress", type: "text", label: "with these words in the sender's address" },
  { key: "hasAttachment", type: "flag", label: "which has an attachment" },
  { key: "invitation", type: "flag", label: "which is a meeting invitation" },
  { key: "largerThanKb", type: "number", label: "larger than (KB)" },
  { key: "smallerThanKb", type: "number", label: "smaller than (KB)" },
  { key: "receivedAfter", type: "date", label: "received on or after" },
  { key: "receivedBefore", type: "date", label: "received on or before" },
];

export function describeConditions(conditions: FilterConditions): string[] {
  return CONDITIONS.flatMap(({ key, type, label }) => {
    const value = conditions[key];
    if (!value) return [];
    return [type === "flag" ? label : `${label}: ${value}`];
  });
}

export function describeActions(actions: FilterActions, folderName: (id: string) => string): string[] {
  return [
    actions.moveTo && `move it to ${folderName(actions.moveTo)}`,
    actions.applyLabel && `label it ${folderName(actions.applyLabel)}`,
    actions.category && `put it in the ${actions.category} category`,
    actions.markRead && "mark it as read",
    actions.star && "star it",
    actions.archive && "archive it",
    actions.trash && "move it to Trash",
    actions.alert && "show an alert",
    actions.sound && `play ${actions.sound.name}`,
    actions.stop && "stop processing more rules",
  ].filter((line): line is string => Boolean(line));
}

export function describeRule(
  criteria: FilterCriteria,
  actions: FilterActions,
  folderName: (id: string) => string,
): string {
  const when = describeConditions(criteria);
  const unless = criteria.except ? describeConditions(criteria.except) : [];
  return [
    when.length > 0 ? when.join(" and ") : "every message",
    unless.length > 0 ? `except ${unless.join(" or ")}` : "",
    `→ ${describeActions(actions, folderName).join(", ") || "do nothing"}`,
  ].filter(Boolean).join(" ");
}

/** What a right-clicked conversation offers to make a rule from. */
export interface RuleSource {
  senderName: string;
  senderAddress: string;
  subject: string;
  /** Other people the message was sent to. */
  recipients: string[];
}

export function ruleSourceFrom(
  messages: Pick<DbMessage, "from_name" | "from_address" | "to_addresses" | "cc_addresses" | "subject">[],
  myAddress: string,
): RuleSource | null {
  const me = myAddress.toLowerCase();
  // The latest message someone else sent; otherwise the latest at all
  const message = [...messages].reverse().find((m) => m.from_address?.toLowerCase() !== me)
    ?? messages[messages.length - 1];
  if (!message) return null;
  const recipients = addressesIn(`${message.to_addresses ?? ""},${message.cc_addresses ?? ""}`);
  return {
    senderName: message.from_name || message.from_address || "",
    senderAddress: message.from_address ?? "",
    subject: (message.subject ?? "").replace(/^(\s*(re|fw|fwd)\s*:)+\s*/i, ""),
    recipients: [...new Set(recipients)].filter((a) => a !== me).slice(0, 10),
  };
}
