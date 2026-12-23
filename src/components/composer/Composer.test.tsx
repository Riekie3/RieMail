// Modified for RieMail by Rie Sources. See NOTICE.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { emit, listen, listenerCount, resetFakeEvents } from "@/test/fakeTauriEvents";
import { Composer } from "./Composer";
import { UndoSendToast } from "./UndoSendToast";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  sendEmail: vi.fn(),
  createDraft: vi.fn(),
  updateDraft: vi.fn(),
  deleteDraft: vi.fn(),
  getSetting: vi.fn(),
  archiveThread: vi.fn(),
  insertScheduledEmail: vi.fn(),
  windows: [] as {
    label: string;
    url: string;
    fail?: (event: unknown) => void;
    closed?: boolean;
  }[],
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/emailActions", () => ({
  sendEmail: mocks.sendEmail,
  createDraft: mocks.createDraft,
  updateDraft: mocks.updateDraft,
  archiveThread: mocks.archiveThread,
  deleteDraft: mocks.deleteDraft,
  forgetQueuedDraft: vi.fn(),
}));
vi.mock("@/services/db/scheduledEmails", () => ({
  insertScheduledEmail: mocks.insertScheduledEmail,
}));
vi.mock("@/services/db/contacts", () => ({
  upsertContact: vi.fn(),
  searchContacts: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/services/db/settings", () => ({
  getSetting: mocks.getSetting,
  setSetting: vi.fn().mockResolvedValue(undefined),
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
  settleAutoSave: vi.fn().mockResolvedValue(undefined),
  finishAutoSave: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/api/event", () => import("@/test/fakeTauriEvents"));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  WebviewWindow: class {
    private window: (typeof mocks.windows)[number];
    constructor(label: string, options: { url: string }) {
      this.window = { label, url: options.url };
      mocks.windows.push(this.window);
    }
    once = async (_event: string, handler: (event: unknown) => void) => {
      this.window.fail = handler;
    };
    close = async () => {
      this.window.closed = true;
    };
  },
}));

/** Click "Open in new window" and wait until the window has been asked for. */
async function popOut() {
  mocks.windows.length = 0;
  fireEvent.click(screen.getByTitle("Open in new window"));
  await waitFor(() => expect(mocks.windows).toHaveLength(1));
  return mocks.windows[0]!;
}

/** Play the new window: say it is ready and collect what it is sent. */
async function takeOver(label: string) {
  const received: Record<string, unknown>[] = [];
  await listen(`composer-handover:${label}:message`, (event) => {
    received.push(event.payload as Record<string, unknown>);
  });
  await act(async () => {
    await emit(`composer-handover:${label}:ready`);
  });
  const confirm = () => act(async () => emit(`composer-handover:${label}:received`));
  return { received, confirm };
}

const PARENT_ID = "imap-acc-2-INBOX-42";

describe("Composer reply headers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSetting.mockResolvedValue("0");
    mocks.windows.length = 0;
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.createDraft.mockResolvedValue({ success: true, data: { draftId: "draft-new" } });
    mocks.updateDraft.mockResolvedValue({ success: true, data: { draftId: "draft-1" } });
    useComposerStore.setState({ unsent: [] });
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

    const popped = await popOut();
    const { received } = await takeOver(popped.label);

    expect(new URL(popped.url, "http://localhost").searchParams.get("accountId")).toBe("acc-2");
    expect(received[0]).toMatchObject({ inReplyToMessageId: PARENT_ID });
  });
});

