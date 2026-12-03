/**
 * A real SQLite database for tests, shaped like the tauri-plugin-sql `Database`.
 * Needs the Node test environment (`// @vitest-environment node`).
 */
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function createSqliteDatabase() {
  const sqlite = new DatabaseSync(":memory:");

  // Bind `$1`-style parameters by name, passing only those the query uses.
  function bind(query: string, values: unknown[]) {
    const bound: Record<string, SQLInputValue> = {};
    for (const [placeholder, index] of query.matchAll(/\$(\d+)/g)) {
      bound[placeholder] = (values[Number(index) - 1] ?? null) as SQLInputValue;
    }
    return bound;
  }

  return {
    async execute(query: string, values: unknown[] = []) {
      const result = sqlite.prepare(query).run(bind(query, values));
      return { rowsAffected: Number(result.changes), lastInsertId: Number(result.lastInsertRowid) };
    },
    async select<T>(query: string, values: unknown[] = []): Promise<T> {
      return sqlite.prepare(query).all(bind(query, values)) as T;
    },
  };
}
