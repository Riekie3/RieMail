// Modified for RieMail by Rie Sources. See NOTICE.
/**
 * Open a draft from the Drafts view in the composer, tied to the copy on the
 * server so that saving it replaces that copy instead of adding another.
 */
import { message as showMessage } from "@tauri-apps/plugin-dialog";
import { getAccount } from "../db/accounts";
import { getMessagesForThread, type DbMessage } from "../db/messages";
import {
  currentDraftId,
  draftIdFromMessageId,
  type ImapSmtpProvider,
} from "../email/imapSmtpProvider";
import { getEmailProvider } from "../email/providerFactory";
import type { ParsedMessage } from "../gmail/messageParser";
import { getGmailClient } from "../gmail/tokenManager";
import { findSpecialFolder } from "../imap/messageHelper";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { loadDraftContent } from "./draftContent";
import { findDraftParentId } from "./replyHeaders";

interface FoundDraft {
  /** The draft as sync last stored it. */
  message: DbMessage;
  /** What saving replaces, or null to save a new draft. */
  draftId: string | null;
  isImap: boolean;
  /** A newer version that sync has not brought in yet. */
  newer?: ParsedMessage;
  /** The server could not be asked, so there may be a newer version. */
  unchecked?: boolean;
}

async function findGmailDraft(
  accountId: string,
  threadId: string,
  messages: DbMessage[],
  newest: DbMessage,
): Promise<FoundDraft> {
  const found = { message: newest, draftId: null, isImap: false };
  try {
    const drafts = await (await getGmailClient(accountId)).listDrafts();
    // Each save gives a Gmail draft a new message, which sync may not have yet
    const inThread = drafts.filter((d) => d.message.threadId === threadId);
    const draft =
      drafts.find((d) => d.message.id === newest.id) ??
      (inThread.length === 1 ? inThread[0] : undefined);
    if (!draft) return found;

    const stored = messages.find((m) => m.id === draft.message.id);
    if (stored) return { ...found, message: stored, draftId: draft.id };
    const provider = await getEmailProvider(accountId);
    return { ...found, draftId: draft.id, newer: await provider.fetchMessage(draft.message.id) };
  } catch (err) {
    console.warn("Could not look up the Gmail draft:", err);
    return { ...found, unchecked: true };
  }
}

/** The ID under which saving may replace an IMAP draft, if it safely can. */
function replaceableImapDraftId(
  accountId: string,
  draftsFolder: string,
  draft: DbMessage,
): string | null {
  const savedByThisApp = draftIdFromMessageId(draft.message_id_header);
  if (savedByThisApp) return savedByThisApp;
  // Otherwise the draft is found by the folder and UID in its local ID
  const localId = `imap-${accountId}-${draftsFolder}-${draft.imap_uid}`;
  return draft.id === localId ? localId : null;
}

/** Look on the server for a version saved since the last sync. */
async function findNewestImapCopy(
  accountId: string,
  message: DbMessage,
  draftId: string,
): Promise<FoundDraft> {
  const found = { message, draftId, isImap: true };
  try {
    const provider = (await getEmailProvider(accountId)) as ImapSmtpProvider;
    const copyId = await provider.findDraftCopy(draftId);
    if (!copyId || copyId === message.id) return found;
    return { ...found, newer: await provider.fetchMessage(copyId) };
  } catch (err) {
    console.warn("Could not look for a newer copy of the draft:", err);
    return { ...found, draftId: null, unchecked: true };
  }
}