describe("Composer failed send", () => {
  const REFUSED = "SMTP send error: permanent error (550): Mailbox unavailable";
  const body = () => document.querySelector(".ProseMirror")?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSetting.mockResolvedValue("0");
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
    useComposerStore.setState({ unsent: [] });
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
    expect(useComposerStore.getState().unsent).toEqual([]);
  });

  it("keeps the message and saves it as a draft", async () => {
    await compose("draft-1");

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().unsent).toHaveLength(1));
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
    expect(mocks.updateDraft).toHaveBeenCalledWith(
      "acc-2",
      "draft-1",
      mocks.sendEmail.mock.calls[0]![1],
      undefined,
    );
    expect(useComposerStore.getState().unsent[0]).toMatchObject({
      accountId: "acc-2",
      error: REFUSED,
      message: { to: ["you@example.com"], subject: "Hello", draftId: "draft-1" },
    });
  });

  it("creates a draft if none had been saved yet", async () => {
    await compose();

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().unsent).toHaveLength(1));
    expect(useComposerStore.getState().unsent[0]!.message.draftId).toBe("draft-new");
  });

  it("keeps the message even if the draft cannot be saved either", async () => {
    mocks.createDraft.mockRejectedValue(new Error("Authentication failed"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await compose();

    fireEvent.click(screen.getByText("Send"));

    await waitFor(() => expect(useComposerStore.getState().unsent).toHaveLength(1));
  });

  it("can be reopened and sent again with the same content", async () => {
    await compose();
    fireEvent.click(screen.getByText("Send"));
    await waitFor(() => expect(useComposerStore.getState().unsent).toHaveLength(1));
    mocks.sendEmail.mockResolvedValue({ success: true });

    await act(async () => {
      useComposerStore.getState().restoreUnsent();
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

describe("Composer popped out", () => {
  const body = () => document.querySelector(".ProseMirror")?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    resetFakeEvents();
    vi.spyOn(console, "error").mockImplementation(() => {});
    useAccountStore.setState({
      accounts: [
        { id: "acc-2", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    useComposerStore.getState().closeComposer();
  });

  async function compose() {
    render(<Composer />);
    await act(async () => {
      const composer = useComposerStore.getState();
      composer.openComposer({ subject: "Hello", bodyHtml: "<p>Words</p>", draftId: "draft-1" });
      composer.addAttachment({
        id: "a1",
        file: new File(["x"], "notes.txt"),
        filename: "notes.txt",
        mimeType: "text/plain",
        size: 1,
        content: "eA==",
      });
      composer.setSignatureHtml("<p>Chosen signature</p>");
      composer.setSignatureId("sig-2");
    });
  }

  it("hands the whole message to the new window", async () => {
    await compose();

    const { received } = await takeOver((await popOut()).label);

    expect(received[0]).toMatchObject({
      subject: "Hello",
      bodyHtml: "<p>Words</p>",
      draftId: "draft-1",
      signatureHtml: "<p>Chosen signature</p>",
      signatureId: "sig-2",
      attachments: [{ filename: "notes.txt", mimeType: "text/plain", content: "eA==" }],
    });
  });

  it("keeps the message until the new window has it", async () => {
    await compose();
    const { confirm } = await takeOver((await popOut()).label);
    expect(useComposerStore.getState().isOpen).toBe(true);

    await confirm();

    await waitFor(() => expect(useComposerStore.getState().isOpen).toBe(false));
  });

  it("sends what was typed while the window was loading", async () => {
    await compose();
    const popped = await popOut();
    act(() => useComposerStore.getState().setSubject("Hello again"));

    const { received } = await takeOver(popped.label);

    expect(received[0]).toMatchObject({ subject: "Hello again" });
  });

  it("keeps the message if the window cannot be opened", async () => {
    await compose();
    const popped = await popOut();

    await act(async () => popped.fail?.({ payload: "refused" }));

    await waitFor(() => expect(popped.closed).toBe(true));
    expect(useComposerStore.getState().isOpen).toBe(true);
    expect(useComposerStore.getState().attachments).toHaveLength(1);
    expect(body()).toBe("Words");
    expect(listenerCount(`composer-handover:${popped.label}:ready`)).toBe(0);
  });

  it("does not hand over a message that replaced it meanwhile", async () => {
    await compose();
    const popped = await popOut();
    await act(async () => useComposerStore.getState().openComposer({ subject: "Another" }));

    const { received } = await takeOver(popped.label);

    await waitFor(() => expect(popped.closed).toBe(true));
    expect(received).toEqual([]);
    expect(useComposerStore.getState().subject).toBe("Another");
  });
});

describe("Composer undo send", () => {
  const body = () => document.querySelector(".ProseMirror")?.textContent;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSetting.mockResolvedValue("60");
    mocks.getDb.mockResolvedValue(createFakeMessageDb());
    mocks.sendEmail.mockResolvedValue({ success: true });
    useAccountStore.setState({
      accounts: [
        { id: "acc-2", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-2",
    });
    useComposerStore.setState({ unsent: [], pendingSends: [] });
    useComposerStore.getState().closeComposer();
  });

  afterEach(() => {
    // Leave no send waiting behind a test
    for (const { timer } of useComposerStore.getState().pendingSends) clearTimeout(timer);
  });

  async function compose(subject: string) {
    await act(async () => {
      useComposerStore.getState().openComposer({
        to: ["you@example.com"],
        subject,
        bodyHtml: `<p>${subject} words</p>`,
        draftId: "draft-1",
      });
    });
    await act(async () => {
      fireEvent.click(screen.getByText("Send"));
    });
  }

  async function findToastUndo() {
    const toast = (await screen.findByText("Sending email...")).parentElement!;
    return within(toast).getByText("Undo");
  }

  function renderApp() {
    render(
      <>
        <Composer />
        <UndoSendToast />
      </>,
    );
  }

  it("brings the message back", async () => {
    renderApp();
    await compose("First");

    await act(async () => {
      fireEvent.click(await findToastUndo());
    });

    expect(useComposerStore.getState()).toMatchObject({
      isOpen: true,
      subject: "First",
      to: ["you@example.com"],
      draftId: "draft-1",
    });
    expect(body()).toBe("First words");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.deleteDraft).not.toHaveBeenCalled();
  });

  it("lets the message be sent again", async () => {
    renderApp();
    await compose("First");
    await act(async () => {
      fireEvent.click(await findToastUndo());
    });
    mocks.getSetting.mockResolvedValue("0");

    await act(async () => {
      fireEvent.click(screen.getByText("Send"));
    });

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalledTimes(1));
  });

  it("does not hold up the next message while one is waiting", async () => {
    renderApp();
    await compose("First");
    mocks.getSetting.mockResolvedValue("0");

    await compose("Second");

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalledTimes(1));
    // The first one can still be undone
    await act(async () => {
      fireEvent.click(await findToastUndo());
    });
    expect(useComposerStore.getState().subject).toBe("First");
  });

  it("is no longer offered once the message is on its way", async () => {
    mocks.getSetting.mockResolvedValue("0");
    mocks.sendEmail.mockReturnValue(new Promise(() => {}));
    renderApp();

    await compose("First");

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText("Sending email...")).toBeNull());
  });
});
