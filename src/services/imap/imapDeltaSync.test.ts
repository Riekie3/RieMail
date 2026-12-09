// @vitest-environment node
/**
 * Delta sync against a real SQLite database and a fake IMAP server.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import type { ImapMessage, DeltaCheckRequest } from "./tauriCommands";

vi.mock("@tauri-apps/plugin-sql", async () => {
  const { createSqliteDatabase } = await import("@/test/sqliteDatabase");
  const database = createSqliteDatabase();
  return { default: { get: () => database } };
});
vi.mock("./tauriCommands", () => ({
  imapListFolders: vi.fn(),
  imapGetFolderStatus: vi.fn(),
  imapFetchMessages: vi.fn(),
  imapFetchNewUids: vi.fn(),
  imapSearchFolder: vi.fn(),
  imapSearchAllUids: vi.fn(),
  imapDeltaCheck: vi.fn(),
}));
vi.mock("./imapConfigBuilder", () => ({ buildImapConfig: vi.fn(() => ({})) }));
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
  updateAccountSyncState: vi.fn(),
}));

import { imapInitialSync, imapDeltaSync } from "./imapSync";
import { forgetMissingMessages } from "./deltaStore";
import {
  imapListFolders,
  imapFetchMessages,
  imapSearchFolder,
  imapSearchAllUids,
  imapDeltaCheck,
} from "./tauriCommands";
import { getAccount } from "../db/accounts";
import { getDb } from "../db/connection";
import { runMigrations } from "../db/migrations";
import { upsertMessage } from "../db/messages";
import { upsertThread, setThreadLabels } from "../db/threads";
import {
  createMockImapAccount,
  createMockImapFolder,
  createMockImapFolderStatus,
  createMockImapMessage,
} from "@/test/mocks";

const ACCOUNT = "acc-imap";
const NOW = Math.floor(Date.now() / 1000);

// ---------------------------------------------------------------------------
// Fake server
// ---------------------------------------------------------------------------

type Folder = "INBOX" | "Sent" | "Trash";

let mailboxes: Record<string, ImapMessage[]> = {};
let uidvalidity = 1;
let nextUid = 1;
/** Folders whose full listing the server fails to give. */
let unlisted = new Set<string>();

function deleteOnServer(msg: ImapMessage): void {
  mailboxes[msg.folder] = mailboxes[msg.folder]!.filter((m) => m.uid !== msg.uid);
}

/** What another mail app does when you move a message: new folder, new UID. */
function moveOnServer(msg: ImapMessage, to: Folder): ImapMessage {
  deleteOnServer(msg);
  return deliver(to, { ...msg, uid: nextUid, folder: to });
}

/** Put a message on the server. Message-IDs are bare, as the Rust parser returns them. */
function deliver(folder: Folder, overrides: Partial<ImapMessage>): ImapMessage {
  const uid = nextUid++;
  const msg = createMockImapMessage({
    uid,
    folder,
    message_id: `m${uid}@example.com`,
    date: NOW - 1000 + uid,
    is_read: true,
    ...overrides,
  });
  mailboxes[folder]!.push(msg);
  return msg;
}

beforeAll(async () => {
  await runMigrations();
});

