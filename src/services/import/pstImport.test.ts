// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { runMigrations } from "../db/migrations";
import { importPst } from "./pstImport";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

const db = createSqliteDatabase();
vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () => db),
  selectFirstBy: vi.fn(async (q: string, p: unknown[]) => (await db.select<unknown[]>(q, p))[0] ?? null),
  withTransaction: vi.fn(async (work: () => Promise<void>) => work()),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn(() => null) }));

const message = (header: string) => ({
  uid: 0, folder: "", message_id: header, in_reply_to: null, references: null,
  from_address: "a@example.com", from_name: "A", to_addresses: "me@example.com",
  cc_addresses: null, bcc_addresses: null, reply_to: null, subject: header, date: 1000,
  is_read: false, is_starred: true, is_draft: false, body_html: null, body_text: "Hi",
  snippet: "Hi", raw_size: 10, list_unsubscribe: null, list_unsubscribe_post: null,
  auth_results: null, attachments: [],
});

const dropped: string[] = [];
vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
  const a = args as { path: string; idPrefix: string; messageIds: string[] };
  if (command === "pst_read") {
    return { messages: [{ id: `${a.idPrefix}1`, message: message("same@x") }], problems: [] };
  }
  if (command === "data_file_delete_raw") dropped.push(...a.messageIds);
  if (command === "data_file_flush") return { upTo: 0, changedElsewhere: false };
  return null;
});

const options = {
  path: "E:/old.pst",
  folders: [{ id: 7, name: "Inbox", messages: 1 }],
  email: "me@example.com",
  dataFileId: "f",
};

describe("importing an Outlook file", () => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await runMigrations();
    await db.execute("INSERT INTO data_files (id, path) VALUES ('f', 'E:/mail.riemail')");
  });

  it("makes a mail-only account and keeps what Outlook knew", async () => {
    expect(await importPst(options)).toEqual({ messages: 1, problems: [] });

    expect(await db.select("SELECT provider, imap_host, data_file_id FROM accounts")).toEqual([
      { provider: "pop3", imap_host: null, data_file_id: "f" },
    ]);
    expect(await db.select("SELECT is_read, is_starred FROM threads")).toEqual([{ is_read: 0, is_starred: 1 }]);
  });

  it("does not repeat mail already there, from this file or another", async () => {
    await importPst(options);
    expect(dropped).toEqual([]);

    expect(await importPst({ ...options, path: "F:/copy.pst" })).toEqual({ messages: 0, problems: [] });
    expect(dropped).toHaveLength(1);
    expect(await db.select("SELECT COUNT(*) AS n FROM messages")).toEqual([{ n: 1 }]);
  });
});
