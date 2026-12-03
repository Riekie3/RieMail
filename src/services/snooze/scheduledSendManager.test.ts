import { describe, it, expect, vi, beforeEach } from "vitest";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import type { DbScheduledEmail } from "@/services/db/scheduledEmails";
import { startScheduledSendChecker } from "./scheduledSendManager";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getPendingScheduledEmails: vi.fn(),
  updateScheduledEmailStatus: vi.fn(),
  getAccount: vi.fn(),
  getEmailProvider: vi.fn(),
  sendMessage: vi.fn(),
  check: { run: async () => {} },
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/db/scheduledEmails", () => ({
  getPendingScheduledEmails: mocks.getPendingScheduledEmails,
  updateScheduledEmailStatus: mocks.updateScheduledEmailStatus,
}));
vi.mock("@/services/db/accounts", () => ({ getAccount: mocks.getAccount }));
vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: mocks.getEmailProvider,
}));
// An IMAP account has no Gmail tokens, so asking for a Gmail client fails
vi.mock("@/services/gmail/tokenManager", () => ({
  getGmailClient: vi.fn().mockRejectedValue(new Error("No tokens found for account acc")),
}));
vi.mock("@/services/backgroundCheckers", () => ({
  createBackgroundChecker: (_name: string, check: () => Promise<void>) => {
    mocks.check.run = check;
    return { start: () => {}, stop: () => {} };
  },
}));

function scheduled(overrides: Partial<DbScheduledEmail> = {}): DbScheduledEmail {
  return {
    id: "s1",
    account_id: "acc",
    from_email: null,
    to_addresses: "you@example.com",
    cc_addresses: null,
    bcc_addresses: null,
    subject: "Re: Hello",
    body_html: "<p>Hi</p>",
    reply_to_message_id: null,
    in_reply_to_header: null,
    references_header: null,
    thread_id: "thread-1",
    scheduled_at: 0,
    signature_id: null,
    attachment_paths: null,
    status: "pending",
    created_at: 0,
    ...overrides,
  };
}

async function run(email: DbScheduledEmail) {
  mocks.getPendingScheduledEmails.mockResolvedValue([email]);
  expect(startScheduledSendChecker).toBeDefined();
  await mocks.check.run();
}

const sentRaw = () => mocks.sendMessage.mock.calls[0]![0] as string;
const statuses = () => mocks.updateScheduledEmailStatus.mock.calls.map((c) => c[1]);

let db: ReturnType<typeof createFakeMessageDb>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  db = createFakeMessageDb();
  mocks.getDb.mockResolvedValue(db);
  mocks.getAccount.mockResolvedValue({ id: "acc", email: "me@example.com", provider: "imap" });
  mocks.sendMessage.mockResolvedValue({ id: "sent-1" });
  mocks.getEmailProvider.mockResolvedValue({ sendMessage: mocks.sendMessage });
});

describe("scheduled send", () => {
  it("sends an IMAP account's mail through its email provider", async () => {
    await run(scheduled());

    expect(mocks.getEmailProvider).toHaveBeenCalledWith("acc");
    expect(mocks.sendMessage).toHaveBeenCalledWith(expect.any(String), "thread-1");
    expect(statuses()).toEqual(["sending", "sent"]);
  });

  it("sends from the alias chosen in the composer", async () => {
    await run(scheduled({ from_email: "alias@example.org" }));

    expect(headerValue(sentRaw(), "From")).toBe("alias@example.org");
  });

  it("sends from the account address when no sender was saved", async () => {
    await run(scheduled());

    expect(headerValue(sentRaw(), "From")).toBe("me@example.com");
  });
});

describe("scheduled send reply headers", () => {
  it("uses the headers saved at scheduling time after the parent has moved", async () => {
    // No row for the old local ID: the message now has another one
    await run(
      scheduled({
        reply_to_message_id: "imap-acc-INBOX-42",
        in_reply_to_header: "<parent@example.com>",
        references_header: "<root@example.com> <parent@example.com>",
      }),
    );

    expect(headerValue(sentRaw(), "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(sentRaw(), "References")).toBe("<root@example.com> <parent@example.com>");
  });

  it("looks the parent up when no headers were saved", async () => {
    db.rows.push({
      account_id: "acc",
      id: "imap-acc-INBOX-42",
      message_id_header: "<parent@example.com>",
      references_header: null,
      in_reply_to_header: null,
    });

    await run(scheduled({ reply_to_message_id: "imap-acc-INBOX-42" }));

    expect(headerValue(sentRaw(), "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(sentRaw(), "References")).toBe("<parent@example.com>");
  });
});

// Errors as the Rust SMTP command reports them: a string, not an Error
describe("scheduled send failures", () => {
  it.each([
    "SMTP send error: Connection error: No such host is known. (os error 11001)",
    "SMTP send error: network error: An existing connection was forcibly closed. (os error 10054)",
    "SMTP send error: transient error (451): Local error in processing",
  ])("tries again later after: %s", async (error) => {
    mocks.sendMessage.mockRejectedValue(error);

    await run(scheduled());

    expect(statuses()).toEqual(["sending", "pending"]);
  });

  it.each([
    "SMTP send error: permanent error (550): Mailbox unavailable",
    "SMTP send error: permanent error (554): Rejected due to network policy",
    "SMTP send error: permanent error (535): Authentication failed",
  ])("gives up after: %s", async (error) => {
    mocks.sendMessage.mockRejectedValue(error);

    await run(scheduled());

    expect(statuses()).toEqual(["sending", "failed"]);
  });

  it("tries again later after a Gmail server error", async () => {
    mocks.sendMessage.mockRejectedValue(new Error("Gmail API error: 503 Service Unavailable"));

    await run(scheduled());

    expect(statuses()).toEqual(["sending", "pending"]);
  });
});
