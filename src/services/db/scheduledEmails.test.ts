// @vitest-environment node
import { describe, it, expect, vi } from "vitest";
import { createSqliteDatabase } from "@/test/sqliteDatabase";
import { runMigrations } from "./migrations";
import { getPendingScheduledEmails, insertScheduledEmail } from "./scheduledEmails";

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));

vi.mock("./connection", () => ({ getDb: mocks.getDb }));

describe("scheduled emails", () => {
  it("keeps the sender and reply headers until the send time", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const db = createSqliteDatabase();
    mocks.getDb.mockResolvedValue(db);
    await runMigrations();
    await db.execute(
      "INSERT INTO accounts (id, email, provider) VALUES ('acc', 'me@example.com', 'imap')",
    );

    await insertScheduledEmail({
      accountId: "acc",
      fromEmail: "alias@example.org",
      toAddresses: "you@example.com",
      ccAddresses: null,
      bccAddresses: null,
      subject: "Re: Hello",
      bodyHtml: "<p>Hi</p>",
      replyToMessageId: "imap-acc-INBOX-42",
      inReplyToHeader: "<parent@example.com>",
      referencesHeader: "<root@example.com> <parent@example.com>",
      threadId: "thread-1",
      scheduledAt: 1,
      signatureId: null,
    });

    const [saved] = await getPendingScheduledEmails();
    expect(saved).toMatchObject({
      from_email: "alias@example.org",
      in_reply_to_header: "<parent@example.com>",
      references_header: "<root@example.com> <parent@example.com>",
    });
  });
});
