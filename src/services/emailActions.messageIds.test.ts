// @vitest-environment node
/** The screens name a conversation, not its messages: the server needs the messages. */
import { runMigrations } from "@/services/db/migrations";
import { archiveThread, trashThread, permanentDeleteThread, markThreadRead, spamThread } from "@/services/emailActions";
import { useUIStore } from "@/stores/uiStore";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

let db: ReturnType<typeof createSqliteDatabase>;
vi.mock("@/services/db/connection", () => ({ getDb: vi.fn(async () => db) }));
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn() }));

const provider = vi.hoisted(() => ({
  archive: vi.fn(),
  trash: vi.fn(),
  permanentDelete: vi.fn(),
  markRead: vi.fn(),
  spam: vi.fn(),
}));
vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: vi.fn(async () => provider) }));

async function addMessage(id: string, folder: string): Promise<void> {
  await db.execute(
    "INSERT INTO messages (id, account_id, thread_id, date, imap_folder) VALUES ($1, 'acc-1', 't-1', 1, $2)",
    [id, folder],
  );
}

describe("actions on a conversation", () => {
  beforeEach(async () => {
    // Actions tell the window that the unread counts changed
    vi.stubGlobal("window", new EventTarget());
    vi.clearAllMocks();
    db = createSqliteDatabase();
    await runMigrations();
    await db.execute("INSERT INTO accounts (id, email, provider) VALUES ('acc-1', 'me@example.com', 'imap')");
    await db.execute("INSERT INTO threads (id, account_id) VALUES ('t-1', 'acc-1')");
    await addMessage("in", "INBOX");
    await addMessage("sent", "Sent");
    useUIStore.setState({ isOnline: true });
  });

  it("marks every message of it read", async () => {
    await markThreadRead("acc-1", "t-1", [], true);

    expect(provider.markRead).toHaveBeenCalledWith("t-1", ["in", "sent"], true);
  });

  it("archives only what is in the inbox", async () => {
    await archiveThread("acc-1", "t-1", []);

    expect(provider.archive).toHaveBeenCalledWith("t-1", ["in"]);
  });

  it("leaves the sent copy when the conversation is deleted", async () => {
    await trashThread("acc-1", "t-1", []);

    expect(provider.trash).toHaveBeenCalledWith("t-1", ["in"]);
  });

  it("deletes a conversation that is only sent mail", async () => {
    await db.execute("DELETE FROM messages WHERE id = 'in'");

    await trashThread("acc-1", "t-1", []);

    expect(provider.trash).toHaveBeenCalledWith("t-1", ["sent"]);
  });

  it("destroys only what is in the trash or junk", async () => {
    await addMessage("binned", "Trash");

    await permanentDeleteThread("acc-1", "t-1", []);

    expect(provider.permanentDelete).toHaveBeenCalledWith("t-1", ["binned"]);
  });

  it("takes only junk out of junk", async () => {
    await addMessage("junk", "Junk");

    await spamThread("acc-1", "t-1", [], false);

    expect(provider.spam).toHaveBeenCalledWith("t-1", ["junk"], false);
  });

  it("uses the messages it was given", async () => {
    await archiveThread("acc-1", "t-1", ["sent"]);

    expect(provider.archive).toHaveBeenCalledWith("t-1", ["sent"]);
  });
});
