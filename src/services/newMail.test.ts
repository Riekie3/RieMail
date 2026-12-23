// @vitest-environment node
/** Rules on accounts whose mail lives in server folders. */
import { runMigrations } from "@/services/db/migrations";
import { insertFilter, type FilterActions } from "@/services/db/filters";
import { moveThreadToLabel } from "@/services/emailActions";
import { useUIStore } from "@/stores/uiStore";
import { createSqliteDatabase } from "@/test/sqliteDatabase";
import type { ParsedMessage } from "@/services/gmail/messageParser";
import { handleNewMail } from "./newMail";

let db: ReturnType<typeof createSqliteDatabase>;
vi.mock("@/services/db/connection", async (original) => ({
  ...(await original<typeof import("@/services/db/connection")>()),
  getDb: vi.fn(async () => db),
  selectFirstBy: vi.fn(async (query: string, params: unknown[]) => (await db.select<unknown[]>(query, params))[0] ?? null),
}));
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn() }));
vi.mock("@/services/smartLabels/smartLabelManager", () => ({ applySmartLabelsToMessages: vi.fn(async () => {}) }));
vi.mock("@/services/ai/categorizationManager", () => ({ categorizeNewThreads: vi.fn(async () => {}) }));
const notified = vi.hoisted(() => vi.fn());
vi.mock("@/services/notifications/notificationManager", () => ({
  shouldNotifyForMessage: () => true,
  queueNewEmailNotification: notified,
}));
const provider = vi.hoisted(() => ({
  moveToFolder: vi.fn(),
  archive: vi.fn(),
  trash: vi.fn(),
  markRead: vi.fn(),
  addLabel: vi.fn(),
  removeLabel: vi.fn(),
}));
vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: vi.fn(async () => provider) }));

const message = {
  id: "m-1", threadId: "t-1", fromAddress: "shop@example.com", fromName: "Shop",
  subject: "Invoice 12", labelIds: ["INBOX", "UNREAD"], isRead: false,
} as unknown as ParsedMessage;

const rule = (actions: FilterActions, from = "shop") =>
  insertFilter({ accountId: "acc-1", name: "r", criteria: { from }, actions });

async function labels(): Promise<string[]> {
  const rows = await db.select<{ label_id: string }[]>(
    "SELECT label_id FROM thread_labels WHERE thread_id = 't-1' ORDER BY label_id",
  );
  return rows.map((r) => r.label_id);
}

vi.stubGlobal("window", new EventTarget());

describe("rules on new IMAP mail", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(console, "log").mockImplementation(() => {});
    db = createSqliteDatabase();
    await runMigrations();
    await db.execute("INSERT INTO accounts (id, email, provider) VALUES ('acc-1', 'me@example.com', 'imap')");
    for (const [id, path] of [["INBOX", "INBOX"], ["folder-Bills", "INBOX.Bills"], ["UNREAD", null]]) {
      await db.execute(
        "INSERT INTO labels (id, account_id, name, type, imap_folder_path) VALUES ($1, 'acc-1', $1, 'user', $2)",
        [id, path],
      );
    }
    await db.execute("INSERT INTO threads (id, account_id) VALUES ('t-1', 'acc-1')");
    await db.execute("INSERT INTO messages (id, account_id, thread_id, date, imap_folder) VALUES ('m-1', 'acc-1', 't-1', 1, 'INBOX')");
    for (const id of ["INBOX", "UNREAD"]) {
      await db.execute("INSERT INTO thread_labels (thread_id, account_id, label_id) VALUES ('t-1', 'acc-1', $1)", [id]);
    }
    useUIStore.setState({ isOnline: true });
  });

  it("moves a matching message to the server's folder, and here too", async () => {
    await rule({ moveTo: "folder-Bills" });

    await handleNewMail("acc-1", [message]);

    expect(provider.moveToFolder).toHaveBeenCalledWith("t-1", ["m-1"], "INBOX.Bills");
    expect(await labels()).toEqual(["UNREAD", "folder-Bills"]);
  });

  it("marks it read while it is still in the inbox", async () => {
    await rule({ moveTo: "folder-Bills", markRead: true });

    await handleNewMail("acc-1", [message]);

    expect(provider.markRead.mock.invocationCallOrder[0]).toBeLessThan(
      provider.moveToFolder.mock.invocationCallOrder[0]!,
    );
  });

  it("archives and deletes on the server", async () => {
    await rule({ archive: true });
    await handleNewMail("acc-1", [message]);
    expect(provider.archive).toHaveBeenCalledWith("t-1", ["m-1"]);

    await rule({ trash: true });
    await handleNewMail("acc-1", [message]);
    expect(provider.trash).toHaveBeenCalledWith("t-1", ["m-1"]);
  });

  it("leaves other mail alone", async () => {
    await rule({ moveTo: "folder-Bills" }, "bank");

    await handleNewMail("acc-1", [message]);

    expect(provider.moveToFolder).not.toHaveBeenCalled();
  });

  it("notifies of unread inbox mail only", async () => {
    await handleNewMail("acc-1", [message, { ...message, id: "m-2", labelIds: ["SENT"] }]);

    expect(notified).toHaveBeenCalledTimes(1);
  });

  it("moves by label on an account without folders", async () => {
    await db.execute("INSERT INTO labels (id, account_id, name, type) VALUES ('Label_1', 'acc-1', 'Work', 'user')");

    await moveThreadToLabel("acc-1", "t-1", "Label_1");

    expect(provider.addLabel).toHaveBeenCalledWith("t-1", "Label_1");
    expect(provider.removeLabel).toHaveBeenCalledWith("t-1", "INBOX");
  });
});
