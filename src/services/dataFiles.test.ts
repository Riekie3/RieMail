// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { runMigrations } from "./db/migrations";
import { insertImapAccount } from "./db/accounts";
import { openDataFile, closeDataFile, findAccountFromDataFile, listDataFiles } from "./dataFiles";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

const db = createSqliteDatabase();
vi.mock("./db/connection", () => ({
  getDb: vi.fn(async () => db),
  selectFirstBy: vi.fn(async (q: string, p: unknown[]) => (await db.select<unknown[]>(q, p))[0] ?? null),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@/utils/crypto", () => ({
  encryptValue: vi.fn(async (v: string) => `locked:${v}`),
  decryptValue: vi.fn(async (v: string) => v),
  isEncrypted: vi.fn(() => false),
}));

const settings = { imap_host: "imap.example.com", imap_port: 993, auth_method: "password" };
const contents = (mailboxes: object[]) => ({ id: "file-1", mailboxes });
const mailbox = {
  accountId: "from-file",
  email: "Me@Example.com",
  displayName: "Me",
  provider: "imap",
  historyId: null,
  settings: JSON.stringify(settings),
  messageCount: 3,
};
const accounts = () => db.select<Record<string, unknown>[]>("SELECT * FROM accounts");

function fileContains(mailboxes: object[], failLoad = false) {
  vi.mocked(invoke).mockImplementation(async (command: string) => {
    if (command === "data_file_inspect") return contents(mailboxes);
    if (command === "data_file_load" && failLoad) throw new Error("damaged");
    if (command === "data_file_flush") return { upTo: 0, changedElsewhere: false };
    return null;
  });
}

describe("data files", () => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await runMigrations();
  });
  beforeEach(async () => {
    await db.execute("DELETE FROM accounts");
    await db.execute("DELETE FROM data_files");
  });

  it("brings an account and its server settings, without a password", async () => {
    fileContains([mailbox]);

    await openDataFile("E:/mail.riemail");

    expect(await accounts()).toMatchObject([
      { id: "from-file", imap_host: "imap.example.com", imap_port: 993, imap_password: null, data_file_id: "file-1" },
    ]);
    expect(await findAccountFromDataFile("me@example.com")).toBe("from-file");
  });

  it("is completed by adding the account again, keeping its mail and file", async () => {
    fileContains([mailbox]);
    await openDataFile("E:/mail.riemail");

    await insertImapAccount({
      id: "from-file",
      email: "me@example.com",
      displayName: null,
      avatarUrl: null,
      imapHost: "imap.new.example.com",
      imapPort: 143,
      imapSecurity: "starttls",
      smtpHost: "smtp.example.com",
      smtpPort: 587,
      smtpSecurity: "starttls",
      authMethod: "password",
      password: "p",
    });

    expect(await accounts()).toMatchObject([
      { id: "from-file", imap_host: "imap.new.example.com", imap_password: "locked:p", data_file_id: "file-1" },
    ]);
    expect(await findAccountFromDataFile("me@example.com")).toBeNull();
  });

  it("leaves nothing behind when the file cannot be read", async () => {
    fileContains([mailbox], true);

    await expect(openDataFile("E:/mail.riemail")).rejects.toThrow("damaged");

    expect(await accounts()).toEqual([]);
    expect(await listDataFiles()).toEqual([]);
  });

  it("removes its accounts when closed", async () => {
    fileContains([mailbox]);
    await openDataFile("E:/mail.riemail");

    expect(await closeDataFile("file-1")).toEqual(["from-file"]);

    expect(await accounts()).toEqual([]);
    expect(await listDataFiles()).toEqual([]);
    expect(await db.select("SELECT * FROM data_file_changes")).toEqual([]);
  });
});
