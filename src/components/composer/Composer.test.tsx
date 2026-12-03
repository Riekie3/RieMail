import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { Composer } from "./Composer";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  sendEmail: vi.fn(),
  insertScheduledEmail: vi.fn(),
  windows: [] as { url: string }[],
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/emailActions", () => ({
  sendEmail: mocks.sendEmail,
  archiveThread: vi.fn(),
  deleteDraft: vi.fn(),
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
