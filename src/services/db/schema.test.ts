// @vitest-environment node
import { runMigrations } from "./migrations";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

const db = createSqliteDatabase();
vi.mock("./connection", () => ({ getDb: vi.fn(async () => db) }));

// data_file.rs is tested against this copy of the schema. Refresh it with `vitest -u`.
it("matches the schema the Rust tests use", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await runMigrations();
  const rows = await db.select<{ sql: string }[]>(
    `SELECT sql FROM sqlite_master
     WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'messages_fts_%'
     ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, rowid`,
  );

  await expect(rows.map((r) => `${r.sql};\n`).join("")).toMatchFileSnapshot("../../../src-tauri/test-schema.sql");
});
