// Modified for RieMail by Rie Sources. See NOTICE.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useComposerStore } from "@/stores/composerStore";
import { createDraft } from "@/services/emailActions";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { startAutoSave, stopAutoSave } from "./draftAutoSave";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));

// Mock emailActions instead of getGmailClient
vi.mock("@/services/emailActions", () => ({
  createDraft: vi.fn().mockResolvedValue({ success: true, data: { draftId: "draft-1" } }),
  updateDraft: vi.fn().mockResolvedValue({ success: true }),
}));

import { createMockAccountStoreState } from "@/test/mocks";

vi.mock("@/stores/accountStore", () => ({
  useAccountStore: {
    getState: () => createMockAccountStoreState({
      accounts: [{ id: "account-1", email: "test@example.com" }],
    }),
  },
}));

describe("draftAutoSave", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useComposerStore.setState({
      isOpen: true,
      mode: "new",
      to: ["recipient@example.com"],
      cc: [],
      bcc: [],
      subject: "Test",
      bodyHtml: "<p>Hello</p>",
      threadId: null,
      inReplyToMessageId: null,
      showCcBcc: false,
      draftId: null,
      undoSendTimer: null,
      undoSendVisible: false,
      attachments: [],
      lastSavedAt: null,
      isSaving: false,
      signatureHtml: "",
      signatureId: null,
    });
  });

  afterEach(() => {
    stopAutoSave();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts and stops without error", () => {
    startAutoSave("account-1");
    stopAutoSave();
  });

  it("triggers save after debounce when body changes", async () => {
    startAutoSave("account-1");

    // Simulate a body change
    useComposerStore.getState().setBodyHtml("<p>Updated</p>");

    // Before debounce, draft should not be saved
    expect(useComposerStore.getState().draftId).toBeNull();

    // Advance past debounce
    await vi.advanceTimersByTimeAsync(3500);

    // Draft should now be saved
    expect(useComposerStore.getState().draftId).toBe("draft-1");
    expect(useComposerStore.getState().lastSavedAt).not.toBeNull();
  });

  it("saves a reply draft with the parent's Message-ID", async () => {
    vi.mocked(createDraft).mockClear();
    const db = createFakeMessageDb();
    db.rows.push({
      account_id: "account-1",
      id: "18c1a2b3",
      message_id_header: "<parent@example.com>",
      references_header: "<root@example.com>",
      in_reply_to_header: null,
    });
    mocks.getDb.mockResolvedValue(db);
    useComposerStore.setState({ inReplyToMessageId: "18c1a2b3" });
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);

    const raw = vi.mocked(createDraft).mock.calls[0]![1];
    expect(headerValue(raw, "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(raw, "References")).toBe("<root@example.com> <parent@example.com>");
  });

  it("does not save a draft if saving stops while the parent is looked up", async () => {
    vi.mocked(createDraft).mockClear();
    let found: (db: unknown) => void = () => {};
    mocks.getDb.mockReturnValue(new Promise((resolve) => { found = resolve; }));
    useComposerStore.setState({ inReplyToMessageId: "18c1a2b3" });
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);
    stopAutoSave(); // sent or discarded
    found(createFakeMessageDb());
    await vi.advanceTimersByTimeAsync(0);

    expect(createDraft).not.toHaveBeenCalled();
    expect(useComposerStore.getState().isSaving).toBe(false);
  });

  it("does not save when composer is closed", async () => {
    startAutoSave("account-1");

    useComposerStore.setState({ isOpen: false });
    useComposerStore.getState().setSubject("Changed");

    await vi.advanceTimersByTimeAsync(3500);

    expect(useComposerStore.getState().draftId).toBeNull();
  });
});
