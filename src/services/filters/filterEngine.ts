// Modified for RieMail by Rie Sources. See NOTICE.
import type { FilterCriteria, FilterConditions, FilterActions, RuleSound } from "../db/filters";
import { getEnabledFiltersForAccount } from "../db/filters";
import type { ParsedMessage } from "../gmail/messageParser";
import {
  addThreadLabel,
  removeThreadLabel,
  markThreadRead,
  starThread,
  archiveThread,
  trashThread,
  moveThreadToLabel,
} from "../emailActions";
import { getAccount } from "../db/accounts";
import { getDb } from "../db/connection";
import { setThreadCategory } from "../db/threadCategories";
import type { ThreadCategory } from "../db/threadCategories";
import { notifyRuleMatches, type RuleAlert } from "../notifications/notificationManager";
import { playRuleSound } from "./ruleSounds";

/** The parts of a message a rule looks at. */
export type RuleMessage = Pick<ParsedMessage,
  "threadId" | "fromAddress" | "fromName" | "toAddresses" | "ccAddresses" | "subject" |
  "bodyText" | "bodyHtml" | "hasAttachments" | "rawSize" | "date"
> & { attachments?: { filename: string; mimeType: string }[] };

const EMAIL = /[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g;

export function addressesIn(value: string | null | undefined): string[] {
  return (value?.match(EMAIL) ?? []).map((a) => a.toLowerCase());
}

function containsAny(text: string, wanted: string): boolean {
  const haystack = text.toLowerCase();
  return wanted.split(";").map((w) => w.trim().toLowerCase()).filter(Boolean)
    .some((w) => haystack.includes(w));
}

/** Midnight at the start of a YYYY-MM-DD day on this PC. */
function dayStart(day: string, later = 0): number {
  const [y = 0, m = 1, d = 1] = day.split("-").map(Number);
  return new Date(y, m - 1, d + later).getTime();
}

/** One result for each condition that is set. */
function checkConditions(message: RuleMessage, c: FilterConditions, me: string[]): boolean[] {
  const results: boolean[] = [];
  const to = addressesIn(message.toAddresses);
  const cc = addressesIn(message.ccAddresses);
  const mine = (list: string[]) => list.some((a) => me.includes(a));
  const body = `${message.bodyText ?? ""} ${message.bodyHtml ?? ""}`;
  const text = (value: string, wanted: string | undefined) => {
    if (wanted) results.push(containsAny(value, wanted));
  };
  const flag = (set: boolean | undefined, result: () => boolean) => {
    if (set) results.push(result());
  };

  text(`${message.fromName ?? ""} ${message.fromAddress ?? ""}`, c.from);
  text(message.toAddresses ?? "", c.to);
  text(message.subject ?? "", c.subject);
  text(body, c.body);
  text(`${message.toAddresses ?? ""} ${message.ccAddresses ?? ""}`, c.sentTo);
  text(`${message.subject ?? ""} ${body}`, c.subjectOrBody);
  text(message.fromAddress ?? "", c.senderAddress);
  text([...to, ...cc].join(" "), c.recipientAddress);
  flag(c.hasAttachment, () => message.hasAttachments);
  flag(c.onlyToMe, () => to.length > 0 && cc.length === 0 && to.every((a) => me.includes(a)));
  flag(c.nameInTo, () => mine(to));
  flag(c.nameInCc, () => mine(cc));
  flag(c.nameInToOrCc, () => mine(to) || mine(cc));
  flag(c.nameNotInTo, () => !mine(to));
  flag(c.invitation, () => (message.attachments ?? []).some(
    (a) => a.mimeType?.toLowerCase().startsWith("text/calendar") || /\.ics$/i.test(a.filename ?? ""),
  ));
  if (c.largerThanKb) results.push(message.rawSize > c.largerThanKb * 1024);
  if (c.smallerThanKb) results.push(message.rawSize < c.smallerThanKb * 1024);
  if (c.receivedAfter) results.push(message.date >= dayStart(c.receivedAfter));
  if (c.receivedBefore) results.push(message.date < dayStart(c.receivedBefore, 1));
  return results;
}

/**
 * Whether a message matches: every condition holds and no exception does.
 * `me` holds the account's own addresses, in lower case.
 */
export function messageMatchesFilter(
  message: RuleMessage,
  criteria: FilterCriteria,
  me: string[] = [],
): boolean {
  if (!checkConditions(message, criteria, me).every(Boolean)) return false;
  return !(criteria.except && checkConditions(message, criteria.except, me).some(Boolean));
}

export interface FilterResult {
  addLabelIds: string[];
  removeLabelIds: string[];
  markRead: boolean;
  star: boolean;
  /** Label ID of the folder to move to. */
  moveTo?: string;
  category?: string;
}

/**
 * Compute the aggregate label/flag changes from a set of filter actions.
 */
export function computeFilterActions(actions: FilterActions): FilterResult {
  const addLabelIds: string[] = [];
  const removeLabelIds: string[] = [];

  if (actions.applyLabel) {
    addLabelIds.push(actions.applyLabel);
  }

  if (actions.archive) {
    removeLabelIds.push("INBOX");
  }

  if (actions.trash) {
    addLabelIds.push("TRASH");
    removeLabelIds.push("INBOX");
  }

  if (actions.star) {
    addLabelIds.push("STARRED");
  }

  return {
    addLabelIds,
    removeLabelIds,
    markRead: actions.markRead ?? false,
    star: actions.star ?? false,
    ...(actions.moveTo ? { moveTo: actions.moveTo } : {}),
    ...(actions.category ? { category: actions.category } : {}),
  };
}

/** Mail servers have folders, not labels, so a conversation goes to one place. */
async function fileInFolder(accountId: string, threadId: string, result: FilterResult): Promise<void> {
  const folder = result.moveTo
    ?? result.addLabelIds.find((id) => id !== "TRASH" && id !== "STARRED");
  if (result.addLabelIds.includes("TRASH")) await trashThread(accountId, threadId, []);
  else if (folder) await moveThreadToLabel(accountId, threadId, folder);
  else if (result.removeLabelIds.includes("INBOX")) await archiveThread(accountId, threadId, []);
}

interface Rule {
  name: string;
  criteria: FilterCriteria;
  actions: FilterActions;
}

function matchRules(messages: RuleMessage[], rules: Rule[], me: string[]) {
  // Grouped by conversation, so each is changed once
  const threads = new Map<string, FilterResult>();
  const alerts: RuleAlert[] = [];
  let sound: RuleSound | undefined;

  for (const msg of messages) {
    for (const { name, criteria, actions } of rules) {
      if (!messageMatchesFilter(msg, criteria, me)) continue;
      const result = computeFilterActions(actions);
      const existing = threads.get(msg.threadId);
      if (existing) {
        existing.addLabelIds.push(...result.addLabelIds);
        existing.removeLabelIds.push(...result.removeLabelIds);
        existing.markRead = existing.markRead || result.markRead;
        existing.star = existing.star || result.star;
        // The first rule in the list decides the folder and category
        existing.moveTo ??= result.moveTo;
        existing.category ??= result.category;
      } else {
        threads.set(msg.threadId, result);
      }
      if (actions.alert) {
        alerts.push({
          rule: name,
          from: msg.fromName ?? msg.fromAddress ?? "Unknown",
          subject: msg.subject ?? "",
          threadId: msg.threadId,
        });
      }
      sound ??= actions.sound;
      if (actions.stop) break;
    }
  }
  return { threads, alerts, sound };
}

/** Never throws: one conversation failing must not stop the others. */
async function applyToThread(
  accountId: string,
  threadId: string,
  result: FilterResult,
  usesFolders: boolean,
): Promise<void> {
  const addLabels = [...new Set(result.addLabelIds)];
  const removeLabels = [...new Set(result.removeLabelIds)];

  try {
    if (result.category) await setThreadCategory(accountId, threadId, result.category as ThreadCategory, true);
    if (result.markRead) await markThreadRead(accountId, threadId, [], true);
    if (result.star) await starThread(accountId, threadId, [], true);

    // Filed last: a server finds the messages by the folder they are in
    if (usesFolders) {
      await fileInFolder(accountId, threadId, result);
      return;
    }
    for (const labelId of addLabels) {
      await addThreadLabel(accountId, threadId, labelId);
    }
    for (const labelId of removeLabels) {
      await removeThreadLabel(accountId, threadId, labelId);
    }
    if (result.moveTo && !addLabels.includes("TRASH")) {
      await moveThreadToLabel(accountId, threadId, result.moveTo);
    }
  } catch (err) {
    console.error(`Failed to apply filter actions to thread ${threadId}:`, err);
  }
}

async function accountInfo(accountId: string) {
  const account = await getAccount(accountId);
  return {
    me: account?.email ? [account.email.toLowerCase()] : [],
    usesFolders: account?.provider === "imap" || account?.provider === "pop3",
  };
}

/** Apply all enabled rules to newly arrived messages. */
export async function applyFiltersToMessages(
  accountId: string,
  messages: ParsedMessage[],
): Promise<void> {
  const filters = await getEnabledFiltersForAccount(accountId);
  if (filters.length === 0) return;

  // Parsed once, not once per message
  const rules = filters.flatMap((filter): Rule[] => {
    try {
      return [{
        name: filter.name,
        criteria: JSON.parse(filter.criteria_json) as FilterCriteria,
        actions: JSON.parse(filter.actions_json) as FilterActions,
      }];
    } catch {
      return [];
    }
  });
  if (rules.length === 0) return;

  const { me, usesFolders } = await accountInfo(accountId);
  const { threads, alerts, sound } = matchRules(messages, rules, me);

  await Promise.allSettled(
    [...threads].map(([threadId, result]) => applyToThread(accountId, threadId, result, usesFolders)),
  );
  if (alerts.length > 0) notifyRuleMatches(alerts, accountId);
  if (sound) await playRuleSound(sound);
}

interface StoredMessage {
  id: string;
  thread_id: string;
  from_name: string | null;
  from_address: string | null;
  to_addresses: string | null;
  cc_addresses: string | null;
  subject: string | null;
  date: number;
  raw_size: number | null;
  body_text?: string | null;
  body_html?: string | null;
}

const PAGE = 500;

/** Run one rule on the mail already in the Inbox. Returns how many conversations it changed. */
export async function runRuleOnInbox(
  accountId: string,
  criteria: FilterCriteria,
  actions: FilterActions,
): Promise<number> {
  const db = await getDb();
  const { me, usesFolders } = await accountInfo(accountId);
  const wantsBody = [criteria, criteria.except].some((c) => c?.body || c?.subjectOrBody);
  // Alerts and sounds are for mail as it arrives
  const rule: Rule = { name: "", criteria, actions: { ...actions, alert: false, sound: undefined } };

  const found: RuleMessage[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await db.select<StoredMessage[]>(
      `SELECT m.id, m.thread_id, m.from_name, m.from_address, m.to_addresses, m.cc_addresses,
              m.subject, m.date, m.raw_size${wantsBody ? ", m.body_text, m.body_html" : ""}
       FROM messages m
       INNER JOIN thread_labels tl ON tl.account_id = m.account_id AND tl.thread_id = m.thread_id
       WHERE m.account_id = $1 AND tl.label_id = 'INBOX'
       ORDER BY m.date DESC, m.id LIMIT ${PAGE} OFFSET $2`,
      [accountId, offset],
    );
    if (rows.length === 0) break;
    const files = await db.select<{ message_id: string; filename: string | null; mime_type: string | null }[]>(
      `SELECT message_id, filename, mime_type FROM attachments
       WHERE account_id = $1 AND COALESCE(is_inline, 0) = 0
         AND message_id IN (${rows.map((_, i) => `$${i + 2}`).join(", ")})`,
      [accountId, ...rows.map((r) => r.id)],
    );
    for (const row of rows) {
      const from = row.from_address?.toLowerCase() ?? "";
      // The account's own replies are not incoming mail, unless sent to itself
      if (me.includes(from)
        && !addressesIn(`${row.to_addresses ?? ""},${row.cc_addresses ?? ""}`).some((a) => me.includes(a))) {
        continue;
      }
      const attachments = files.filter((f) => f.message_id === row.id)
        .map((f) => ({ filename: f.filename ?? "", mimeType: f.mime_type ?? "" }));
      found.push({
        threadId: row.thread_id,
        fromName: row.from_name,
        fromAddress: row.from_address,
        toAddresses: row.to_addresses,
        ccAddresses: row.cc_addresses,
        subject: row.subject,
        date: row.date,
        rawSize: row.raw_size ?? 0,
        bodyText: row.body_text ?? null,
        bodyHtml: row.body_html ?? null,
        hasAttachments: attachments.length > 0,
        attachments,
      });
    }
    if (rows.length < PAGE) break;
  }

  const { threads } = matchRules(found, [rule], me);
  // One at a time: a mail server would refuse hundreds of connections at once
  for (const [threadId, result] of threads) {
    await applyToThread(accountId, threadId, result, usesFolders);
  }
  if (threads.size > 0) window.dispatchEvent(new Event("riemail-sync-done"));
  return threads.size;
}
