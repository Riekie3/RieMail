import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import { emit, listen, resetFakeEvents } from "@/test/fakeTauriEvents";
import ComposerWindow from "./ComposerWindow";

vi.mock("./components/composer/Composer", () => ({ Composer: () => null }));
vi.mock("./components/composer/UndoSendToast", () => ({ UndoSendToast: () => null }));
vi.mock("@tauri-apps/api/event", () => import("@/test/fakeTauriEvents"));
vi.mock("./services/db/migrations", () => ({ runMigrations: vi.fn() }));
vi.mock("./services/db/settings", () => ({
  getSetting: vi.fn().mockResolvedValue(null),
  setSetting: vi.fn(),
}));
vi.mock("./services/gmail/tokenManager", () => ({ initializeClients: vi.fn() }));
vi.mock("./services/db/accounts", () => ({
  getAllAccounts: vi.fn().mockResolvedValue([
    { id: "acc-1", email: "first@example.com", is_active: 1 },
    { id: "acc-2", email: "second@example.com", is_active: 1 },
  ]),
}));

const message = {
  mode: "reply",
  to: ["you@example.com"],
  cc: [],
  bcc: ["hidden@example.com"],
  subject: "Re: Hello",
  bodyHtml: "<p>Words</p>",
  threadId: "thread-1",
  inReplyToMessageId: "imap-acc-2-INBOX-42",
  draftId: "draft-1",
  fromEmail: "alias@example.com",
  attachments: [
    { id: "a1", filename: "notes.txt", mimeType: "text/plain", size: 2, content: "aGk=" },
  ],
  signatureHtml: "<p>Chosen signature</p>",
  signatureId: "sig-2",
};

describe("ComposerWindow", () => {
  const confirmed = vi.fn();

  beforeEach(async () => {
    vi.clearAllMocks();
    resetFakeEvents();
    useComposerStore.getState().closeComposer();
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    window.history.replaceState(null, "", "/?compose=true&accountId=acc-2&handover=compose-1");

    // The window it was popped out from
    await listen("composer-handover:compose-1:ready", () => {
      void emit("composer-handover:compose-1:message", message);
    });
    await listen("composer-handover:compose-1:received", confirmed);
  });

  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("opens the reply in the account it was popped out from", async () => {
    render(<ComposerWindow />);

    await waitFor(() => expect(useComposerStore.getState().isOpen).toBe(true));
    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(useComposerStore.getState().inReplyToMessageId).toBe("imap-acc-2-INBOX-42");
  });

  it("takes over the whole message and says so", async () => {
    render(<ComposerWindow />);

    await waitFor(() => expect(confirmed).toHaveBeenCalled());
    const state = useComposerStore.getState();
    expect(state).toMatchObject({
      isOpen: true,
      isRestored: true,
      viewMode: "fullpage",
      bcc: ["hidden@example.com"],
      showCcBcc: true,
      draftId: "draft-1",
      fromEmail: "alias@example.com",
      signatureHtml: "<p>Chosen signature</p>",
      signatureId: "sig-2",
    });
    expect(state.attachments).toMatchObject([{ filename: "notes.txt", content: "aGk=" }]);
    expect(state.attachments[0]!.file).toBeInstanceOf(File);
    expect(state.attachments[0]!.file.size).toBe(2);
  });

  it("takes it over only once in strict mode", async () => {
    render(
      <StrictMode>
        <ComposerWindow />
      </StrictMode>,
    );

    await waitFor(() => expect(confirmed).toHaveBeenCalled());
    expect(confirmed).toHaveBeenCalledTimes(1);
  });
});
