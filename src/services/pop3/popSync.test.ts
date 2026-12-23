// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { runMigrations } from "../db/migrations";
import { syncPopAccount } from "./popSync";
import { createPopFolders } from "./popStore";
import { trashThread, archiveThread, moveThreadToLabel, markThreadRead } from "../emailActions";
import { useAccountStore } from "@/stores/accountStore";
import { useUIStore } from "@/stores/uiStore";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

const db = createSqliteDatabase();
vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () => db),
  selectFirstBy: vi.fn(async (q: string, p: unknown[]) => (await db.select<unknown[]>(q, p))[0] ?? null),
  withTransaction: vi.fn(async (work: () => Promise<void>) => work()),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn(() => null) }));
vi.mock("@/utils/crypto", () => ({
  encryptValue: vi.fn(async (v: string) => v),
  decryptValue: vi.fn(async (v: string) => v),
  isEncrypted: vi.fn(() => false),
}));
vi.mock("../newMail", () => ({ handleNewMail: vi.fn() }));

function mail(id: string, extra: Record<string, unknown> = {}) {
  return {
    id: `pop-acc-${id}`,
    uidl: id,
    message: {
      uid: 0, folder: "", message_id: `${id}@example.com`, in_reply_to: null, references: null,
      from_address: "a@example.com", from_name: "A", to_addresses: "me@example.com",
      cc_addresses: null, bcc_addresses: null, reply_to: null, subject: "Hello", date: 1000,
      is_read: false, is_starred: false, is_draft: false, body_html: null, body_text: "Hi",
      snippet: "Hi", raw_size: 10, list_unsubscribe: null, list_unsubscribe_post: null,
      auth_results: null, attachments: [], ...extra,
    },
  };
}

let server: ReturnType<typeof mail>[] = [];
let deleted: string[] = [];

vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
  const a = args as { knownUidls?: string[]; uidls?: string[] };
  if (command === "pop3_fetch") {
    return {
      messages: server.filter((m) => !a.knownUidls!.includes(m.uidl)),
      remaining: 0,
      serverUidls: server.map((m) => m.uidl),
      problems: [],
    };
  }
  if (command === "pop3_delete") {
    deleted.push(...a.uidls!);
    return a.uidls;
  }
  if (command === "data_file_flush") return { upTo: 0, changedElsewhere: false };
  return null;
});

const threads = () =>
  db.select<{ id: string; message_count: number; is_read: number }[]>("SELECT * FROM threads ORDER BY id");
const labelsOf = async (threadId: string) =>
  (await db.select<{ label_id: string }[]>(
    "SELECT label_id FROM thread_labels WHERE thread_id = $1 ORDER BY label_id",
    [threadId],
  )).map((r) => r.label_id);

describe("a POP account", () => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubGlobal("window", new EventTarget());
    await runMigrations();
  });
  beforeEach(async () => {
    server = [];
    deleted = [];
    await db.execute("DELETE FROM accounts");
    await db.execute("DELETE FROM data_files");
    await db.execute("INSERT INTO data_files (id, path) VALUES ('f', 'E:/mail.riemail')");
    await db.execute(
      `INSERT INTO accounts (id, email, provider, data_file_id, imap_host, imap_port, imap_security, imap_password)
       VALUES ('acc', 'me@example.com', 'pop3', 'f', 'pop.example.com', 995, 'ssl', 'p')`,
    );
    useAccountStore.setState({
      accounts: [{ id: "acc", email: "me@example.com", displayName: null, avatarUrl: null, isActive: true, provider: "pop3" }],
    });
    useUIStore.setState({ isOnline: false });
  });

  it("downloads mail once, replies joining their conversation", async () => {
    server = [mail("1"), mail("2", { in_reply_to: "1@example.com", date: 2000 })];

    await syncPopAccount("acc");
    await syncPopAccount("acc");

    expect(await threads()).toMatchObject([{ message_count: 2, is_read: 0 }]);
    expect(await labelsOf((await threads())[0]!.id)).toEqual(["INBOX", "UNREAD"]);
    expect(deleted).toEqual([]);
  });

  it("deletes from the server only when the account says so", async () => {
    await db.execute("UPDATE accounts SET pop_delete_after_days = 0");
    server = [mail("1")];

    await syncPopAccount("acc");

    expect(deleted).toEqual(["1"]);
    expect(await threads()).toHaveLength(1);
  });

  it("moves conversations between its own folders, also while offline", async () => {
    server = [mail("1")];
    await syncPopAccount("acc");
    const id = (await threads())[0]!.id;
    await createPopFolders("acc");
    await db.execute(
      "INSERT INTO labels (id, account_id, name, type, imap_folder_path) VALUES ('folder-b', 'acc', 'Bills', 'user', 'local:folder-b')",
    );

    await moveThreadToLabel("acc", id, "folder-b");
    expect(await labelsOf(id)).toEqual(["UNREAD", "folder-b"]);
    await trashThread("acc", id, []);
    expect(await labelsOf(id)).toEqual(["TRASH", "UNREAD"]);
    await moveThreadToLabel("acc", id, "INBOX");
    await archiveThread("acc", id, []);
    expect(await labelsOf(id)).toEqual(["UNREAD"]);
    await markThreadRead("acc", id, [], true);
    expect(await db.select("SELECT is_read FROM messages")).toEqual([{ is_read: 1 }]);
    expect(await db.select("SELECT * FROM pending_operations")).toEqual([]);
  });

  it("does not repeat mail imported from Windows Live Mail", async () => {
    await db.execute("INSERT INTO threads (id, account_id) VALUES ('t', 'acc')");
    await db.execute(
      "INSERT INTO messages (id, account_id, thread_id, message_id_header, date) VALUES ('imported-acc-1', 'acc', 't', '1@example.com', 1)",
    );
    server = [mail("1")];

    await syncPopAccount("acc");

    expect(await db.select("SELECT id FROM messages")).toEqual([{ id: "imported-acc-1" }]);
    expect(await db.select("SELECT uidl FROM pop3_uidls")).toEqual([{ uidl: "1" }]);
  });
});
