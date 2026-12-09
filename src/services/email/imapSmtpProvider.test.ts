// Modified for RieMail by Rie Sources. See NOTICE.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ImapSmtpProvider, currentDraftId } from "./imapSmtpProvider";
import { buildRawEmail } from "@/utils/emailBuilder";
import { headerValue } from "@/test/fakeMessageDb";

// Mock all external dependencies
vi.mock("../db/accounts", () => ({
  getAccount: vi.fn(),
}));

vi.mock("../imap/imapConfigBuilder", () => ({
  buildImapConfig: vi.fn(),
  buildSmtpConfig: vi.fn(),
}));

vi.mock("../imap/imapSync", () => ({
  imapInitialSync: vi.fn(),
  imapDeltaSync: vi.fn(),
  imapMessageToParsedMessage: vi.fn(),
}));

vi.mock("../imap/folderMapper", () => ({
  mapFolderToLabel: vi.fn(),
  getSyncableFolders: vi.fn(),
}));

vi.mock("../imap/tauriCommands", () => ({
  imapListFolders: vi.fn(),
  imapSetFlags: vi.fn(),
  imapMoveMessages: vi.fn(),
  imapDeleteMessages: vi.fn(),
  imapFetchMessageBody: vi.fn(),
  imapFetchAttachment: vi.fn(),
  imapFetchRawMessage: vi.fn(),
  imapTestConnection: vi.fn(),
  imapAppendMessage: vi.fn(),
  imapDeleteByMessageId: vi.fn(),
  imapFindByMessageId: vi.fn(),
  smtpSendEmail: vi.fn(),
  smtpTestConnection: vi.fn(),
}));

vi.mock("../imap/messageHelper", () => ({
  findSpecialFolder: vi.fn(),
}));

vi.mock("../db/messages", () => ({
  upsertMessage: vi.fn(),
}));

vi.mock("../db/threads", () => ({
  upsertThread: vi.fn(),
  setThreadLabels: vi.fn(),
  getThreadLabelIds: vi.fn().mockResolvedValue([]),
}));

import { getAccount } from "../db/accounts";
import { buildImapConfig, buildSmtpConfig } from "../imap/imapConfigBuilder";
import { mapFolderToLabel, getSyncableFolders } from "../imap/folderMapper";
import {
  imapListFolders,
  imapSetFlags,
  imapMoveMessages,
  imapDeleteMessages,
  imapTestConnection,
  imapAppendMessage,
  imapDeleteByMessageId,
  imapFindByMessageId,
  smtpSendEmail,
  smtpTestConnection,
} from "../imap/tauriCommands";
import { findSpecialFolder } from "../imap/messageHelper";
import { upsertMessage } from "../db/messages";
import { upsertThread, setThreadLabels, getThreadLabelIds } from "../db/threads";

const mockImapConfig = {
  host: "imap.example.com",
  port: 993,
  security: "tls" as const,
  username: "user@example.com",
  password: "secret",
  auth_method: "password" as const,
};

const mockSmtpConfig = {
  host: "smtp.example.com",
  port: 587,
  security: "starttls" as const,
  username: "user@example.com",
  password: "secret",
  auth_method: "password" as const,
};

const mockAccount = {
  id: "acc-1",
  email: "user@example.com",
  display_name: "Test User",
  imap_host: "imap.example.com",
  imap_port: 993,
  imap_security: "ssl",
  smtp_host: "smtp.example.com",
  smtp_port: 587,
  smtp_security: "starttls",
  auth_method: "password",
  imap_password: "secret",
  oauth_provider: null,
  oauth_client_id: null,
  oauth_client_secret: null,
};

