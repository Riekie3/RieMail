// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { runMigrations } from "../db/migrations";
import { importWlm, type WlmScan } from "./wlmImport";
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

const scan: WlmScan = {
  accounts: [
    {
      name: "Work", email: "me@example.com", displayName: "Me", kind: "pop3", username: "me@example.com",
      incomingHost: "mail.example.com", incomingPort: 110, incomingSecurity: "none",
      smtpHost: "mail.example.com", smtpPort: 25, smtpSecurity: "none", deleteAfterDays: 5,
      folders: [
        { path: "A\\Deleted Items", name: "Deleted Items", messages: 1 },
        { path: "A\\Inbox", name: "Inbox", messages: 1 },
        { path: "A\\Inbox\\Bills", name: "Inbox/Bills", messages: 1 },
        { path: "A\\Drafts", name: "Drafts", messages: 1 },
      ],
    },
  ],
  localFolders: [{ path: "Storage Folders\\Sent Items", name: "Sent Items", messages: 1 }],
};

const message = (subject: string) => ({
  uid: 0, folder: "", message_id: `${subject}@x`, in_reply_to: null, references: null,
  from_address: "a@example.com", from_name: "A", to_addresses: "me@example.com",
  cc_addresses: null, bcc_addresses: null, reply_to: null, subject, date: 1000,
  is_read: true, is_starred: false, is_draft: false, body_html: null, body_text: "Hi",
  snippet: "Hi", raw_size: 10, list_unsubscribe: null, list_unsubscribe_post: null,
  auth_results: null, attachments: [],
});

vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
  const a = args as { folder: string; idPrefix: string };
  if (command === "wlm_read") {
    return { messages: [{ id: `${a.idPrefix}m`, message: message(a.folder) }], problems: [] };
  }
  if (command === "data_file_flush") return { upTo: 0, changedElsewhere: false };
  return null;
});

describe("importing from Windows Live Mail", () => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await runMigrations();
    await db.execute("INSERT INTO data_files (id, path) VALUES ('f', 'E:/mail.riemail')");
  });

  it("makes the accounts and their folders, once however often it runs", async () => {
    const options = { root: "E:/wlm", dataFileId: "f", deleteFromServer: false };
    await importWlm(scan, options);
    const result = await importWlm(scan, options);

    expect(result).toEqual({ messages: 5, accounts: 1, problems: [] });
    expect(
      await db.select("SELECT provider, imap_password, imap_port, data_file_id, pop_delete_after_days FROM accounts"),
    ).toEqual([{ provider: "pop3", imap_password: null, imap_port: 110, data_file_id: "f", pop_delete_after_days: null }]);
    expect(await db.select("SELECT COUNT(*) AS n FROM messages WHERE is_read = 1")).toEqual([{ n: 5 }]);
    const folders = await db.select(
      `SELECT m.subject, l.name FROM messages m
       JOIN thread_labels t ON t.account_id = m.account_id AND t.thread_id = m.thread_id
       JOIN labels l ON l.account_id = t.account_id AND l.id = t.label_id
       ORDER BY m.subject`,
    );
    expect(folders).toEqual([
      { subject: "A\\Deleted Items", name: "Trash" },
      { subject: "A\\Drafts", name: "Drafts" },
      { subject: "A\\Inbox", name: "Inbox" },
      { subject: "A\\Inbox\\Bills", name: "Bills" },
      { subject: "Storage Folders\\Sent Items", name: "Local Sent Items" },
    ]);
  });
});
