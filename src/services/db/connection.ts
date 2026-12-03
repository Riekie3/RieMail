// Modified for RieMail by Rie Sources. See NOTICE.
import Database from "@tauri-apps/plugin-sql";

let db: Database | null = null;

export async function getDb(): Promise<Database> {
  if (!db) {
    // The Rust side opens this database with a single connection (see db.rs).
    // `load` would replace it with a multi-connection pool.
    db = Database.get("sqlite:riemail.db");
  }
  return db;
}

/**
 * Build a dynamic SQL UPDATE statement from a set of field updates.
 * Returns null if no fields to update.
 */
export function buildDynamicUpdate(
  table: string,
  idColumn: string,
  id: unknown,
  fields: [string, unknown][],
): { sql: string; params: unknown[] } | null {
  if (fields.length === 0) return null;

  const sets: string[] = [];
  const params: unknown[] = [];
  let idx = 1;

  for (const [column, value] of fields) {
    sets.push(`${column} = $${idx++}`);
    params.push(value);
  }

  params.push(id);
  return {
    sql: `UPDATE ${table} SET ${sets.join(", ")} WHERE ${idColumn} = $${idx}`,
    params,
  };
}

/**
 * Simple async mutex to prevent concurrent SQLite transactions.
 * SQLite only supports one writer at a time; overlapping BEGIN/COMMIT/ROLLBACK
 * on the same connection causes "cannot start a transaction within a transaction"
 * or "database is locked" errors.
 */
let txQueue: Promise<void> = Promise.resolve();

const BEGIN_ATTEMPTS = 20;
const BEGIN_RETRY_MS = 250;

/**
 * Start a transaction. The queue above only covers this window, and all windows
 * share one connection, so wait if another window's transaction is still open.
 */
async function beginTransaction(database: Database): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await database.execute("BEGIN TRANSACTION", []);
      return;
    } catch (err) {
      if (attempt >= BEGIN_ATTEMPTS || !String(err).includes("within a transaction")) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, BEGIN_RETRY_MS));
    }
  }
}

export async function withTransaction(fn: (db: Database) => Promise<void>): Promise<void> {
  // Queue this transaction behind any currently-running one.
  // This serialises all transactions without blocking non-transactional reads.
  const prev = txQueue;
  let resolve!: () => void;
  txQueue = new Promise<void>((r) => {
    resolve = r;
  });

  try {
    await prev; // wait for previous transaction to finish
  } catch {
    // previous transaction errored — that's fine, we can still proceed
  }

  const database = await getDb();
  try {
    await beginTransaction(database);
    try {
      await fn(database);
      await database.execute("COMMIT", []);
    } catch (err) {
      // SQLite may auto-rollback on certain errors — guard against
      // "cannot rollback - no transaction is active"
      try {
        await database.execute("ROLLBACK", []);
      } catch {
        // ROLLBACK failed (already rolled back) — safe to ignore
      }
      throw err;
    }
  } finally {
    resolve(); // always unblock the next queued transaction
  }
}

/**
 * Execute a SELECT query and return the first result or null.
 */
export async function selectFirstBy<T>(
  query: string,
  params: unknown[] = [],
): Promise<T | null> {
  const db = await getDb();
  const rows = await db.select<T[]>(query, params);
  return rows[0] ?? null;
}

/**
 * Execute a COUNT(*) query and return whether any rows exist.
 */
export async function existsBy(
  query: string,
  params: unknown[] = [],
): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select<{ count: number }[]>(query, params);
  return (rows[0]?.count ?? 0) > 0;
}

/**
 * Convert a boolean to SQLite integer (0 or 1).
 */
export function boolToInt(value: boolean | undefined | null): number {
  return value ? 1 : 0;
}
