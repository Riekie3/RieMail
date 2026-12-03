import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, waitFor, act } from "@testing-library/react";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { Composer } from "./Composer";

vi.mock("@/services/db/connection", () => ({ getDb: vi.fn() }));
vi.mock("@/services/emailActions", () => ({
  sendEmail: vi.fn(),
  archiveThread: vi.fn(),
  deleteDraft: vi.fn(),
}));
vi.mock("@/services/db/scheduledEmails", () => ({ insertScheduledEmail: vi.fn() }));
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

function editorText(): string | null | undefined {
  return document.querySelector(".ProseMirror")?.textContent;
}

function open(bodyHtml: string): void {
  act(() => useComposerStore.getState().openComposer({ bodyHtml }));
}

describe("Composer body", () => {
  beforeEach(() => {
    useAccountStore.setState({
      accounts: [
        { id: "acc-1", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true },
      ],
      activeAccountId: "acc-1",
    });
    useComposerStore.getState().closeComposer();
  });

  it("shows the body of a draft opened after the composer was created", async () => {
    render(<Composer />);

    open("<p>Saved draft</p>");

    await waitFor(() => expect(editorText()).toBe("Saved draft"));
  });

  it("does not keep the text of the message written before", async () => {
    open("<p>First message</p>");
    render(<Composer />);
    await waitFor(() => expect(editorText()).toBe("First message"));

    act(() => useComposerStore.getState().closeComposer());
    open("");

    await waitFor(() => expect(editorText()).toBe(""));
  });

  it("does not count loading the body as an edit", async () => {
    const saved = '<div style="color: red">Formatting the editor cannot hold</div>';
    render(<Composer />);

    open(saved);

    await waitFor(() => expect(editorText()).toBe("Formatting the editor cannot hold"));
    expect(useComposerStore.getState().bodyHtml).toBe(saved);
  });
});