beforeEach(async () => {
  mailboxes = { INBOX: [], Sent: [], Trash: [] };
  uidvalidity = 1;
  nextUid = 1;
  unlisted = new Set();
  forgetMissingMessages();

  const db = await getDb();
  await db.execute("DELETE FROM accounts");
  await db.execute(
    "INSERT INTO accounts (id, email, provider) VALUES ($1, 'user@example.com', 'imap')",
    [ACCOUNT],
  );

  vi.mocked(getAccount).mockResolvedValue(createMockImapAccount({ id: ACCOUNT }));
  vi.mocked(imapListFolders).mockImplementation(async () => [
    createMockImapFolder({ path: "INBOX", exists: mailboxes.INBOX!.length }),
    createMockImapFolder({
      path: "Sent",
      name: "Sent",
      special_use: "\\Sent",
      exists: mailboxes.Sent!.length,
    }),
    createMockImapFolder({
      path: "Trash",
      name: "Trash",
      special_use: "\\Trash",
      exists: mailboxes.Trash!.length,
    }),
  ]);
  vi.mocked(imapSearchAllUids).mockImplementation(async (_config, folder) =>
    mailboxes[folder]!.map((m) => m.uid),
  );
  vi.mocked(imapSearchFolder).mockImplementation(async (_config, folder) => ({
    uids: mailboxes[folder]!.map((m) => m.uid),
    folder_status: createMockImapFolderStatus({ uidvalidity }),
  }));
  vi.mocked(imapFetchMessages).mockImplementation(async (_config, folder, uids) => ({
    messages: mailboxes[folder]!.filter((m) => uids.includes(m.uid)).map((m) => ({ ...m })),
    folder_status: createMockImapFolderStatus({ uidvalidity }),
  }));
  vi.mocked(imapDeltaCheck).mockImplementation(async (_config, requests: DeltaCheckRequest[]) =>
    requests.map((r) => ({
      folder: r.folder,
      uidvalidity,
      new_uids: mailboxes[r.folder]!.filter((m) => m.uid > r.last_uid).map((m) => m.uid),
      uidvalidity_changed: r.uidvalidity !== uidvalidity,
      all_uids:
        r.uidvalidity !== uidvalidity || unlisted.has(r.folder)
          ? null
          : mailboxes[r.folder]!.map((m) => m.uid),
    })),
  );
});

// ---------------------------------------------------------------------------
// Local database helpers
// ---------------------------------------------------------------------------

interface ThreadSnapshot {
  id: string;
  subject: string | null;
  message_count: number;
  is_read: number;
  is_starred: number;
  is_pinned: number;
  has_attachments: number;
  labels: string[];
  messageIds: string[];
}

async function threads(): Promise<ThreadSnapshot[]> {
  const db = await getDb();
  const rows = await db.select<Omit<ThreadSnapshot, "labels" | "messageIds">[]>(
    "SELECT * FROM threads WHERE account_id = $1 ORDER BY last_message_at, id",
    [ACCOUNT],
  );
  return Promise.all(
    rows.map(async (row) => {
      const labels = await db.select<{ label_id: string }[]>(
        "SELECT label_id FROM thread_labels WHERE account_id = $1 AND thread_id = $2",
        [ACCOUNT, row.id],
      );
      const messages = await db.select<{ id: string }[]>(
        "SELECT id FROM messages WHERE account_id = $1 AND thread_id = $2 ORDER BY date",
        [ACCOUNT, row.id],
      );
      return {
        ...row,
        labels: labels.map((l) => l.label_id).sort(),
        messageIds: messages.map((m) => m.id),
      };
    }),
  );
}

/** A two-message conversation: they wrote, you answered. */
async function syncConversation(subject = "Project plan") {
  const first = deliver("INBOX", { subject });
  const answer = deliver("Sent", {
    subject: `Re: ${subject}`,
    in_reply_to: first.message_id,
    references: first.message_id,
  });
  await imapInitialSync(ACCOUNT);
  return { first, answer };
}

