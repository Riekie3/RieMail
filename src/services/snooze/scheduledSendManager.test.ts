import { describe, it, expect, vi, beforeEach } from "vitest";
import { createFakeMessageDb, headerValue } from "@/test/fakeMessageDb";
import { startScheduledSendChecker } from "./scheduledSendManager";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getPendingScheduledEmails: vi.fn(),
  sendMessage: vi.fn(),
  check: { run: async () => {} },
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/db/scheduledEmails", () => ({
  getPendingScheduledEmails: mocks.getPendingScheduledEmails,
  updateScheduledEmailStatus: vi.fn(),
}));
vi.mock("@/services/db/accounts", () => ({
  getAccount: vi.fn().mockResolvedValue({ id: "acc", email: "me@example.com", provider: "gmail_api" }),
}));
vi.mock("@/services/gmail/tokenManager", () => ({
  getGmailClient: vi.fn().mockResolvedValue({ sendMessage: mocks.sendMessage }),
}));
vi.mock("@/services/backgroundCheckers", () => ({
  createBackgroundChecker: (_name: string, check: () => Promise<void>) => {
    mocks.check.run = check;
    return { start: () => {}, stop: () => {} };
  },
}));

describe("scheduled send reply headers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const db = createFakeMessageDb();
    db.rows.push({
      account_id: "acc",
      id: "18c1a2b3",
      message_id_header: "<parent@example.com>",
      references_header: null,
      in_reply_to_header: null,
    });
    mocks.getDb.mockResolvedValue(db);
  });

  it("sends the parent's Message-ID", async () => {
    mocks.getPendingScheduledEmails.mockResolvedValue([
      {
        id: "s1",
        account_id: "acc",
        to_addresses: "you@example.com",
        cc_addresses: null,
        bcc_addresses: null,
        subject: "Re: Hello",
        body_html: "<p>Hi</p>",
        reply_to_message_id: "18c1a2b3",
        thread_id: "thread-1",
        attachment_paths: null,
      },
    ]);
    expect(startScheduledSendChecker).toBeDefined();

    await mocks.check.run();

    const raw = mocks.sendMessage.mock.calls[0]![0] as string;
    expect(headerValue(raw, "In-Reply-To")).toBe("<parent@example.com>");
    expect(headerValue(raw, "References")).toBe("<parent@example.com>");
  });
});
