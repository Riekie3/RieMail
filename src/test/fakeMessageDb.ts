/** A stand-in for the database that holds only the threading headers of messages. */
export interface FakeHeaderRow {
  account_id: string;
  id: string;
  message_id_header: string | null;
  references_header: string | null;
  in_reply_to_header: string | null;
}

export function createFakeMessageDb() {
  const rows: FakeHeaderRow[] = [];
  return {
    rows,
    async select(_query: string, [accountId, id]: unknown[] = []) {
      return rows.filter((r) => r.account_id === accountId && r.id === id);
    },
    async execute(query: string, values: unknown[] = []) {
      if (query.startsWith("UPDATE messages")) {
        const [messageId, references, inReplyTo, accountId, id] = values as string[];
        for (const row of rows) {
          if (row.account_id !== accountId || row.id !== id) continue;
          row.message_id_header = messageId ?? null;
          row.references_header = references ?? null;
          row.in_reply_to_header = inReplyTo ?? null;
        }
      }
      return { rowsAffected: 1 };
    },
  };
}

/** The header lines of a message built by `buildRawEmail`, with folded lines joined. */
export function decodeHeaders(rawBase64Url: string): string[] {
  const raw = atob(rawBase64Url.replace(/-/g, "+").replace(/_/g, "/"));
  return raw.slice(0, raw.indexOf("\r\n\r\n")).replace(/\r\n[ \t]+/g, " ").split("\r\n");
}

export function headerValue(rawBase64Url: string, name: string): string | undefined {
  const prefix = `${name}: `;
  return decodeHeaders(rawBase64Url).find((l) => l.startsWith(prefix))?.slice(prefix.length);
}
