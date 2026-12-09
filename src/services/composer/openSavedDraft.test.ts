import { describe, it, expect, vi, beforeEach } from "vitest";
import { useComposerStore } from "@/stores/composerStore";
import type { DbMessage } from "@/services/db/messages";
import { buildRawEmail } from "@/utils/emailBuilder";
import { openSavedDraft } from "./openSavedDraft";

const mocks = vi.hoisted(() => ({
  getAccount: vi.fn(),
  getMessagesForThread: vi.fn(),
  getAttachmentsForMessage: vi.fn(),
  findSpecialFolder: vi.fn(),
  getGmailClient: vi.fn(),
  getEmailProvider: vi.fn(),
  fetchAttachment: vi.fn(),
  fetchMessage: vi.fn(),
  findDraftCopy: vi.fn(),
  currentDraftId: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@/services/email/imapSmtpProvider", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/email/imapSmtpProvider")>()),
  currentDraftId: mocks.currentDraftId,
}));

vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: mocks.getEmailProvider }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ message: mocks.warn }));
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

function attachment(partId: string, filename: string, mimeType: string, contentId: string | null = null) {
  return { filename, mime_type: mimeType, gmail_attachment_id: partId, content_id: contentId };
}

/** Makes the next attachment fetch wait until the returned function is called. */
function slowFetch(): () => void {
  let finish: () => void = () => {};
  const result = new Promise((resolve) => {
    finish = () => resolve({ data: btoa("zip"), size: 4 });
  });
  mocks.fetchAttachment.mockImplementationOnce(() => result);
  return () => finish();
}

/** A draft this app saved, as it was at the last sync. */
function syncedDraft(): DbMessage {
  return message("INBOX.Drafts", 7, { message_id_header: "draft.abc-123@riemail.local" });
}

/** A version of it that the server has and sync has not brought in yet. */
function serverCopy(id: string, attachments: object[] = []) {
  return {
    id,
    fromAddress: "other@example.org",
    toAddresses: "new@example.com",
    ccAddresses: null,
    bccAddresses: "hidden@example.com",
    subject: "Newer",
    bodyHtml: "<p>Newer body</p>",
    bodyText: null,
    attachments,
  };
}

