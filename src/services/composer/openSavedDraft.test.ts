import { describe, it, expect, vi, beforeEach } from "vitest";
import { useComposerStore } from "@/stores/composerStore";
import type { DbMessage } from "@/services/db/messages";
import { openSavedDraft } from "./openSavedDraft";

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getMessagesForThread: vi.fn(),
  getAttachmentsForMessage: vi.fn(),
  findSpecialFolder: vi.fn(),
  getGmailClient: vi.fn(),
}));

vi.mock("@/services/db/accounts", () => ({ getAccount: mocks.getAccount }));
vi.mock("@/services/db/messages", () => ({
  getMessagesForThread: mocks.getMessagesForThread,
  upsertMessage: vi.fn(),
}));
vi.mock("@/services/db/attachments", () => ({
  getAttachmentsForMessage: mocks.getAttachmentsForMessage,
}));
vi.mock("@/services/imap/messageHelper", () => ({ findSpecialFolder: mocks.findSpecialFolder }));
vi.mock("@/services/gmail/tokenManager", () => ({ getGmailClient: mocks.getGmailClient }));
vi.mock("./replyHeaders", () => ({ findDraftParentId: vi.fn().mockResolvedValue(null) }));

function message(folder: string, uid: number, fields: Partial<DbMessage> = {}): DbMessage {
  return {
    id: `imap-acc-1-${folder}-${uid}`,
    imap_folder: folder,
    imap_uid: uid,
    from_address: "alias@example.org",
    to_addresses: "you@example.com",
    cc_addresses: "copy@example.com",
    bcc_addresses: null,
    subject: `Message ${uid}`,
    body_html: `<p>Body ${uid}</p>`,
    body_text: null,
    message_id_header: `message-${uid}@example.com`,
    ...fields,
  } as DbMessage;
}

async function open(...messages: DbMessage[]) {
  mocks.getMessagesForThread.mockResolvedValue(messages);
  await openSavedDraft("acc-1", "thread-1");
  return useComposerStore.getState();
}

describe("openSavedDraft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useComposerStore.getState().closeComposer();
    mocks.getAccount.mockResolvedValue({ id: "acc-1", provider: "imap" });
    mocks.findSpecialFolder.mockResolvedValue("INBOX.Drafts");
    mocks.getAttachmentsForMessage.mockResolvedValue([]);
  });

  it("opens the draft with its recipients, body and From address", async () => {
    const state = await open(message("INBOX.Drafts", 7));

    expect(state.isOpen).toBe(true);
    expect(state.to).toEqual(["you@example.com"]);
    expect(state.cc).toEqual(["copy@example.com"]);
    expect(state.subject).toBe("Message 7");
    expect(state.bodyHtml).toBe("<p>Body 7</p>");
    expect(state.fromEmail).toBe("alias@example.org");
    expect(state.threadId).toBe("thread-1");
  });

  it("ties a draft saved by this app to its server copies", async () => {
    const state = await open(
      message("INBOX.Drafts", 7, { message_id_header: "draft.abc-123@riemail.local" }),
    );

    expect(state.draftId).toBe("imap-draft:abc-123");
  });

  it("ties a draft from another mail app to its folder and UID", async () => {
    const state = await open(message("INBOX.Drafts", 7));

    expect(state.draftId).toBe("imap-acc-1-INBOX.Drafts-7");
  });

  it("never lets saving replace received mail that is newer than the draft", async () => {
    const state = await open(message("INBOX.Drafts", 7), message("INBOX", 40));

    expect(state.subject).toBe("Message 7");
    expect(state.draftId).toBe("imap-acc-1-INBOX.Drafts-7");
  });

  it("replaces nothing if no message is in the Drafts folder", async () => {
    const state = await open(message("INBOX", 40));

    expect(state.draftId).toBeNull();
  });

  it("keeps the server copy of a draft with attachments, which are not loaded", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([{ id: "att-1" }]);

    const state = await open(message("INBOX.Drafts", 7));

    expect(state.draftId).toBeNull();
  });

  it("keeps the server copy of a draft with embedded images", async () => {
    const state = await open(
      message("INBOX.Drafts", 7, { body_html: '<img src="cid:picture@example.com">' }),
    );

    expect(state.draftId).toBeNull();
  });

  it("looks up a Gmail draft's ID through Gmail", async () => {
    mocks.getAccount.mockResolvedValue({ id: "acc-1", provider: "gmail_api" });
    mocks.getGmailClient.mockResolvedValue({
      listDrafts: vi.fn().mockResolvedValue([{ id: "r-55", message: { id: "18c1a2b3" } }]),
    });

    const state = await open(message("INBOX", 1, { id: "18c1a2b3", imap_folder: null, imap_uid: null }));

    expect(state.draftId).toBe("r-55");
  });
});
