// @vitest-environment node
import { runMigrations, DATA_FILE_TABLES } from "./migrations";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

const db = createSqliteDatabase();
vi.mock("./connection", () => ({ getDb: vi.fn(async () => db) }));

const changes = () => db.select<{ table_name: string; row_key: string }[]>(
  "SELECT table_name, row_key FROM data_file_changes ORDER BY seq",
);

describe("changes to be saved in a data file", () => {
  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await runMigrations();
    await db.execute("INSERT INTO accounts (id, email, data_file_id) VALUES ('with', 'a@b.c', 'f')");
    await db.execute("INSERT INTO accounts (id, email) VALUES ('without', 'd@e.f')");
  });

  it("names rows by the primary key of their table", async () => {
    for (const [table, keys] of Object.entries(DATA_FILE_TABLES)) {
      const rows = await db.select<{ name: string }[]>(
        `SELECT name FROM pragma_table_info('${table}') WHERE pk > 0 ORDER BY pk`,
      );
      expect([table, rows.map((r) => r.name)]).toEqual([table, keys]);
    }
  });

  it("notes what changes on an account that has a file, and nothing else", async () => {
    await db.execute("INSERT INTO threads (id, account_id) VALUES ('t', 'with')");
    await db.execute("INSERT INTO threads (id, account_id) VALUES ('t', 'without')");
    await db.execute("DELETE FROM threads WHERE account_id = 'with'");

    expect(await changes()).toEqual([
      { table_name: "threads", row_key: '["with","t"]' },
      { table_name: "threads", row_key: '["with","t"]' },
    ]);
  });
});