const PDF = {
  filename: "new.pdf",
  mimeType: "application/pdf",
  size: 3,
  gmailAttachmentId: "2",
  contentId: null,
  isInline: false,
};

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
    mocks.fetchAttachment.mockReset();
    mocks.getEmailProvider.mockResolvedValue({
      fetchAttachment: mocks.fetchAttachment,
      fetchMessage: mocks.fetchMessage,
      findDraftCopy: mocks.findDraftCopy,
    });
    mocks.findDraftCopy.mockResolvedValue(null);
    mocks.currentDraftId.mockImplementation((draftId: string) => draftId);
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

  it("loads the draft's attachments, so that saving can replace the server copy", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([attachment("2", "report.pdf", "application/pdf")]);
    mocks.fetchAttachment.mockResolvedValue({ data: btoa("%PDF-1.7"), size: 12 });

    const state = await open(message("INBOX.Drafts", 7));

    expect(mocks.fetchAttachment).toHaveBeenCalledWith("imap-acc-1-INBOX.Drafts-7", "2");
    expect(state.attachments).toHaveLength(1);
    expect(state.attachments[0]).toMatchObject({
      filename: "report.pdf",
      mimeType: "application/pdf",
      size: 8,
      content: btoa("%PDF-1.7"),
    });
    expect(state.attachments[0]!.file.name).toBe("report.pdf");
    expect(state.attachments[0]!.file.size).toBe(8);
    expect(state.draftId).toBe("imap-acc-1-INBOX.Drafts-7");
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("puts embedded images back into the body", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([
      attachment("1.2", "picture.png", "image/png", "picture@example.com"),
    ]);
    mocks.fetchAttachment.mockResolvedValue({ data: btoa("PNG"), size: 4 });

    const state = await open(
      message("INBOX.Drafts", 7, { body_html: "<p>Look</p><img alt='x' src='cid:picture%40example.com'>" }),
    );

    expect(state.bodyHtml).toBe(`<p>Look</p><img alt='x' src="data:image/png;base64,${btoa("PNG")}">`);
    expect(state.attachments).toEqual([]);
    expect(state.draftId).toBe("imap-acc-1-INBOX.Drafts-7");
    // The saved copy gets the image back as an embedded part
    const raw = buildRawEmail({ from: "me@example.com", to: [], subject: "", htmlBody: state.bodyHtml });
    expect(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))).toMatch(/Content-ID: <inline_/);
  });

  it("keeps a file with a Content-ID that the body does not show as an attachment", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([
      attachment("2", "photo.jpg", "image/jpeg", "photo@example.com"),
    ]);
    mocks.fetchAttachment.mockResolvedValue({ data: btoa("JPG"), size: 4 });

    const state = await open(message("INBOX.Drafts", 7));

    expect(state.attachments.map((a) => a.filename)).toEqual(["photo.jpg"]);
  });

  it("keeps the server copy and says so if an attachment cannot be fetched", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([
      attachment("2", "here.txt", "text/plain"),
      attachment("3", "gone.txt", "text/plain"),
    ]);
    mocks.fetchAttachment.mockImplementation(async (_messageId: string, partId: string) => {
      if (partId === "3") throw new Error("offline");
      return { data: btoa("here"), size: 4 };
    });

    const state = await open(message("INBOX.Drafts", 7));

    expect(state.subject).toBe("Message 7");
    expect(state.attachments.map((a) => a.filename)).toEqual(["here.txt"]);
    expect(state.draftId).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("gone.txt"), expect.anything());
  });

  it("keeps the server copy and says so if an embedded image is missing", async () => {
    const body = '<img src="cid:picture@example.com">';

    const state = await open(message("INBOX.Drafts", 7, { body_html: body }));

    expect(state.bodyHtml).toBe(body);
    expect(state.draftId).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("image"), expect.anything());
  });

  it("needs no connection to open a draft without attachments", async () => {
    await open(message("INBOX.Drafts", 7));

    expect(mocks.getEmailProvider).not.toHaveBeenCalled();
  });

  it("does not replace a message opened while attachments were loading", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([attachment("2", "big.zip", "application/zip")]);
    const finish = slowFetch();
    mocks.getMessagesForThread.mockResolvedValue([message("INBOX.Drafts", 7)]);

    const opening = openSavedDraft("acc-1", "thread-1");
    await vi.waitFor(() => expect(mocks.fetchAttachment).toHaveBeenCalled());
    useComposerStore.getState().openComposer({ subject: "Newer" });
    finish();
    await opening;

    expect(useComposerStore.getState().subject).toBe("Newer");
    expect(useComposerStore.getState().attachments).toEqual([]);
  });

  it("opens the draft clicked last, even if an earlier one finishes loading first", async () => {
    mocks.getAttachmentsForMessage.mockResolvedValue([attachment("2", "big.zip", "application/zip")]);
    const finishFirst = slowFetch();
    const finishSecond = slowFetch();
    mocks.getMessagesForThread.mockImplementation(async (_accountId: string, threadId: string) => [
      message("INBOX.Drafts", threadId === "first" ? 1 : 2),
    ]);

    const first = openSavedDraft("acc-1", "first");
    await vi.waitFor(() => expect(mocks.fetchAttachment).toHaveBeenCalledTimes(1));
    const second = openSavedDraft("acc-1", "second");
    await vi.waitFor(() => expect(mocks.fetchAttachment).toHaveBeenCalledTimes(2));
    finishFirst();
    await first;
    expect(useComposerStore.getState().isOpen).toBe(false);
    finishSecond();
    await second;

    expect(useComposerStore.getState().subject).toBe("Message 2");
  });

  it("fetches a Gmail draft's attachments with their current IDs", async () => {
    mocks.getAccount.mockResolvedValue({ id: "acc-1", provider: "gmail_api" });
    mocks.getGmailClient.mockResolvedValue({
      listDrafts: vi.fn().mockResolvedValue([{ id: "r-55", message: { id: "18c1a2b3" } }]),
    });
    // Gmail's attachment IDs change, so the stored one may no longer work
    mocks.getAttachmentsForMessage.mockResolvedValue([attachment("stale", "a.bin", "application/octet-stream")]);
    mocks.fetchMessage.mockResolvedValue({
      attachments: [
        { filename: "a.bin", mimeType: "application/octet-stream", size: 2, gmailAttachmentId: "fresh", contentId: null, isInline: false },
      ],
    });
    // Gmail answers in the URL-safe alphabet, without padding
    mocks.fetchAttachment.mockResolvedValue({ data: "-_8", size: 2 });

    const state = await open(message("INBOX", 1, { id: "18c1a2b3", imap_folder: null, imap_uid: null }));

    expect(mocks.fetchAttachment).toHaveBeenCalledWith("18c1a2b3", "fresh");
    expect(state.attachments.map((a) => [a.content, a.size])).toEqual([["+/8=", 2]]);
    expect(state.draftId).toBe("r-55");
  });

  it("opens the newest copy on the server when sync is behind", async () => {
    mocks.findDraftCopy.mockResolvedValue("imap-acc-1-INBOX.Drafts-9");
    mocks.fetchMessage.mockResolvedValue(serverCopy("imap-acc-1-INBOX.Drafts-9", [PDF]));
    mocks.fetchAttachment.mockResolvedValue({ data: btoa("pdf"), size: 4 });

    const state = await open(syncedDraft());

    expect(mocks.findDraftCopy).toHaveBeenCalledWith("imap-draft:abc-123");
    expect(state.subject).toBe("Newer");
    expect(state.bodyHtml).toBe("<p>Newer body</p>");
    expect(state.to).toEqual(["new@example.com"]);
    expect(state.cc).toEqual([]);
    expect(state.bcc).toEqual(["hidden@example.com"]);
    expect(state.fromEmail).toBe("other@example.org");
    expect(mocks.fetchAttachment).toHaveBeenCalledWith("imap-acc-1-INBOX.Drafts-9", "2");
    expect(state.attachments.map((a) => a.filename)).toEqual(["new.pdf"]);
    expect(state.draftId).toBe("imap-draft:abc-123");
  });

  it("does not fetch a draft again that sync is up to date with", async () => {
    mocks.findDraftCopy.mockResolvedValue("imap-acc-1-INBOX.Drafts-7");

    const state = await open(syncedDraft());

    expect(mocks.fetchMessage).not.toHaveBeenCalled();
    expect(state.subject).toBe("Message 7");
  });

  it("follows a draft from another mail app to what replaced it", async () => {
    mocks.currentDraftId.mockReturnValue("imap-draft:new-1");
    mocks.findDraftCopy.mockResolvedValue("imap-acc-1-INBOX.Drafts-9");
    mocks.fetchMessage.mockResolvedValue(serverCopy("imap-acc-1-INBOX.Drafts-9"));

    const state = await open(message("INBOX.Drafts", 7));

    expect(mocks.currentDraftId).toHaveBeenCalledWith("imap-acc-1-INBOX.Drafts-7");
    expect(state.subject).toBe("Newer");
    expect(state.draftId).toBe("imap-draft:new-1");
  });

  it("replaces nothing and says so if the server cannot be asked", async () => {
    mocks.findDraftCopy.mockRejectedValue(new Error("offline"));

    const state = await open(syncedDraft());

    expect(state.subject).toBe("Message 7");
    expect(state.draftId).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("newer version"), expect.anything());
  });

  it("opens a newer Gmail draft that sync has not brought in yet", async () => {
    mocks.getAccount.mockResolvedValue({ id: "acc-1", provider: "gmail_api" });
    mocks.getGmailClient.mockResolvedValue({
      listDrafts: vi.fn().mockResolvedValue([
        { id: "r-1", message: { id: "elsewhere", threadId: "thread-2" } },
        { id: "r-55", message: { id: "newer", threadId: "thread-1" } },
      ]),
    });
    mocks.fetchMessage.mockResolvedValue(serverCopy("newer", [PDF]));
    mocks.fetchAttachment.mockResolvedValue({ data: btoa("pdf"), size: 4 });

    const state = await open(message("INBOX", 1, { id: "older", imap_folder: null, imap_uid: null }));

    expect(mocks.fetchMessage).toHaveBeenCalledTimes(1);
    expect(mocks.fetchMessage).toHaveBeenCalledWith("newer");
    expect(mocks.fetchAttachment).toHaveBeenCalledWith("newer", "2");
    expect(state.subject).toBe("Newer");
    expect(state.draftId).toBe("r-55");
  });

  it("says so if Gmail cannot be asked for the newest version", async () => {
    mocks.getAccount.mockResolvedValue({ id: "acc-1", provider: "gmail_api" });
    mocks.getGmailClient.mockRejectedValue(new Error("offline"));

    const state = await open(message("INBOX", 1, { id: "older", imap_folder: null, imap_uid: null }));

    expect(state.draftId).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("newer version"), expect.anything());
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
