import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore, type FailedSend } from "@/stores/composerStore";
import { UndoSendToast } from "./UndoSendToast";

vi.mock("@/services/db/settings", () => ({ setSetting: vi.fn().mockResolvedValue(undefined) }));

const failed: FailedSend = {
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
    useComposerStore.setState({ failedSends: [failed] });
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
      failedSends: [],
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("does not replace a message that is being written", () => {
    useComposerStore.getState().openComposer({ subject: "Another" });
    render(<UndoSendToast />);

    expect(screen.getByText("Open message")).toBeDisabled();
    useComposerStore.getState().restoreFailedSend();
    expect(useComposerStore.getState().subject).toBe("Another");
    expect(useComposerStore.getState().failedSends).toHaveLength(1);
  });

  it("can be discarded", () => {
    render(<UndoSendToast />);

    fireEvent.click(screen.getByText("Discard"));

    expect(useComposerStore.getState().failedSends).toEqual([]);
  });
});