function replyTo(parent: ImapMessage, references: string, overrides: Partial<ImapMessage> = {}) {
  return deliver("INBOX", {
    subject: `Re: ${parent.subject?.replace(/^Re: /, "")}`,
    in_reply_to: parent.message_id,
    references,
    is_read: false,
    ...overrides,
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("imapDeltaSync — new mail in an existing conversation", () => {
  it("adds a reply without losing the conversation's subject, count or labels", async () => {
    const { first, answer } = await syncConversation();
    replyTo(answer, `${first.message_id} ${answer.message_id}`);

    const result = await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      subject: "Project plan",
      message_count: 3,
      is_read: 0,
      labels: ["INBOX", "SENT", "UNREAD"],
    });
    expect(result.messages.map((m) => m.threadId)).toEqual([all[0]!.id]);
  });

  it("keeps a conversation in the inbox when your own reply shows up in Sent", async () => {
    const first = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    await imapDeltaSync(ACCOUNT);
    deliver("Sent", {
      subject: "Re: Test Subject",
      in_reply_to: first.message_id,
      references: first.message_id,
    });

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ message_count: 2, labels: ["INBOX", "SENT"] });
  });

  it("keeps local changes: read, starred, archived and pinned", async () => {
    const { first, answer } = await syncConversation();
    const db = await getDb();
    const [thread] = await threads();
    await db.execute("UPDATE threads SET is_starred = 1, is_pinned = 1 WHERE id = $1", [thread!.id]);
    await db.execute("DELETE FROM thread_labels WHERE thread_id = $1", [thread!.id]);
    await setThreadLabels(ACCOUNT, thread!.id, ["SENT", "STARRED", "my-label"]);
    deliver("Sent", {
      subject: "Re: Project plan",
      in_reply_to: answer.message_id,
      references: `${first.message_id} ${answer.message_id}`,
    });

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({
      is_read: 1,
      is_starred: 1,
      is_pinned: 1,
      labels: ["SENT", "STARRED", "my-label"],
    });
  });

  it("brings an archived conversation back to the inbox for a new unread reply", async () => {
    const { first, answer } = await syncConversation();
    const [thread] = await threads();
    await setThreadLabels(ACCOUNT, thread!.id, ["SENT"]);
    replyTo(answer, `${first.message_id} ${answer.message_id}`);

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({ is_read: 0, labels: ["INBOX", "SENT", "UNREAD"] });
  });

  it("does not split off a reply that only names its parent", async () => {
    const { answer } = await syncConversation();
    replyTo(answer, "", { references: null });

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]!.message_count).toBe(3);
  });

  it("does not split off a reply whose references lost the first message", async () => {
    const { answer } = await syncConversation();
    replyTo(answer, answer.message_id!);

    await imapDeltaSync(ACCOUNT);

    expect(await threads()).toHaveLength(1);
  });

  it("keeps a reply to a brand-new reply in the same conversation", async () => {
    const { answer } = await syncConversation();
    const third = replyTo(answer, answer.message_id!);
    replyTo(third, third.message_id!);

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]!.message_count).toBe(4);
  });

  it("does not mix up two conversations that share a subject", async () => {
    const one = deliver("INBOX", { subject: "Invoice" });
    await imapInitialSync(ACCOUNT);
    // A second, unrelated "Invoice" arrives on its own in a later sync.
    const two = deliver("INBOX", { subject: "Invoice" });
    await imapDeltaSync(ACCOUNT);
    const replyOne = replyTo(one, one.message_id!);
    const replyTwo = replyTo(two, two.message_id!);

    await imapDeltaSync(ACCOUNT);

    const grouped = (await threads()).map((t) => t.messageIds.sort()).sort();
    expect(grouped).toEqual(
      [
        [`imap-${ACCOUNT}-INBOX-${one.uid}`, `imap-${ACCOUNT}-INBOX-${replyOne.uid}`],
        [`imap-${ACCOUNT}-INBOX-${two.uid}`, `imap-${ACCOUNT}-INBOX-${replyTwo.uid}`],
      ].sort(),
    );
  });

  it("joins an earlier message that arrives after the reply to it", async () => {
    deliver("INBOX", { subject: "Unrelated" });
    await imapInitialSync(ACCOUNT);
    deliver("INBOX", {
      subject: "Re: Late",
      in_reply_to: "late-parent@example.com",
      references: "late-parent@example.com",
      is_read: false,
    });
    await imapDeltaSync(ACCOUNT);
    deliver("INBOX", { subject: "Late", message_id: "late-parent@example.com", date: NOW - 5000 });

    await imapDeltaSync(ACCOUNT);

    const late = (await threads()).find((t) => t.subject === "Late");
    expect(late).toMatchObject({ message_count: 2, is_read: 0 });
  });

  it("stores a reply while a change to the conversation is still waiting to be sent", async () => {
    const { answer } = await syncConversation();
    const [thread] = await threads();
    const db = await getDb();
    await db.execute(
      "INSERT INTO pending_operations (id, account_id, operation_type, resource_id, params) VALUES ('op-1', $1, 'star', $2, '{}')",
      [ACCOUNT, thread!.id],
    );
    await db.execute("UPDATE threads SET is_starred = 1 WHERE id = $1", [thread!.id]);
    replyTo(answer, answer.message_id!);

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({ message_count: 3, is_starred: 1 });
  });

  it("starts a new conversation for unrelated mail", async () => {
    await syncConversation();
    deliver("INBOX", { subject: "Lunch?", is_read: false });

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all.map((t) => [t.subject, t.message_count])).toEqual([
      ["Project plan", 2],
      ["Lunch?", 1],
    ]);
  });

  it("does not duplicate anything when the server renumbers a folder", async () => {
    await syncConversation();
    uidvalidity = 2;

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ message_count: 2, labels: ["INBOX", "SENT"] });
  });
});

