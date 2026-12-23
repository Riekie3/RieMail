// Modified for RieMail by Rie Sources. See NOTICE.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useComposerStore } from "@/stores/composerStore";
import { createDraft, updateDraft } from "@/services/emailActions";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { startAutoSave, stopAutoSave, settleAutoSave, finishAutoSave } from "./draftAutoSave";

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

  it("saves Cc, Bcc and the chosen From alias", async () => {
    vi.mocked(createDraft).mockClear();
    useComposerStore.setState({
      cc: ["copy@example.com"],
      bcc: ["hidden@example.com"],
      fromEmail: "alias@example.org",
    });
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);

    const raw = vi.mocked(createDraft).mock.calls[0]![1];
    expect(headerValue(raw, "From")).toBe("alias@example.org");
    expect(headerValue(raw, "Cc")).toBe("copy@example.com");
    expect(headerValue(raw, "Bcc")).toBe("hidden@example.com");
  });

  it("saves from the account address when no alias is chosen", async () => {
    vi.mocked(createDraft).mockClear();
    useComposerStore.setState({ fromEmail: null });
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);

    const raw = vi.mocked(createDraft).mock.calls[0]![1];
    expect(headerValue(raw, "From")).toBe("test@example.com");
  });

  it("saves a draft that only has a Bcc recipient", async () => {
    vi.mocked(createDraft).mockClear();
    useComposerStore.setState({ to: [], subject: "", bodyHtml: "" });
    startAutoSave("account-1");

    useComposerStore.getState().setBcc(["hidden@example.com"]);
    await vi.advanceTimersByTimeAsync(3500);

    expect(createDraft).toHaveBeenCalledTimes(1);
  });

  it("saves again when the From alias is changed", async () => {
    vi.mocked(createDraft).mockClear();
    useComposerStore.setState({ fromEmail: "test@example.com" });
    startAutoSave("account-1");

    useComposerStore.getState().setFromEmail("alias@example.org");
    await vi.advanceTimersByTimeAsync(3500);

    const raw = vi.mocked(createDraft).mock.calls[0]![1];
    expect(headerValue(raw, "From")).toBe("alias@example.org");
  });

  it("does not save just because the composer picked its default From", async () => {
    vi.mocked(createDraft).mockClear();
    useComposerStore.setState({ fromEmail: null });
    startAutoSave("account-1");

    useComposerStore.getState().setFromEmail("alias@example.org");
    await vi.advanceTimersByTimeAsync(3500);

    expect(createDraft).not.toHaveBeenCalled();
  });

  it("keeps the draft ID that an update returns", async () => {
    vi.mocked(updateDraft).mockResolvedValueOnce({ success: true, data: { draftId: "draft-2" } });
    useComposerStore.setState({ draftId: "draft-1" });
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);

    expect(useComposerStore.getState().draftId).toBe("draft-2");
  });

  it("records the draft of a first save that is still running when the message is sent", async () => {
    let finish: () => void = () => {};
    vi.mocked(createDraft).mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = () => resolve({ success: true, data: { draftId: "draft-late" } });
      }),
    );
    startAutoSave("account-1");
    useComposerStore.getState().setBodyHtml("<p>One</p>");
    await vi.advanceTimersByTimeAsync(3500);

    const finished = finishAutoSave();
    finish();
    await finished;

    expect(useComposerStore.getState().draftId).toBe("draft-late");
  });

  it("waits for a slow save before saving again", async () => {
    vi.mocked(createDraft).mockClear();
    vi.mocked(updateDraft).mockClear();
    let finish: () => void = () => {};
    vi.mocked(createDraft).mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = () => resolve({ success: true, data: { draftId: "draft-slow" } });
      }),
    );
    startAutoSave("account-1");

    useComposerStore.getState().setBodyHtml("<p>One</p>");
    await vi.advanceTimersByTimeAsync(3500);
    useComposerStore.getState().setBodyHtml("<p>Two</p>");
    await vi.advanceTimersByTimeAsync(3500);

    expect(createDraft).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);

    // The second save replaces the first draft instead of adding another
    expect(createDraft).toHaveBeenCalledTimes(1);
    expect(vi.mocked(updateDraft).mock.calls[0]![1]).toBe("draft-slow");
  });

  it("does not hand a late draft ID to the next message", async () => {
    let finish: () => void = () => {};
    vi.mocked(createDraft).mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = () => resolve({ success: true, data: { draftId: "draft-old" } });
      }),
    );
    startAutoSave("account-1");
    useComposerStore.getState().setBodyHtml("<p>Old message</p>");
    await vi.advanceTimersByTimeAsync(3500);

    stopAutoSave();
    useComposerStore.getState().closeComposer();
    useComposerStore.getState().openComposer({ subject: "Next message" });
    startAutoSave("account-1");
    finish();
    await vi.advanceTimersByTimeAsync(0);

    expect(useComposerStore.getState().draftId).toBeNull();
    expect(useComposerStore.getState().lastSavedAt).toBeNull();
  });

  it("can wait for a save in progress, so that its draft ID is known", async () => {
    let finish!: () => void;
    vi.mocked(createDraft).mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ success: true, data: { draftId: "draft-slow" } });
      }),
    );
    startAutoSave("account-1");
    useComposerStore.getState().setBodyHtml("<p>Updated</p>");
    await vi.advanceTimersByTimeAsync(3500);
    let draftIdWhenSettled: string | null = null;

    const settled = settleAutoSave().then(() => {
      draftIdWhenSettled = useComposerStore.getState().draftId;
    });
    finish();
    await settled;

    expect(draftIdWhenSettled).toBe("draft-slow");
  });

  it("does not save when composer is closed", async () => {
    startAutoSave("account-1");

    useComposerStore.setState({ isOpen: false });
    useComposerStore.getState().setSubject("Changed");

    await vi.advanceTimersByTimeAsync(3500);

    expect(useComposerStore.getState().draftId).toBeNull();
  });
});
