import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { Composer } from "./Composer";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  sendEmail: vi.fn(),
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  deleteDraft: vi.fn(),
  archiveThread: vi.fn(),
  insertScheduledEmail: vi.fn(),
  windows: [] as { url: string }[],
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/emailActions", () => ({
  sendEmail: mocks.sendEmail,
  createDraft: mocks.createDraft,
  updateDraft: mocks.updateDraft,
  archiveThread: mocks.archiveThread,
  deleteDraft: mocks.deleteDraft,
}));
vi.mock("@/services/db/scheduledEmails", () => ({
  insertScheduledEmail: mocks.insertScheduledEmail,
}));
vi.mock("@/services/db/contacts", () => ({
  upsertContact: vi.fn(),
  searchContacts: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("0"),
  setSetting: vi.fn(),
}));
vi.mock("@/services/db/signatures", () => ({
  getDefaultSignature: vi.fn().mockResolvedValue(null),
  getSignaturesForAccount: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/db/sendAsAliases", () => ({
  getAliasesForAccount: vi.fn().mockResolvedValue([]),
  mapDbAlias: vi.fn(),
}));
vi.mock("@/services/db/templates", () => ({
  getTemplatesForAccount: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/composer/draftAutoSave", () => ({
  startAutoSave: vi.fn(),
  stopAutoSave: vi.fn(),
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    static getByLabel = vi.fn().mockResolvedValue(null);
    constructor(_label: string, options: { url: string }) {
      mocks.windows.push(options);
    }
  },
}));

const PARENT_ID = "imap-acc-2-INBOX-42";

describe("Composer reply headers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.windows.length = 0;
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.createDraft.mockResolvedValue({ success: true, data: { draftId: "draft-new" } });
    mocks.updateDraft.mockResolvedValue({ success: true, data: { draftId: "draft-1" } });
    useComposerStore.setState({ failedSends: [] });
    const db = createFakeMessageDb();
    db.rows.push({
      account_id: "acc-2",
      id: PARENT_ID,
      message_id_header: "parent@example.com",
      references_header: "root@example.com",
      in_reply_to_header: "root@example.com",
    });
    mocks.getDb.mockResolvedValue(db);
    useAccountStore.setState({
      accounts: [
        { id: "acc-2", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    useComposerStore.getState().openComposer({
      mode: "reply",
      to: ["you@example.com"],
      subject: "Re: Hello",
      threadId: "thread-1",
      inReplyToMessageId: PARENT_ID,
    });
  });

  it("sends the parent's Message-ID, not its local ID", async () => {
    render(<Composer />);

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalled());
    const raw = mocks.sendEmail.mock.calls[0]![1] as string;
    expect(headerValue(raw, "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(raw, "References")).toBe("<root@example.com> <parent@example.com>");
  });

  it("saves the sender and the parent's headers with a scheduled reply", async () => {
    useComposerStore.getState().setFromEmail("alias@example.org");
    render(<Composer />);

    fireEvent.click(screen.getByTitle("Schedule send"));
    fireEvent.click(screen.getByText("Tomorrow morning"));

    await waitFor(() => expect(mocks.insertScheduledEmail).toHaveBeenCalled());
    expect(mocks.insertScheduledEmail.mock.calls[0]![0]).toMatchObject({
      fromEmail: "alias@example.org",
      replyToMessageId: PARENT_ID,
      inReplyToHeader: "<parent@example.com>",
      referencesHeader: "<root@example.com> <parent@example.com>",
    });
  });

  it("tells a pop-out window which account holds the parent", async () => {
    render(<Composer />);

    fireEvent.click(screen.getByTitle("Open in new window"));

    await waitFor(() => expect(mocks.windows).toHaveLength(1));
    const params = new URL(mocks.windows[0]!.url, "http://localhost").searchParams;
    expect(params.get("inReplyToMessageId")).toBe(PARENT_ID);
    expect(params.get("accountId")).toBe("acc-2");
  });
});

describe("Composer failed send", () => {
  const REFUSED = "SMTP send error: permanent error (550): Mailbox unavailable";
  const body = () => document.querySelector(".ProseMirror")?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getDb.mockResolvedValue(createFakeMessageDb());
    mocks.sendEmail.mockResolvedValue({ success: false, error: REFUSED });
    mocks.createDraft.mockResolvedValue({ success: true, data: { draftId: "draft-new" } });
    mocks.updateDraft.mockResolvedValue({ success: true, data: { draftId: "draft-1" } });
    useAccountStore.setState({
      accounts: [
        { id: "acc-2", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    useComposerStore.setState({ failedSends: [] });
    useComposerStore.getState().closeComposer();
  });

  /** Open the composer after it has mounted, as the app does. */
  async function compose(draftId: string | null = null) {
    render(<Composer />);
    await act(async () => {
      useComposerStore.getState().openComposer({
        to: ["you@example.com"],
        subject: "Hello",
        bodyHtml: "<p>Important words</p>",
        draftId,
      });
    });
  }

  it("shows the body it was opened with", async () => {
    await compose();

    expect(body()).toBe("Important words");
  });

  it("passes the draft to the send, which deletes it only on success", async () => {
    mocks.sendEmail.mockResolvedValue({ success: true });
    await compose("draft-1");

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalled());
    expect(mocks.sendEmail.mock.calls[0]![3]).toBe("draft-1");
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
    expect(useComposerStore.getState().failedSends).toEqual([]);
  });

  it("keeps the message and saves it as a draft", async () => {
    await compose("draft-1");

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().failedSends).toHaveLength(1));
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
    expect(mocks.updateDraft).toHaveBeenCalledWith(
      "acc-2",
      "draft-1",
      mocks.sendEmail.mock.calls[0]![1],
      undefined,
    );
    expect(useComposerStore.getState().failedSends[0]).toMatchObject({
      accountId: "acc-2",
      error: REFUSED,
      message: { to: ["you@example.com"], subject: "Hello", draftId: "draft-1" },
    });
  });

  it("creates a draft if none had been saved yet", async () => {
    await compose();

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().failedSends).toHaveLength(1));
    expect(useComposerStore.getState().failedSends[0]!.message.draftId).toBe("draft-new");
  });

  it("keeps the message even if the draft cannot be saved either", async () => {
    mocks.createDraft.mockRejectedValue(new Error("Authentication failed"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await compose();

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().failedSends).toHaveLength(1));
  });

  it("can be reopened and sent again with the same content", async () => {
    await compose();
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(useComposerStore.getState().failedSends).toHaveLength(1));
    mocks.sendEmail.mockResolvedValue({ success: true });

    await act(async () => {
      useComposerStore.getState().restoreFailedSend();
    });

    expect(body()).toBe("Important words");
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalledTimes(2));
    const raw = mocks.sendEmail.mock.calls[1]![1] as string;
    expect(atob(raw.replace(/-/g, "+").replace(/_/g, "/"))).toContain("Important words");
  });
});

describe("Composer opened again while already open", () => {
  it("replaces the text of the message that was being written", async () => {
    useAccountStore.setState({
      accounts: [
        { id: "acc-2", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    useComposerStore.getState().closeComposer();
    render(<Composer />);
    await act(async () => {
      useComposerStore.getState().openComposer({ bodyHtml: "<p>Private words</p>" });
    });

    // As a mailto link does
    await act(async () => {
      useComposerStore.getState().openComposer({ to: ["someone@else.example"] });
    });

    expect(document.querySelector(".ProseMirror")?.textContent).toBe("");
  });
});