describe("imapDeltaSync — copies and moves", () => {
  it("follows a message that another mail app moved to Trash", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    const moved = moveOnServer(only, "Trash");

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      message_count: 1,
      labels: ["TRASH"],
      messageIds: [`imap-${ACCOUNT}-Trash-${moved.uid}`],
    });
  });

  it("keeps the inbox label while another message of the conversation is still there", async () => {
    const { first, answer } = await syncConversation();
    const reply = replyTo(answer, `${first.message_id} ${answer.message_id}`);
    await imapDeltaSync(ACCOUNT);
    moveOnServer(reply, "Trash");

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ message_count: 3, labels: ["INBOX", "SENT", "TRASH", "UNREAD"] });
  });

  it("keeps both copies of mail you sent to yourself", async () => {
    const sent = deliver("Sent", { subject: "Note to self" });
    await imapInitialSync(ACCOUNT);
    deliver("INBOX", { subject: "Note to self", message_id: sent.message_id });

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ message_count: 2, labels: ["INBOX", "SENT"] });
  });

  it("keeps the old copy if its folder cannot be checked", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    moveOnServer(only, "Trash");
    vi.mocked(imapSearchAllUids).mockRejectedValue(new Error("connection lost"));

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({ message_count: 2, labels: ["INBOX", "TRASH"] });
  });

  it("replaces the old rows when the server assigns new message numbers", async () => {
    const { first, answer } = await syncConversation();
    uidvalidity = 2;
    first.uid = 101;
    answer.uid = 102;

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      message_count: 2,
      labels: ["INBOX", "SENT"],
      messageIds: [`imap-${ACCOUNT}-INBOX-101`, `imap-${ACCOUNT}-Sent-102`],
    });
  });
});