/** Which message of the conversation is the draft, and its ID on the server. */
async function findDraft(
  accountId: string,
  threadId: string,
  messages: DbMessage[],
): Promise<FoundDraft | null> {
  const newest = messages[messages.length - 1];
  if (!newest) return null;

  const account = await getAccount(accountId);
  if (account?.provider === "pop3") {
    // The draft is stored here, so there is no other copy to look for
    const draft = [...messages].reverse().find((m) => m.id.startsWith("pop-draft-"));
    return { message: draft ?? newest, draftId: draft?.id ?? null, isImap: true };
  }
  if (account?.provider !== "imap") {
    return findGmailDraft(accountId, threadId, messages, newest);
  }

  const draftsFolder = (await findSpecialFolder(accountId, "\\Drafts")) ?? "Drafts";
  // A reply draft shares its conversation with received mail, which may be newer
  // and must never be taken for the draft: saving would delete it from the server
  const draft = [...messages].reverse().find((m) => m.imap_folder === draftsFolder);
  if (!draft) return { message: newest, draftId: null, isImap: true };

  const storedId = replaceableImapDraftId(accountId, draftsFolder, draft);
  const draftId = storedId && currentDraftId(storedId);
  // A draft from another mail app that was never saved here has no later copies
  if (!draftId || draftId === draft.id) return { message: draft, draftId, isImap: true };
  return findNewestImapCopy(accountId, draft, draftId);
}

/** A version read from the server, in the form sync stores messages. */
function asStored(newer: ParsedMessage) {
  return {
    id: newer.id,
    from_address: newer.fromAddress,
    to_addresses: newer.toAddresses,
    cc_addresses: newer.ccAddresses,
    bcc_addresses: newer.bccAddresses,
    subject: newer.subject,
    body_html: newer.bodyHtml,
    body_text: newer.bodyText,
  };
}

function splitAddresses(addresses: string | null): string[] {
  return addresses?.split(",").map((a) => a.trim()).filter(Boolean) ?? [];
}

let latestRequest = 0;

/** Tells whether the user has since moved on, so that a slow draft must not open. */
function watchForOtherActions(): () => boolean {
  const request = ++latestRequest;
  const { openCount, isOpen } = useComposerStore.getState();
  const { activeAccountId } = useAccountStore.getState();
  return () => {
    const composer = useComposerStore.getState();
    return (
      request !== latestRequest ||
      composer.openCount !== openCount ||
      (composer.isOpen && !isOpen) ||
      useAccountStore.getState().activeAccountId !== activeAccountId
    );
  };
}

export async function openSavedDraft(accountId: string, threadId: string): Promise<void> {
  const movedOn = watchForOtherActions();
  const messages = await getMessagesForThread(accountId, threadId);
  const found = await findDraft(accountId, threadId, messages);
  if (!found) return;
  const { message, draftId, isImap, newer, unchecked } = found;
  const draft = newer ? asStored(newer) : message;

  // A reply draft has to stay a reply when it is sent
  const inReplyToMessageId = await findDraftParentId(accountId, message.id, messages);
  const { bodyHtml, attachments, missing } = await loadDraftContent(
    accountId,
    isImap,
    draft,
    newer?.attachments,
  );
  if (movedOn()) return;

  const composer = useComposerStore.getState();
  composer.openComposer({
    mode: "new",
    to: splitAddresses(draft.to_addresses),
    cc: splitAddresses(draft.cc_addresses),
    bcc: splitAddresses(draft.bcc_addresses),
    subject: draft.subject ?? "",
    bodyHtml,
    threadId,
    inReplyToMessageId,
    // Replacing the server copy would delete whatever could not be loaded
    draftId: missing.length > 0 ? null : draftId,
  });
  // Without this the composer would switch the draft to the default From address
  if (draft.from_address) composer.setFromEmail(draft.from_address);
  // Before auto-save starts watching, so that loading is not taken for an edit
  attachments.forEach(composer.addAttachment);

  const problems: string[] = [];
  if (unchecked) problems.push("Could not check the server for a newer version of this draft.");
  if (missing.length > 0) problems.push(`Could not load ${missing.join(", ")} from this draft.`);
  if (problems.length > 0) {
    await showMessage(
      `${problems.join(" ")} The saved draft stays as it is, and saving this message makes a new one.`,
      { title: "Check this draft", kind: "warning" },
    );
  }
}