describe("ImapSmtpProvider", () => {
  let provider: ImapSmtpProvider;

  beforeEach(() => {
    vi.clearAllMocks();
    provider = new ImapSmtpProvider("acc-1");

    vi.mocked(getAccount).mockResolvedValue(mockAccount as never);
    vi.mocked(buildImapConfig).mockReturnValue(mockImapConfig);
    vi.mocked(buildSmtpConfig).mockReturnValue(mockSmtpConfig);
  });

  it("has correct accountId and type", () => {
    expect(provider.accountId).toBe("acc-1");
    expect(provider.type).toBe("imap");
  });

  // ---------- Folder operations ----------

  describe("listFolders", () => {
    it("calls imapListFolders and maps results", async () => {
      const rawFolders = [
        {
          path: "INBOX",
          name: "INBOX",
          delimiter: "/",
          special_use: "\\Inbox",
          exists: 42,
          unseen: 5,
        },
        {
          path: "Sent",
          name: "Sent",
          delimiter: "/",
          special_use: "\\Sent",
          exists: 100,
          unseen: 0,
        },
      ];

      vi.mocked(imapListFolders).mockResolvedValue(rawFolders);
      vi.mocked(getSyncableFolders).mockReturnValue(rawFolders);
      vi.mocked(mapFolderToLabel).mockImplementation((f) => ({
        labelId: f.path,
        labelName: f.name,
        type: f.special_use ? "system" : "user",
      }));

      const folders = await provider.listFolders();

      expect(imapListFolders).toHaveBeenCalledWith(mockImapConfig);
      expect(folders).toHaveLength(2);
      expect(folders[0]).toEqual({
        id: "INBOX",
        name: "INBOX",
        path: "INBOX",
        type: "system",
        specialUse: "\\Inbox",
        delimiter: "/",
        messageCount: 42,
        unreadCount: 5,
      });
    });
  });

  describe("createFolder", () => {
    it("throws an informative error", async () => {
      await expect(provider.createFolder("test")).rejects.toThrow(
        "not supported",
      );
    });
  });

  describe("deleteFolder", () => {
    it("throws an informative error", async () => {
      await expect(provider.deleteFolder("test")).rejects.toThrow(
        "not supported",
      );
    });
  });

  describe("renameFolder", () => {
    it("throws an informative error", async () => {
      await expect(provider.renameFolder("old", "new")).rejects.toThrow(
        "not supported",
      );
    });
  });

  // ---------- Raw message ----------

  describe("fetchRawMessage", () => {
    it("parses IMAP message ID and calls imapFetchRawMessage", async () => {
      const { imapFetchRawMessage } = await import("../imap/tauriCommands");
      vi.mocked(imapFetchRawMessage).mockResolvedValue("From: test@example.com\r\nSubject: Hello\r\n\r\nBody");

      const result = await provider.fetchRawMessage("imap-acc-1-INBOX-42");

      expect(imapFetchRawMessage).toHaveBeenCalledWith(mockImapConfig, "INBOX", 42);
      expect(result).toBe("From: test@example.com\r\nSubject: Hello\r\n\r\nBody");
    });

    it("throws for invalid message ID format", async () => {
      await expect(provider.fetchRawMessage("invalid-id")).rejects.toThrow(
        "Invalid IMAP message ID format",
      );
    });
  });

  // ---------- Actions ----------

  describe("archive", () => {
    it("moves messages to Archive folder", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue("Archive");
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.archive("thread-1", [
        "imap-acc-1-INBOX-100",
        "imap-acc-1-INBOX-200",
      ]);

      expect(findSpecialFolder).toHaveBeenCalledWith("acc-1", "\\Archive");
      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100, 200],
        "Archive",
      );
    });

    it("skips messages already in Archive", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue("Archive");
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.archive("thread-1", ["imap-acc-1-Archive-100"]);

      expect(imapMoveMessages).not.toHaveBeenCalled();
    });

    it("falls back to 'Archive' when special folder not found", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue(null);
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.archive("thread-1", ["imap-acc-1-INBOX-100"]);

      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        "Archive",
      );
    });
  });

  describe("trash", () => {
    it("moves messages to Trash folder", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue("Deleted Items");
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.trash("thread-1", ["imap-acc-1-INBOX-100"]);

      expect(findSpecialFolder).toHaveBeenCalledWith("acc-1", "\\Trash");
      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        "Deleted Items",
      );
    });
  });

  describe("permanentDelete", () => {
    it("calls imapDeleteMessages for each folder group", async () => {
      vi.mocked(imapDeleteMessages).mockResolvedValue(undefined);

      await provider.permanentDelete("thread-1", [
        "imap-acc-1-INBOX-100",
        "imap-acc-1-Sent-200",
      ]);

      expect(imapDeleteMessages).toHaveBeenCalledTimes(2);
      expect(imapDeleteMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
      );
      expect(imapDeleteMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "Sent",
        [200],
      );
    });
  });

  describe("markRead", () => {
    it("sets Seen flag when read=true", async () => {
      vi.mocked(imapSetFlags).mockResolvedValue(undefined);

      await provider.markRead("thread-1", ["imap-acc-1-INBOX-100"], true);

      expect(imapSetFlags).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        ["Seen"],
        true,
      );
    });

    it("removes Seen flag when read=false", async () => {
      vi.mocked(imapSetFlags).mockResolvedValue(undefined);

      await provider.markRead("thread-1", ["imap-acc-1-INBOX-100"], false);

      expect(imapSetFlags).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        ["Seen"],
        false,
      );
    });
  });

  describe("star", () => {
    it("sets Flagged flag when starred=true", async () => {
      vi.mocked(imapSetFlags).mockResolvedValue(undefined);

      await provider.star("thread-1", ["imap-acc-1-INBOX-100"], true);

      expect(imapSetFlags).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        ["Flagged"],
        true,
      );
    });
  });

  describe("spam", () => {
    it("moves to Junk when isSpam=true", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue("Junk E-Mail");
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.spam("thread-1", ["imap-acc-1-INBOX-100"], true);

      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        "Junk E-Mail",
      );
    });

    it("moves to INBOX when isSpam=false", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue("Junk");
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.spam("thread-1", ["imap-acc-1-Junk-100"], false);

      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "Junk",
        [100],
        "INBOX",
      );
    });
  });

  describe("moveToFolder", () => {
    it("moves messages to specified folder", async () => {
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.moveToFolder("thread-1", ["imap-acc-1-INBOX-100"], "Work");

      expect(imapMoveMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100],
        "Work",
      );
    });

    it("skips messages already in target folder", async () => {
      vi.mocked(imapMoveMessages).mockResolvedValue(undefined);

      await provider.moveToFolder(
        "thread-1",
        ["imap-acc-1-Work-100"],
        "Work",
      );

      expect(imapMoveMessages).not.toHaveBeenCalled();
    });
  });

  describe("addLabel / removeLabel", () => {
    it("addLabel does not throw (warns instead)", async () => {
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await provider.addLabel("thread-1", "Label_1");
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });

    it("removeLabel does not throw (warns instead)", async () => {
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
      await provider.removeLabel("thread-1", "Label_1");
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  // ---------- Send / Draft operations ----------

  describe("sendMessage", () => {
    // A valid base64url-encoded RFC 2822 email for testing
    const rawEmail = "From: user@example.com\r\nTo: bob@example.com\r\nSubject: Test\r\nDate: Thu, 20 Feb 2025 12:00:00 GMT\r\nMessage-ID: <test123@example.com>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nHello World";
    const rawBase64Url = btoa(rawEmail).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    it("sends via SMTP, saves locally, and copies to Sent folder", async () => {
      vi.mocked(smtpSendEmail).mockResolvedValue({
        success: true,
        message: "OK",
      });
      vi.mocked(findSpecialFolder).mockResolvedValue("Sent Items");
      vi.mocked(imapAppendMessage).mockResolvedValue(undefined);

      const result = await provider.sendMessage(rawBase64Url);

      expect(smtpSendEmail).toHaveBeenCalledWith(mockSmtpConfig, rawBase64Url);
      // Should save message to local DB
      expect(upsertThread).toHaveBeenCalled();
      expect(setThreadLabels).toHaveBeenCalledWith(
        "acc-1",
        expect.stringMatching(/^imap-sent-/),
        ["SENT"],
      );
      expect(upsertMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          accountId: "acc-1",
          fromAddress: "user@example.com",
          toAddresses: "bob@example.com",
          subject: "Test",
          isRead: true,
        }),
      );
      // Should copy to server Sent folder
      expect(imapAppendMessage).toHaveBeenCalledWith(
        mockImapConfig,
        "Sent Items",
        rawBase64Url,
        "(\\Seen)",
      );
      expect(result.id).toMatch(/^imap-sent-/);
    });

    it("adds SENT label to existing thread when replying", async () => {
      vi.mocked(smtpSendEmail).mockResolvedValue({
        success: true,
        message: "OK",
      });
      vi.mocked(findSpecialFolder).mockResolvedValue("Sent");
      vi.mocked(imapAppendMessage).mockResolvedValue(undefined);
      vi.mocked(getThreadLabelIds).mockResolvedValue(["INBOX"]);

      const result = await provider.sendMessage(rawBase64Url, "existing-thread-1");

      // Should add SENT to existing labels
      expect(setThreadLabels).toHaveBeenCalledWith(
        "acc-1",
        "existing-thread-1",
        ["INBOX", "SENT"],
      );
      // Should NOT create a new thread (reply uses existing thread)
      expect(upsertThread).not.toHaveBeenCalled();
      // Should save message with existing thread ID
      expect(upsertMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          threadId: "existing-thread-1",
        }),
      );
      expect(result.id).toMatch(/^imap-sent-/);
    });

    it("throws if SMTP send fails", async () => {
      vi.mocked(smtpSendEmail).mockResolvedValue({
        success: false,
        message: "Authentication failed",
      });

      await expect(provider.sendMessage(rawBase64Url)).rejects.toThrow(
        "SMTP send failed: Authentication failed",
      );
    });

    it("succeeds even if Sent folder copy fails", async () => {
      vi.mocked(smtpSendEmail).mockResolvedValue({
        success: true,
        message: "OK",
      });
      vi.mocked(findSpecialFolder).mockResolvedValue("Sent");
      vi.mocked(imapAppendMessage).mockRejectedValue(
        new Error("APPEND failed"),
      );

      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const result = await provider.sendMessage(rawBase64Url);
      expect(result.id).toMatch(/^imap-sent-/);
      // Should still have saved locally
      expect(upsertMessage).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  describe("drafts", () => {
    const buildDraft = (body: string) =>
      buildRawEmail({
        from: "user@example.com",
        to: ["you@example.com"],
        subject: "Draft",
        htmlBody: `<p>${body}</p>`,
      });

    /** The messages held by a stand-in for the server's Drafts folder. */
    let server: { uid: number; messageId: string; raw: string }[];

    beforeEach(() => {
      server = [];
      let nextUid = 1;
      vi.mocked(findSpecialFolder).mockResolvedValue("INBOX.Drafts");
      vi.mocked(imapAppendMessage).mockImplementation(async (_config, _folder, raw) => {
        server.push({ uid: nextUid++, messageId: headerValue(raw, "Message-ID")!, raw });
      });
      vi.mocked(imapDeleteMessages).mockImplementation(async (_config, _folder, uids) => {
        server = server.filter((m) => !uids.includes(m.uid));
      });
      vi.mocked(imapDeleteByMessageId).mockImplementation(
        async (_config, _folder, messageId, keepNewest) => {
          const uids = server.filter((m) => m.messageId === messageId).map((m) => m.uid);
          if (keepNewest) uids.pop();
          server = server.filter((m) => !uids.includes(m.uid));
          return uids;
        },
      );
    });

    const bodies = () => server.map((m) => atob(m.raw.replace(/-/g, "+").replace(/_/g, "/")));

    it("appends to the Drafts folder with the Draft flag", async () => {
      await provider.createDraft(buildDraft("One"));

      expect(imapAppendMessage).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX.Drafts",
        expect.any(String),
        "(\\Draft)",
      );
      expect(bodies()[0]).toContain("<p>One</p>");
    });

    it("falls back to 'Drafts' when special folder not found", async () => {
      vi.mocked(findSpecialFolder).mockResolvedValue(null);

      await provider.createDraft(buildDraft("One"));

      expect(vi.mocked(imapAppendMessage).mock.calls[0]![1]).toBe("Drafts");
    });

    it("keeps one copy on the server however often a draft is saved", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));
      const second = await provider.updateDraft(draftId, buildDraft("Two"));
      const third = await provider.updateDraft(second.draftId, buildDraft("Three"));

      expect(server).toHaveLength(1);
      expect(bodies()[0]).toContain("<p>Three</p>");
      // The ID stays valid, so an update queued while offline still finds the draft
      expect(third.draftId).toBe(draftId);
    });

    it("deletes a saved draft from the server and leaves other drafts", async () => {
      const first = await provider.createDraft(buildDraft("One"));
      await provider.createDraft(buildDraft("Other"));

      await provider.deleteDraft(first.draftId);

      expect(server).toHaveLength(1);
      expect(bodies()[0]).toContain("<p>Other</p>");
    });

    it("finds the draft again after a restart", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));

      await new ImapSmtpProvider("acc-1").deleteDraft(draftId);

      expect(server).toHaveLength(0);
    });

    it("keeps the old copy if the new one cannot be saved", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));
      vi.mocked(imapAppendMessage).mockRejectedValueOnce(new Error("APPEND failed"));

      await expect(provider.updateDraft(draftId, buildDraft("Two"))).rejects.toThrow("APPEND failed");

      expect(bodies()[0]).toContain("<p>One</p>");
    });

    it("removes copies left behind by a failed cleanup on the next save", async () => {
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const { draftId } = await provider.createDraft(buildDraft("One"));
      vi.mocked(imapDeleteByMessageId).mockRejectedValueOnce(new Error("connection lost"));

      // The new copy is saved, so the save has not failed
      await provider.updateDraft(draftId, buildDraft("Two"));
      expect(server).toHaveLength(2);

      await provider.updateDraft(draftId, buildDraft("Three"));
      expect(server).toHaveLength(1);
      spy.mockRestore();
    });

    it("does not leave a draft behind when deleted during a save", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));
      const append = vi.mocked(imapAppendMessage).getMockImplementation()!;
      let release: () => void = () => {};
      vi.mocked(imapAppendMessage).mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => { release = resolve; });
        await append(...args);
      });

      const saving = provider.updateDraft(draftId, buildDraft("Two"));
      const deleting = provider.deleteDraft(draftId);
      await new Promise((resolve) => setTimeout(resolve, 0));
      release();
      await Promise.all([saving, deleting]);

      expect(server).toHaveLength(0);
    });

    it("replaces a draft known by folder and UID", async () => {
      server.push({ uid: 500, messageId: "<other-app@example.com>", raw: buildDraft("Synced") });

      const { draftId } = await provider.updateDraft("imap-acc-1-Drafts-500", buildDraft("Edited"));
      await provider.updateDraft(draftId, buildDraft("Edited again"));

      expect(imapDeleteMessages).toHaveBeenCalledWith(mockImapConfig, "Drafts", [500]);
      expect(server).toHaveLength(1);
      expect(bodies()[0]).toContain("<p>Edited again</p>");
    });

    it("remembers what replaced a draft known by folder and UID", async () => {
      const { draftId } = await provider.updateDraft("imap-acc-1-Drafts-501", buildDraft("Edited"));

      // Until sync, the Drafts view still shows the draft that was replaced
      expect(currentDraftId("imap-acc-1-Drafts-501")).toBe(draftId);
      expect(currentDraftId("imap-acc-1-Drafts-999")).toBe("imap-acc-1-Drafts-999");
    });

    it("finds the newest copy of a draft on the server", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));
      const messageId = server[0]!.messageId;
      vi.mocked(imapFindByMessageId).mockResolvedValue([3, 9]);

      expect(await provider.findDraftCopy(draftId)).toBe("imap-acc-1-INBOX.Drafts-9");
      expect(imapFindByMessageId).toHaveBeenCalledWith(mockImapConfig, "INBOX.Drafts", messageId);
    });

    it("finds nothing for a draft the server no longer has", async () => {
      vi.mocked(imapFindByMessageId).mockResolvedValue([]);

      expect(await provider.findDraftCopy("imap-draft:gone")).toBeNull();
    });

    it("waits for a save under way before looking for the newest copy", async () => {
      const { draftId } = await provider.createDraft(buildDraft("One"));
      const append = vi.mocked(imapAppendMessage).getMockImplementation()!;
      let release: () => void = () => {};
      vi.mocked(imapAppendMessage).mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve) => { release = resolve; });
        await append(...args);
      });
      vi.mocked(imapFindByMessageId).mockImplementation(async () => server.map((m) => m.uid));

      const saving = provider.updateDraft(draftId, buildDraft("Two"));
      const finding = provider.findDraftCopy(draftId);
      await new Promise((resolve) => setTimeout(resolve, 0));
      release();
      await saving;

      expect(await finding).toBe(`imap-acc-1-INBOX.Drafts-${server[0]!.uid}`);
      expect(bodies()[0]).toContain("<p>Two</p>");
    });

    it("deletes a draft by parsed message ID", async () => {
      await provider.deleteDraft("imap-acc-1-Drafts-500");

      expect(imapDeleteMessages).toHaveBeenCalledWith(mockImapConfig, "Drafts", [500]);
    });

    it("warns for an ID that names no draft", async () => {
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await provider.deleteDraft("imap-draft-1234567890-abc");

      expect(imapDeleteMessages).not.toHaveBeenCalled();
      expect(imapDeleteByMessageId).not.toHaveBeenCalled();
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    });
  });

  // ---------- Connection / Profile ----------

  describe("testConnection", () => {
    it("tests both IMAP and SMTP", async () => {
      vi.mocked(imapTestConnection).mockResolvedValue("OK");
      vi.mocked(smtpTestConnection).mockResolvedValue({
        success: true,
        message: "OK",
      });

      const result = await provider.testConnection();

      expect(result.success).toBe(true);
      expect(result.message).toContain("Connected");
      expect(imapTestConnection).toHaveBeenCalledWith(mockImapConfig);
      expect(smtpTestConnection).toHaveBeenCalledWith(mockSmtpConfig);
    });

    it("reports SMTP failure even if IMAP succeeds", async () => {
      vi.mocked(imapTestConnection).mockResolvedValue("OK");
      vi.mocked(smtpTestConnection).mockResolvedValue({
        success: false,
        message: "Auth failed",
      });

      const result = await provider.testConnection();

      expect(result.success).toBe(false);
      expect(result.message).toContain("SMTP failed");
    });

    it("reports IMAP failure", async () => {
      vi.mocked(imapTestConnection).mockRejectedValue(
        new Error("Connection refused"),
      );

      const result = await provider.testConnection();

      expect(result.success).toBe(false);
      expect(result.message).toContain("IMAP connection failed");
    });
  });

  describe("getProfile", () => {
    it("returns email and name from DB account", async () => {
      const profile = await provider.getProfile();

      expect(profile.email).toBe("user@example.com");
      expect(profile.name).toBe("Test User");
    });

    it("throws if account not found", async () => {
      vi.mocked(getAccount).mockResolvedValue(null);

      await expect(provider.getProfile()).rejects.toThrow("not found");
    });
  });

  // ---------- Config caching ----------

  describe("config caching", () => {
    it("caches IMAP config after first call", async () => {
      vi.mocked(imapSetFlags).mockResolvedValue(undefined);

      await provider.markRead("t1", ["imap-acc-1-INBOX-100"], true);
      await provider.markRead("t1", ["imap-acc-1-INBOX-200"], true);

      // buildImapConfig should be called once (cached after first call)
      expect(buildImapConfig).toHaveBeenCalledTimes(1);
    });

    it("clearConfigCache forces re-fetch", async () => {
      vi.mocked(imapSetFlags).mockResolvedValue(undefined);

      await provider.markRead("t1", ["imap-acc-1-INBOX-100"], true);
      provider.clearConfigCache();
      await provider.markRead("t1", ["imap-acc-1-INBOX-200"], true);

      expect(buildImapConfig).toHaveBeenCalledTimes(2);
    });
  });

  // ---------- Message ID parsing ----------

  describe("groupByFolder (via actions)", () => {
    it("groups messages from different folders", async () => {
      vi.mocked(imapDeleteMessages).mockResolvedValue(undefined);

      await provider.permanentDelete("thread-1", [
        "imap-acc-1-INBOX-100",
        "imap-acc-1-INBOX-200",
        "imap-acc-1-Sent-300",
      ]);

      expect(imapDeleteMessages).toHaveBeenCalledTimes(2);
      expect(imapDeleteMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX",
        [100, 200],
      );
      expect(imapDeleteMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "Sent",
        [300],
      );
    });

    it("handles folder names with hyphens", async () => {
      vi.mocked(imapDeleteMessages).mockResolvedValue(undefined);

      await provider.permanentDelete("thread-1", [
        "imap-acc-1-INBOX.Sub-Folder-100",
      ]);

      expect(imapDeleteMessages).toHaveBeenCalledWith(
        mockImapConfig,
        "INBOX.Sub-Folder",
        [100],
      );
    });

    it("skips invalid message IDs", async () => {
      vi.mocked(imapDeleteMessages).mockResolvedValue(undefined);
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});

      await provider.permanentDelete("thread-1", ["invalid-id"]);

      expect(imapDeleteMessages).not.toHaveBeenCalled();
      spy.mockRestore();
    });
  });
});
