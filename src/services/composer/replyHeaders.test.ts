import { describe, it, expect, vi, beforeEach } from "vitest";
import { createFakeMessageDb, type FakeHeaderRow } from "@/test/fakeMessageDb";
import { createMockGmailMessage } from "@/test/mocks";
import type { DbMessage } from "@/services/db/messages";
import { buildReplyHeaders, getReplyHeaders, findDraftParentId } from "./replyHeaders";

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getAccount: vi.fn(),
  getGmailClient: vi.fn(),
}));

vi.mock("@/services/db/connection", () => ({ getDb: mocks.getDb }));
vi.mock("@/services/db/accounts", () => ({ getAccount: mocks.getAccount }));
vi.mock("@/services/gmail/tokenManager", () => ({ getGmailClient: mocks.getGmailClient }));

let db: ReturnType<typeof createFakeMessageDb>;

function row(id: string, headers: Partial<FakeHeaderRow> = {}): FakeHeaderRow {
  return {
    account_id: "acc",
    id,
    message_id_header: null,
    references_header: null,
    in_reply_to_header: null,
    ...headers,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeMessageDb();
  mocks.getDb.mockResolvedValue(db);
  mocks.getAccount.mockResolvedValue({ id: "acc", provider: "imap" });
});

describe("buildReplyHeaders", () => {
  it("adds brackets to IDs stored without them by IMAP sync", () => {
    expect(
      buildReplyHeaders(row("m", { message_id_header: "c@x", references_header: "a@x b@x" })),
    ).toEqual({ inReplyTo: "<c@x>", references: "<a@x> <b@x> <c@x>" });
  });

  it("does not double the brackets of IDs stored with them", () => {
    expect(
      buildReplyHeaders(
        row("m", { message_id_header: "<c@x>", references_header: "<a@x>\r\n <b@x>" }),
      ),
    ).toEqual({ inReplyTo: "<c@x>", references: "<a@x> <b@x> <c@x>" });
  });

  it("starts the references with the parent when it has none", () => {
    expect(buildReplyHeaders(row("m", { message_id_header: "c@x" }))).toEqual({
      inReplyTo: "<c@x>",
      references: "<c@x>",
    });
  });

  it("uses the parent's In-Reply-To when it has no references", () => {
    expect(
      buildReplyHeaders(row("m", { message_id_header: "c@x", in_reply_to_header: "b@x" })),
    ).toEqual({ inReplyTo: "<c@x>", references: "<b@x> <c@x>" });
  });

  it("lists each ID once", () => {
    expect(
      buildReplyHeaders(row("m", { message_id_header: "b@x", references_header: "a@x a@x b@x" })),
    ).toEqual({ inReplyTo: "<b@x>", references: "<a@x> <b@x>" });
  });

  it("sends no In-Reply-To when the parent has no Message-ID", () => {
    expect(buildReplyHeaders(row("m"))).toEqual({});
    expect(buildReplyHeaders(row("m", { references_header: "a@x" }))).toEqual({
      references: "<a@x>",
    });
  });

  it("drops values that would break the header", () => {
    expect(
      buildReplyHeaders(row("m", { message_id_header: "<a@x\r\nBcc: spy@evil.test>" })),
    ).toEqual({});
  });
});

describe("getReplyHeaders", () => {
  it("looks the parent up by its local ID", async () => {
    db.rows.push(row("imap-acc-INBOX-42", { message_id_header: "c@x" }));

    await expect(getReplyHeaders("acc", "imap-acc-INBOX-42")).resolves.toEqual({
      inReplyTo: "<c@x>",
      references: "<c@x>",
    });
  });

  it("returns nothing for a new message or an unknown parent", async () => {
    await expect(getReplyHeaders("acc", null)).resolves.toEqual({});
    await expect(getReplyHeaders("acc", "gone")).resolves.toEqual({});
  });

  it("fetches and keeps the headers of Gmail mail synced without them", async () => {
    db.rows.push(row("18c1"));
    mocks.getAccount.mockResolvedValue({ id: "acc", provider: "gmail_api" });
    const message = createMockGmailMessage({ id: "18c1" });
    message.payload.headers.push(
      { name: "Message-Id", value: "<c@mail.gmail.com>" },
      { name: "References", value: "<a@x> <b@x>" },
    );
    const getMessage = vi.fn().mockResolvedValue(message);
    mocks.getGmailClient.mockResolvedValue({ getMessage });

    const expected = {
      inReplyTo: "<c@mail.gmail.com>",
      references: "<a@x> <b@x> <c@mail.gmail.com>",
    };
    await expect(getReplyHeaders("acc", "18c1")).resolves.toEqual(expected);
    await expect(getReplyHeaders("acc", "18c1")).resolves.toEqual(expected);
    expect(getMessage).toHaveBeenCalledTimes(1);
  });

  it("does not ask Gmail about IMAP mail", async () => {
    db.rows.push(row("imap-acc-INBOX-1"));

    await expect(getReplyHeaders("acc", "imap-acc-INBOX-1")).resolves.toEqual({});
    expect(mocks.getGmailClient).not.toHaveBeenCalled();
  });

  it("never stops a message from being sent", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    db.rows.push(row("18c1"));
    mocks.getAccount.mockResolvedValue({ id: "acc", provider: "gmail_api" });
    mocks.getGmailClient.mockRejectedValue(new Error("offline"));

    await expect(getReplyHeaders("acc", "18c1")).resolves.toEqual({});
  });
});

describe("findDraftParentId", () => {
  const thread = () => db.rows as unknown as DbMessage[];

  it("finds the message a saved draft replies to", async () => {
    db.rows.push(
      row("p1", { message_id_header: "a@x" }),
      row("p2", { message_id_header: "b@x" }),
      row("d", { message_id_header: "<d@x>", in_reply_to_header: "<a@x>" }),
    );

    await expect(findDraftParentId("acc", "d", thread())).resolves.toBe("p1");
  });

  it("falls back to the last reference", async () => {
    db.rows.push(
      row("p1", { message_id_header: "a@x" }),
      row("p2", { message_id_header: "b@x" }),
      row("d", { references_header: "<a@x> <b@x>", message_id_header: "d@x" }),
    );

    await expect(findDraftParentId("acc", "d", thread())).resolves.toBe("p2");
  });

  it("returns null for a draft that is not a reply", async () => {
    db.rows.push(row("p1", { message_id_header: "a@x" }), row("d", { message_id_header: "d@x" }));

    await expect(findDraftParentId("acc", "d", thread())).resolves.toBeNull();
  });
});
