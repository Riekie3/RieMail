// @vitest-environment node
import { runMigrations } from "./migrations";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

let db: ReturnType<typeof createSqliteDatabase>;
vi.mock("./connection", () => ({ getDb: vi.fn(async () => db) }));

async function columns(table: string): Promise<string[]> {
  const rows = await db.select<{ name: string }[]>(`SELECT name FROM pragma_table_info('${table}')`);
  return rows.map((r) => r.name);
}

describe("runMigrations", () => {
  beforeEach(() => {
    db = createSqliteDatabase();
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("restores a column that an upgrade recorded but never added", async () => {
    await runMigrations();
    await db.execute("ALTER TABLE labels DROP COLUMN imap_folder_path");
    await db.execute("ALTER TABLE accounts DROP COLUMN smtp_password");

    await runMigrations();

    expect(await columns("labels")).toContain("imap_folder_path");
    expect(await columns("accounts")).toContain("smtp_password");
  });
});
