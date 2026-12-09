import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore, type UnsentMessage } from "@/stores/composerStore";
import { UndoSendToast } from "./UndoSendToast";

vi.mock("@/services/db/settings", () => ({ setSetting: vi.fn().mockResolvedValue(undefined) }));

const failed: UnsentMessage = {
  accountId: "acc-2",
  error: "SMTP send error: permanent error (550): Mailbox unavailable",
  message: {
    mode: "new",
    to: ["you@example.com"],
    cc: [],
    bcc: ["hidden@example.com"],
    subject: "Hello",
    bodyHtml: "<p>Hi</p>",
    threadId: null,
    inReplyToMessageId: null,
    draftId: "draft-1",
    fromEmail: "alias@example.org",
    attachments: [],
    signatureHtml: "<p>Sig</p>",
    signatureId: "sig-1",
  },
};

describe("failed send notice", () => {
  beforeEach(() => {
    useAccountStore.setState({
      accounts: ["acc-1", "acc-2"].map((id) => ({
        id,
        email: `${id}@example.com`,
        displayName: null,
        avatarUrl: null,
        isActive: true,
      })),
      activeAccountId: "acc-1",
    });
    useComposerStore.getState().closeComposer();
    useComposerStore.setState({ unsent: [failed] });
  });

  it("says that the message was not sent, and why", () => {
    render(<UndoSendToast />);

    expect(screen.getByRole("alert")).toHaveTextContent("Not sent: Hello");
    expect(screen.getByRole("alert")).toHaveTextContent("Mailbox unavailable");
  });

  it("reopens the message in the account it was sent from", () => {
    render(<UndoSendToast />);

    fireEvent.click(screen.getByText("Open message"));

    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(useComposerStore.getState()).toMatchObject({
      ...failed.message,
      isOpen: true,
      showCcBcc: true,
      unsent: [],
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not replace a message that is being written", () => {
    useComposerStore.getState().openComposer({ subject: "Another" });
    render(<UndoSendToast />);

    expect(screen.getByText("Open message")).toBeDisabled();
    useComposerStore.getState().restoreUnsent();
    expect(useComposerStore.getState().subject).toBe("Another");
    expect(useComposerStore.getState().unsent).toHaveLength(1);
  });

  it("can be discarded", () => {
    render(<UndoSendToast />);

    fireEvent.click(screen.getByText("Discard"));

    expect(useComposerStore.getState().unsent).toEqual([]);
  });
});

describe("undoing a send", () => {
  const delivery = vi.fn();
  const send = (subject: string) => {
    const timer = setTimeout(delivery, 60_000);
    useComposerStore
      .getState()
      .addPendingSend({ timer, accountId: "acc-2", message: { ...failed.message, subject } });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    useAccountStore.setState({ activeAccountId: "acc-1" });
    useComposerStore.getState().closeComposer();
    useComposerStore.setState({ unsent: [failed], pendingSends: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reopens that message, ahead of any that failed earlier", () => {
    send("Undone");
    render(<UndoSendToast />);

    fireEvent.click(screen.getByText("Undo"));

    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(useComposerStore.getState()).toMatchObject({
      isOpen: true,
      subject: "Undone",
      pendingSends: [],
      unsent: [failed],
    });
    vi.advanceTimersByTime(60_000);
    expect(delivery).not.toHaveBeenCalled();
  });

  it("does nothing once the send has started, while the toast fades out", () => {
    send("Going");
    render(<UndoSendToast />);
    const { timer } = useComposerStore.getState().pendingSends[0]!;
    act(() => useComposerStore.getState().removePendingSend(timer));

    fireEvent.click(screen.getByText("Undo"));

    expect(useComposerStore.getState()).toMatchObject({ isOpen: false, unsent: [failed] });
  });

  it("holds the message back while another is being written", () => {
    send("Undone");
    useComposerStore.getState().openComposer({ subject: "Another" });
    useComposerStore.setState({ unsent: [] });
    render(<UndoSendToast />);

    fireEvent.click(screen.getByText("Undo"));

    expect(useComposerStore.getState().subject).toBe("Another");
    expect(screen.getByRole("alert")).toHaveTextContent("Send undone: Undone");
    expect(screen.getByText("Open message")).toBeDisabled();
  });
});
