/**
 * Open a draft from the Drafts view in the composer, tied to the copy on the
 * server so that saving it replaces that copy instead of adding another.
 */
import { getAccount } from "../db/accounts";
import { getAttachmentsForMessage } from "../db/attachments";
import { getMessagesForThread, type DbMessage } from "../db/messages";
import { draftIdFromMessageId } from "../email/imapSmtpProvider";
import { getGmailClient } from "../gmail/tokenManager";
import { findSpecialFolder } from "../imap/messageHelper";
import { useComposerStore } from "@/stores/composerStore";
import { findDraftParentId } from "./replyHeaders";

/** The server's ID for a Gmail draft. */
async function findGmailDraftId(accountId: string, messageId: string): Promise<string | null> {
  try {
    const client = await getGmailClient(accountId);
    const drafts = await client.listDrafts();
    return drafts.find((d) => d.message.id === messageId)?.id ?? null;
  } catch {
    // Without the ID, saving creates a new draft
    return null;
  }
}

/** The ID under which saving may replace an IMAP draft, if it safely can. */
async function replaceableImapDraftId(
  accountId: string,
  draftsFolder: string,
  draft: DbMessage,
): Promise<string | null> {
  // The composer does not load a saved draft's attachments or embedded images,
  // so replacing the server copy would delete them
  if (/src=["']cid:/i.test(draft.body_html ?? "")) return null;
  if ((await getAttachmentsForMessage(accountId, draft.id)).length > 0) return null;

  const savedByThisApp = draftIdFromMessageId(draft.message_id_header);
  if (savedByThisApp) return savedByThisApp;
  // Otherwise the draft is found by the folder and UID in its local ID
  const localId = `imap-${accountId}-${draftsFolder}-${draft.imap_uid}`;
  return draft.id === localId ? localId : null;
}

/** Which message of the conversation is the draft, and its ID on the server. */
async function findDraft(
  accountId: string,
  messages: DbMessage[],
): Promise<{ message: DbMessage; draftId: string | null } | null> {
  const newest = messages[messages.length - 1];
  if (!newest) return null;

  const account = await getAccount(accountId);
  if (account?.provider !== "imap") {
    return { message: newest, draftId: await findGmailDraftId(accountId, newest.id) };
  }

  const draftsFolder = (await findSpecialFolder(accountId, "\\Drafts")) ?? "Drafts";
  // A reply draft shares its conversation with received mail, which may be newer
  // and must never be taken for the draft: saving would delete it from the server
  const draft = [...messages].reverse().find((m) => m.imap_folder === draftsFolder);
  if (!draft) return { message: newest, draftId: null };
  return { message: draft, draftId: await replaceableImapDraftId(accountId, draftsFolder, draft) };
}

function splitAddresses(addresses: string | null): string[] {
  return addresses?.split(",").map((a) => a.trim()).filter(Boolean) ?? [];
}

export async function openSavedDraft(accountId: string, threadId: string): Promise<void> {
  const messages = await getMessagesForThread(accountId, threadId);
  const found = await findDraft(accountId, messages);
  if (!found) return;
  const { message, draftId } = found;

  // A reply draft has to stay a reply when it is sent
  const inReplyToMessageId = await findDraftParentId(accountId, message.id, messages);

  const composer = useComposerStore.getState();
  composer.openComposer({
    mode: "new",
    to: splitAddresses(message.to_addresses),
    cc: splitAddresses(message.cc_addresses),
    bcc: splitAddresses(message.bcc_addresses),
    subject: message.subject ?? "",
    bodyHtml: message.body_html ?? message.body_text ?? "",
    threadId,
    inReplyToMessageId,
    draftId,
  });
  // Without this the composer would switch the draft to the default From address
  if (message.from_address) composer.setFromEmail(message.from_address);
}
