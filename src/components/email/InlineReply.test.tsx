import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { useAccountStore } from "@/stores/accountStore";
import type { DbMessage } from "@/services/db/messages";
import type { Thread } from "@/stores/threadStore";
import { useComposerStore } from "@/stores/composerStore";
import { useUIStore } from "@/stores/uiStore";
import { InlineReply } from "./InlineReply";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  sendEmail: vi.fn(),
  createDraft: vi.fn(),
  archiveThread: vi.fn(),
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/emailActions", () => ({
  sendEmail: mocks.sendEmail,
  createDraft: mocks.createDraft,
  updateDraft: vi.fn(),
  archiveThread: mocks.archiveThread,
}));
vi.mock("@/services/db/contacts", () => ({ upsertContact: vi.fn() }));
vi.mock("@/services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue("0"),
  setSetting: vi.fn(),
}));
vi.mock("@/services/db/signatures", () => ({
  getDefaultSignature: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/services/ai/writingStyleService", () => ({
  isAutoDraftEnabled: vi.fn().mockResolvedValue(false),
  generateAutoDraft: vi.fn(),
  regenerateAutoDraft: vi.fn(),
}));

const parent = {
  id: "18c1a2b3",
  account_id: "acc",
  thread_id: "thread-1",
  from_address: "you@example.com",
  reply_to: null,
  to_addresses: "me@example.com",
  cc_addresses: null,
  subject: "Hello",
  message_id_header: "<parent@example.com>",
  references_header: "<root@example.com>",
  in_reply_to_header: "<root@example.com>",
} as DbMessage;

describe("InlineReply reply headers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sendEmail.mockResolvedValue({ success: true });
    mocks.createDraft.mockResolvedValue({ success: true, data: { draftId: "draft-new" } });
    useComposerStore.setState({ failedSends: [] });
    Element.prototype.scrollIntoView = vi.fn();
    const db = createFakeMessageDb();
    db.rows.push(parent);
    mocks.getDb.mockResolvedValue(db);
    useAccountStore.setState({
      accounts: [
        { id: "acc", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc",
    });
  });

  async function sendReply() {
    render(
      <InlineReply
        thread={{ id: "thread-1" } as Thread}
        messages={[parent]}
        accountId="acc"
        onSent={() => {}}
      />,
    );

    act(() => {
      window.dispatchEvent(new CustomEvent("riemail-inline-reply", { detail: { mode: "reply" } }));
    });
    await screen.findByText("Cancel");
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  }

  it("sends the parent's Message-ID, not its local ID", async () => {
    await sendReply();

    await waitFor(() => expect(mocks.sendEmail).toHaveBeenCalled());
    const raw = mocks.sendEmail.mock.calls[0]![1] as string;
    expect(headerValue(raw, "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(raw, "References")).toBe("<root@example.com> <parent@example.com>");
  });

  it("keeps a reply that could not be sent", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.sendEmail.mockResolvedValue({ success: false, error: "permanent error (550)" });
    useUIStore.setState({ sendAndArchive: true });

    await sendReply();

    await waitFor(() => expect(useComposerStore.getState().failedSends).toHaveLength(1));
    expect(useComposerStore.getState().failedSends[0]).toMatchObject({
      accountId: "acc",
      error: "permanent error (550)",
      message: {
        mode: "reply",
        to: ["you@example.com"],
        subject: "Re: Hello",
        threadId: "thread-1",
        inReplyToMessageId: "18c1a2b3",
        draftId: "draft-new",
      },
    });
    expect(mocks.archiveThread).not.toHaveBeenCalled();
  });
});
