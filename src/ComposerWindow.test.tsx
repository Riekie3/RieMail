import { describe, it, expect, vi, afterEach } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { useAccountStore } from "@/stores/accountStore";
import { useComposerStore } from "@/stores/composerStore";
import ComposerWindow from "./ComposerWindow";

vi.mock("./components/composer/Composer", () => ({ Composer: () => null }));
vi.mock("./components/composer/UndoSendToast", () => ({ UndoSendToast: () => null }));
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

describe("ComposerWindow", () => {
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("opens the reply in the account it was popped out from", async () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    window.history.replaceState(
      null,
      "",
      "/?compose=true&mode=reply&accountId=acc-2&inReplyToMessageId=imap-acc-2-INBOX-42",
    );

    render(<ComposerWindow />);

    await waitFor(() => expect(useComposerStore.getState().isOpen).toBe(true));
    expect(useAccountStore.getState().activeAccountId).toBe("acc-2");
    expect(useComposerStore.getState().inReplyToMessageId).toBe("imap-acc-2-INBOX-42");
  });
});