describe("imapDeltaSync — mail sent from RieMail", () => {
  /** What ImapSmtpProvider saves right after sending, before the server copy is synced. */
  async function saveLocalSentCopy(threadId: string, messageId: string, isNewThread: boolean) {
    const localId = "imap-sent-1-abc";
    if (isNewThread) {
      await upsertThread({
        id: localId,
        accountId: ACCOUNT,
        subject: "Hello",
        snippet: "Hello",
        lastMessageAt: Date.now(),
        messageCount: 1,
        isRead: true,
        isStarred: false,
        isImportant: false,
        hasAttachments: false,
      });
      await setThreadLabels(ACCOUNT, localId, ["SENT"]);
    }
    await upsertMessage({
      id: localId,
      accountId: ACCOUNT,
      threadId: isNewThread ? localId : threadId,
      fromAddress: "user@example.com",
      fromName: null,
      toAddresses: "them@example.com",
      ccAddresses: null,
      bccAddresses: null,
      replyTo: null,
      subject: "Hello",
      snippet: "Hello",
      date: Date.now(),
      isRead: true,
      isStarred: false,
      bodyHtml: null,
      bodyText: "Hello",
      rawSize: 10,
      internalDate: Date.now(),
      messageIdHeader: `<${messageId}>`, // saved from the raw header, brackets included
    });
    return localId;
  }

  it("keeps the local copy while the server copy has not arrived", async () => {
    deliver("INBOX", { subject: "Unrelated" });
    await imapInitialSync(ACCOUNT);
    const localId = await saveLocalSentCopy("", "sent-0@example.com", true);

    await imapDeltaSync(ACCOUNT);
    await imapDeltaSync(ACCOUNT);

    expect((await threads()).map((t) => t.id)).toContain(localId);
  });

  it("replaces the local copy with the server copy of a new message", async () => {
    deliver("INBOX", { subject: "Unrelated" });
    await imapInitialSync(ACCOUNT);
    const localId = await saveLocalSentCopy("", "sent-1@example.com", true);
    const serverCopy = deliver("Sent", { subject: "Hello", message_id: "sent-1@example.com" });

    await imapDeltaSync(ACCOUNT);

    const sent = (await threads()).filter((t) => t.subject === "Hello");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      id: localId,
      message_count: 1,
      messageIds: [`imap-${ACCOUNT}-Sent-${serverCopy.uid}`],
    });
  });

  it("replaces the local copy of a reply and keeps the conversation in the inbox", async () => {
    await syncConversation();
    const [thread] = await threads();
    await saveLocalSentCopy(thread!.id, "sent-2@example.com", false);
    // RieMail currently puts its own message key in In-Reply-To.
    deliver("Sent", {
      subject: "Re: Project plan",
      message_id: "sent-2@example.com",
      in_reply_to: "imap-acc-imap-INBOX-1",
    });

    await imapDeltaSync(ACCOUNT);

    const all = await threads();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ message_count: 3, labels: ["INBOX", "SENT"] });
    expect(all[0]!.messageIds).not.toContain("imap-sent-1-abc");
  });

  it("files their answer to your new message in the same conversation", async () => {
    deliver("INBOX", { subject: "Unrelated" });
    await imapInitialSync(ACCOUNT);
    const localId = await saveLocalSentCopy("", "sent-3@example.com", true);
    deliver("INBOX", {
      subject: "Re: Hello",
      in_reply_to: "sent-3@example.com",
      references: "sent-3@example.com",
      is_read: false,
    });

    await imapDeltaSync(ACCOUNT);

    const conversation = (await threads()).find((t) => t.id === localId);
    expect(conversation).toMatchObject({
      message_count: 2,
      is_read: 0,
      labels: ["INBOX", "SENT", "UNREAD"],
    });
  });
});

