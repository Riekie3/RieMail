/**
 * The In-Reply-To and References headers of a reply (RFC 5322 section 3.6.4).
 *
 * The composer knows the message being replied to by its local database ID.
 * Recipients' mail apps need that message's real Message-ID instead, to keep the
 * conversation together.
 */
import { getDb } from "../db/connection";
import { getAccount } from "../db/accounts";
import type { DbMessage } from "../db/messages";
import { getGmailClient } from "../gmail/tokenManager";
import { parseGmailMessage } from "../gmail/messageParser";
import { parseReferences } from "../threading/threadBuilder";

export type ThreadingHeaders = Pick<
  DbMessage,
  "message_id_header" | "references_header" | "in_reply_to_header"
>;

export interface ReplyHeaders {
  inReplyTo?: string;
  references?: string;
}

/** The Message-IDs in a header value, without brackets (sync sources differ). */
function parseIds(value: string | null): string[] {
  // A line break inside an ID would let it add headers to the outgoing message
  return parseReferences(value).filter((id) => /^[^\s<>]+$/.test(id));
}

export function buildReplyHeaders(parent: ThreadingHeaders): ReplyHeaders {
  const [messageId] = parseIds(parent.message_id_header);
  let ancestors = parseIds(parent.references_header);
  if (ancestors.length === 0) {
    const inReplyTo = parseIds(parent.in_reply_to_header);
    if (inReplyTo.length === 1) ancestors = inReplyTo;
  }
  const chain = [...new Set(messageId ? [...ancestors, messageId] : ancestors)];

  return {
    inReplyTo: messageId ? `<${messageId}>` : undefined,
    references: chain.length > 0 ? chain.map((id) => `<${id}>`).join(" ") : undefined,
  };
}

/**
 * Read a stored message's headers. Gmail mail synced before the headers were
 * saved has none, so they are fetched from Gmail and kept.
 */
async function loadThreadingHeaders(
  accountId: string,
  messageId: string,
): Promise<ThreadingHeaders | null> {
  const db = await getDb();
  const [stored] = await db.select<ThreadingHeaders[]>(
    `SELECT message_id_header, references_header, in_reply_to_header FROM messages
     WHERE account_id = $1 AND id = $2`,
    [accountId, messageId],
  );
  if (!stored) return null;
  if (stored.message_id_header) return stored;

  const account = await getAccount(accountId);
  if (account?.provider !== "gmail_api") return stored;

  const client = await getGmailClient(accountId);
  const parsed = parseGmailMessage(await client.getMessage(messageId));
  const fetched: ThreadingHeaders = {
    message_id_header: parsed.messageIdHeader ?? null,
    references_header: parsed.referencesHeader ?? null,
    in_reply_to_header: parsed.inReplyToHeader ?? null,
  };
  await db.execute(
    `UPDATE messages SET message_id_header = $1, references_header = $2, in_reply_to_header = $3
     WHERE account_id = $4 AND id = $5`,
    [
      fetched.message_id_header,
      fetched.references_header,
      fetched.in_reply_to_header,
      accountId,
      messageId,
    ],
  );
  return fetched;
}

/**
 * Headers for a reply to the message with local ID `parentId`. Empty for a new
 * message, or if they can't be read: that must not stop the message being sent.
 */
export async function getReplyHeaders(
  accountId: string,
  parentId: string | null | undefined,
): Promise<ReplyHeaders> {
  if (!parentId) return {};
  try {
    const parent = await loadThreadingHeaders(accountId, parentId);
    return parent ? buildReplyHeaders(parent) : {};
  } catch (err) {
    console.warn(`Could not read the headers of message ${parentId}:`, err);
    return {};
  }
}

/** The local ID of the message that a saved draft replies to, if any. */
export async function findDraftParentId(
  accountId: string,
  draftMessageId: string,
  threadMessages: DbMessage[],
): Promise<string | null> {
  try {
    const draft = await loadThreadingHeaders(accountId, draftMessageId);
    if (!draft) return null;
    const parentRfcId =
      parseIds(draft.in_reply_to_header)[0] ?? parseIds(draft.references_header).pop();
    if (!parentRfcId) return null;
    const parent = threadMessages.find(
      (m) => m.id !== draftMessageId && parseIds(m.message_id_header)[0] === parentRfcId,
    );
    return parent?.id ?? null;
  } catch (err) {
    console.warn(`Could not find what draft ${draftMessageId} replies to:`, err);
    return null;
  }
}