describe("imapDeltaSync — mail deleted on the server", () => {
  /** A message is removed once a second sync still cannot find it. */
  async function syncTwice() {
    await imapDeltaSync(ACCOUNT);
    await imapDeltaSync(ACCOUNT);
  }

  const ATTACHMENT = {
    part_id: "2",
    filename: "plan.pdf",
    mime_type: "application/pdf",
    size: 10,
    content_id: null,
    is_inline: false,
  };

  async function threeMessages(overrides: Partial<ImapMessage>) {
    const { first, answer } = await syncConversation();
    const reply = replyTo(answer, `${first.message_id} ${answer.message_id}`, overrides);
    await imapDeltaSync(ACCOUNT);
    return { first, answer, reply };
  }

  it("removes a conversation whose only message is gone", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    deleteOnServer(only);

    await syncTwice();

    expect(await threads()).toEqual([]);
  });

  it("waits for a second sync before removing anything", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    deleteOnServer(only);

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({ message_count: 1 });
  });

  it("starts over when a message turns up again", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    deleteOnServer(only);
    await imapDeltaSync(ACCOUNT);
    mailboxes.INBOX!.push(only);
    await imapDeltaSync(ACCOUNT);
    deleteOnServer(only);

    await imapDeltaSync(ACCOUNT);

    expect((await threads())[0]).toMatchObject({ message_count: 1 });
  });

  it("updates the summary when a conversation loses its newest message", async () => {
    const { reply } = await threeMessages({
      snippet: "Newest",
      is_starred: true,
      attachments: [ATTACHMENT],
    });
    expect((await threads())[0]).toMatchObject({
      is_read: 0,
      is_starred: 1,
      has_attachments: 1,
      labels: ["INBOX", "SENT", "STARRED", "UNREAD"],
    });
    deleteOnServer(reply);

    await syncTwice();

    const [thread] = await threads();
    expect(thread).toMatchObject({
      subject: "Project plan",
      message_count: 2,
      is_read: 1,
      is_starred: 0,
      has_attachments: 0,
      labels: ["INBOX", "SENT"],
    });
    expect(thread).not.toMatchObject({ snippet: "Newest" });
  });

  it("keeps unread, starred and attachments that other messages still carry", async () => {
    const { first, answer, reply } = await threeMessages({
      is_starred: true,
      attachments: [ATTACHMENT],
    });
    replyTo(reply, `${first.message_id} ${answer.message_id}`, {
      is_starred: true,
      attachments: [ATTACHMENT],
    });
    await imapDeltaSync(ACCOUNT);
    deleteOnServer(reply);

    await syncTwice();

    expect((await threads())[0]).toMatchObject({
      message_count: 3,
      is_read: 0,
      is_starred: 1,
      has_attachments: 1,
      labels: ["INBOX", "SENT", "STARRED", "UNREAD"],
    });
  });

  it("drops a folder's label with the last message in that folder", async () => {
    const { first } = await syncConversation();
    deleteOnServer(first);

    await syncTwice();

    expect((await threads())[0]).toMatchObject({
      subject: "Re: Project plan",
      message_count: 1,
      labels: ["SENT"],
    });
  });

  it("keeps everything in a folder that cannot be listed", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    deleteOnServer(only);
    unlisted.add("INBOX");

    await syncTwice();

    expect((await threads())[0]).toMatchObject({ message_count: 1 });
  });

  it("removes nothing while new mail cannot be fetched", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    moveOnServer(only, "Trash");
    vi.mocked(imapFetchMessages).mockRejectedValue(new Error("connection lost"));

    await expect(imapDeltaSync(ACCOUNT)).rejects.toThrow("connection lost");
    await expect(imapDeltaSync(ACCOUNT)).rejects.toThrow("connection lost");

    expect((await threads())[0]).toMatchObject({ message_count: 1, labels: ["INBOX"] });
  });

  describe("when the folder it moved to was not checked properly", () => {
    /** The message is moved to Trash, which already held mail and so has saved state. */
    async function moveToTrash() {
      deliver("Trash", { subject: "Already there" });
      const only = deliver("INBOX", { subject: "Moving" });
      await imapInitialSync(ACCOUNT);
      const moved = moveOnServer(only, "Trash");
      return { moved, normalCheck: vi.mocked(imapDeltaCheck).getMockImplementation()! };
    }

    async function movingThread() {
      return (await threads()).find((t) => t.subject === "Moving");
    }

    it("keeps the message while that folder cannot be opened", async () => {
      const { normalCheck } = await moveToTrash();
      vi.mocked(imapDeltaCheck).mockImplementation(async (config, requests) =>
        (await normalCheck(config, requests)).filter((r) => r.folder !== "Trash"),
      );

      await syncTwice();
      expect(await movingThread()).toMatchObject({ message_count: 1, labels: ["INBOX"] });

      // Once the folder works again, the message is found there
      vi.mocked(imapDeltaCheck).mockImplementation(normalCheck);
      await imapDeltaSync(ACCOUNT);
      expect(await movingThread()).toMatchObject({ message_count: 1, labels: ["TRASH"] });
    });

    it("keeps the message while that folder does not report its new mail", async () => {
      const { normalCheck } = await moveToTrash();
      vi.mocked(imapDeltaCheck).mockImplementation(async (config, requests) =>
        (await normalCheck(config, requests)).map((r) =>
          r.folder === "Trash" ? { ...r, new_uids: [] } : r,
        ),
      );

      await syncTwice();
      expect(await movingThread()).toMatchObject({ message_count: 1, labels: ["INBOX"] });

      vi.mocked(imapDeltaCheck).mockImplementation(normalCheck);
      await imapDeltaSync(ACCOUNT);
      expect(await movingThread()).toMatchObject({ message_count: 1, labels: ["TRASH"] });
    });

    it("keeps the message while fewer messages come back than were asked for", async () => {
      const { moved } = await moveToTrash();
      const normalFetch = vi.mocked(imapFetchMessages).getMockImplementation()!;
      vi.mocked(imapFetchMessages).mockImplementation(async (config, folder, uids) => {
        const result = await normalFetch(config, folder, uids);
        return { ...result, messages: result.messages.filter((m) => m.uid !== moved.uid) };
      });

      await syncTwice();
      expect(await movingThread()).toMatchObject({ message_count: 1, labels: ["INBOX"] });
    });
  });

  it("is not held up by a folder that holds no mail and cannot be opened", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    deleteOnServer(only);
    const folders = await imapListFolders({} as never);
    vi.mocked(imapListFolders).mockResolvedValue([
      ...folders,
      createMockImapFolder({ path: "Parent", name: "Parent", exists: 0 }),
    ]);
    vi.mocked(imapSearchFolder).mockRejectedValue(new Error("not selectable"));

    await expect(imapDeltaSync(ACCOUNT)).rejects.toThrow("not selectable");
    await expect(imapDeltaSync(ACCOUNT)).rejects.toThrow("not selectable");

    expect(await threads()).toEqual([]);
  });

  it("leaves a conversation alone while a change to it is waiting to be sent", async () => {
    const only = deliver("INBOX", {});
    await imapInitialSync(ACCOUNT);
    const [thread] = await threads();
    const db = await getDb();
    await db.execute(
      "INSERT INTO pending_operations (id, account_id, operation_type, resource_id, params) VALUES ('op-1', $1, 'star', $2, '{}')",
      [ACCOUNT, thread!.id],
    );
    deleteOnServer(only);

    await syncTwice();
    expect(await threads()).toHaveLength(1);

    await db.execute("DELETE FROM pending_operations");
    await imapDeltaSync(ACCOUNT);
    expect(await threads()).toEqual([]);
  });

  it("keeps older mail that a renumbered folder's resync leaves out", async () => {
    const old = deliver("INBOX", { subject: "Old" });
    const recent = deliver("INBOX", { subject: "Recent" });
    await imapInitialSync(ACCOUNT);
    uidvalidity = 2;
    old.uid = 101;
    recent.uid = 102;
    nextUid = 103;
    vi.mocked(imapSearchFolder).mockResolvedValue({
      uids: [recent.uid],
      folder_status: createMockImapFolderStatus({ uidvalidity }),
    });

    await imapDeltaSync(ACCOUNT);
    // The new numbering is saved now, so this is an ordinary sync
    vi.mocked(imapDeltaCheck).mockImplementation(async (_config, requests: DeltaCheckRequest[]) =>
      requests.map((r) => ({
        folder: r.folder,
        uidvalidity,
        new_uids: [],
        uidvalidity_changed: false,
        all_uids: mailboxes[r.folder]!.map((m) => m.uid),
      })),
    );
    await syncTwice();

    expect((await threads()).map((t) => [t.subject, t.message_count])).toEqual([
      ["Old", 1],
      ["Recent", 1],
    ]);
  });
});
