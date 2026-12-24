// @vitest-environment node
import { runMigrations } from "../db/migrations";
import { createSqliteDatabase } from "@/test/sqliteDatabase";
import { useAccountStore } from "@/stores/accountStore";
import {
  applyFiltersToMessages, messageMatchesFilter, runRuleOnInbox, type RuleMessage,
} from "./filterEngine";
import { notifyRuleMatches } from "../notifications/notificationManager";
import { playRuleSound } from "./ruleSounds";
import { ruleSourceFrom } from "./ruleText";
import { insertFilter } from "../db/filters";
import { createPopFolders } from "../pop3/popStore";
import type { ParsedMessage } from "../gmail/messageParser";

const db = createSqliteDatabase();
vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () => db),
  selectFirstBy: vi.fn(async (q: string, p: unknown[]) => (await db.select<unknown[]>(q, p))[0] ?? null),
  withTransaction: vi.fn(async (work: () => Promise<void>) => work()),
  boolToInt: (v: boolean) => (v ? 1 : 0),
}));
vi.mock("../notifications/notificationManager", () => ({ notifyRuleMatches: vi.fn() }));
vi.mock("./ruleSounds", () => ({ playRuleSound: vi.fn() }));
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn(() => null) }));

const ME = "me@example.com";

function message(extra: Partial<RuleMessage> = {}): RuleMessage {
  return {
    threadId: "t1", fromName: "Sam Lee", fromAddress: "sam@example.com", toAddresses: ME,
    ccAddresses: null, subject: "Access right", bodyText: "Please grant it", bodyHtml: null,
    hasAttachments: false, rawSize: 4096, date: new Date(2026, 5, 15, 12).getTime(), ...extra,
  };
}

describe("rule conditions", () => {
  const matches = (criteria: Parameters<typeof messageMatchesFilter>[1], extra: Partial<RuleMessage> = {}) =>
    messageMatchesFilter(message(extra), criteria, [ME]);

  it("accepts any of the alternatives separated by semicolons", () => {
    expect(matches({ subject: "invoice; access" })).toBe(true);
    expect(matches({ subject: "invoice; payment" })).toBe(false);
  });

  it("tells apart where the account's own address is", () => {
    const copied = { toAddresses: "other@example.com", ccAddresses: `Me <${ME}>` };
    expect(matches({ onlyToMe: true })).toBe(true);
    expect(matches({ onlyToMe: true }, copied)).toBe(false);
    expect(matches({ nameInTo: true }, copied)).toBe(false);
    expect(matches({ nameInCc: true }, copied)).toBe(true);
    expect(matches({ nameInToOrCc: true }, copied)).toBe(true);
    expect(matches({ nameNotInTo: true }, copied)).toBe(true);
    expect(matches({ sentTo: "me@" }, copied)).toBe(true);
  });

  it("leaves alone a message that meets any exception", () => {
    expect(matches({ from: "sam", except: { subject: "urgent" } })).toBe(true);
    expect(matches({ from: "sam", except: { subject: "urgent", hasAttachment: true } }, { hasAttachments: true }))
      .toBe(false);
  });

  it("checks size, dates and invitations", () => {
    expect(matches({ largerThanKb: 3, smallerThanKb: 5 })).toBe(true);
    expect(matches({ largerThanKb: 4 })).toBe(false);
    expect(matches({ receivedAfter: "2026-06-15", receivedBefore: "2026-06-15" })).toBe(true);
    expect(matches({ receivedAfter: "2026-06-16" })).toBe(false);
    expect(matches({ invitation: true })).toBe(false);
    expect(matches({ invitation: true }, { attachments: [{ filename: "meet.ics", mimeType: "text/plain" }] }))
      .toBe(true);
  });

  it("offers the other people of the latest message received", () => {
    const source = ruleSourceFrom([
      { from_name: "Sam", from_address: "sam@example.com", to_addresses: `${ME}, ann@example.com`, cc_addresses: "bo@example.com", subject: "RE: Fw: Plan" },
      { from_name: "Me", from_address: ME, to_addresses: "sam@example.com", cc_addresses: null, subject: "Re: Plan" },
    ], ME);
    expect(source).toEqual({
      senderName: "Sam", senderAddress: "sam@example.com", subject: "Plan",
      recipients: ["ann@example.com", "bo@example.com"],
    });
  });
});

describe("rules on a POP account", () => {
  beforeAll(async () => {
    vi.stubGlobal("window", new EventTarget());
    await runMigrations();
  });
  beforeEach(async () => {
    vi.clearAllMocks();
    await db.execute("DELETE FROM accounts");
    await db.execute("INSERT INTO accounts (id, email, provider) VALUES ('acc', $1, 'pop3')", [ME]);
    useAccountStore.setState({
      accounts: [{ id: "acc", email: ME, displayName: null, avatarUrl: null, isActive: true, provider: "pop3" }],
    });
    await createPopFolders("acc");
    await db.execute(
      "INSERT INTO labels (id, account_id, name, type, imap_folder_path) VALUES ('work', 'acc', 'Work', 'user', 'local:work')",
    );
  });

  async function inboxMail(id: string, from: string, subject: string) {
    await db.execute("INSERT INTO threads (id, account_id, is_read) VALUES ($1, 'acc', 0)", [id]);
    await db.execute("INSERT INTO thread_labels (account_id, thread_id, label_id) VALUES ('acc', $1, 'INBOX')", [id]);
    await db.execute(
      `INSERT INTO messages (id, account_id, thread_id, from_address, to_addresses, subject, body_text, date)
       VALUES ($1, 'acc', $2, $3, $4, $5, 'quarterly figures', 1000)`,
      [`m-${id}`, id, from, ME, subject],
    );
  }

  const labelsOf = async (threadId: string) =>
    (await db.select<{ label_id: string }[]>("SELECT label_id FROM thread_labels WHERE thread_id = $1", [threadId]))
      .map((r) => r.label_id);

  it("moves the mail already in the Inbox when asked to run now", async () => {
    await inboxMail("a", "sam@example.com", "Report");
    await inboxMail("b", "sam@example.com", "Lunch");
    await inboxMail("c", "ann@example.com", "Report");

    const count = await runRuleOnInbox(
      "acc",
      { from: "sam@example.com", body: "figures", except: { subject: "lunch" } },
      { moveTo: "work", markRead: true },
    );

    expect(count).toBe(1);
    expect(await labelsOf("a")).toEqual(["work"]);
    expect(await labelsOf("b")).toEqual(["INBOX"]);
    expect(await labelsOf("c")).toEqual(["INBOX"]);
  });

  it("alerts, plays the sound and stops at a rule that says to", async () => {
    await inboxMail("a", "sam@example.com", "Report");
    await insertFilter({
      accountId: "acc", name: "From Sam", criteria: { from: "sam" },
      actions: { alert: true, sound: { name: "Ding" }, stop: true },
    });
    await insertFilter({ accountId: "acc", name: "Bin all", criteria: {}, actions: { trash: true } });
    await db.execute("UPDATE filter_rules SET sort_order = 1 WHERE name = 'Bin all'");

    await applyFiltersToMessages("acc", [message({ threadId: "a" }) as ParsedMessage]);

    expect(notifyRuleMatches).toHaveBeenCalledWith(
      [expect.objectContaining({ rule: "From Sam", threadId: "a" })], "acc",
    );
    expect(playRuleSound).toHaveBeenCalledWith({ name: "Ding" });
    expect(await labelsOf("a")).toEqual(["INBOX"]);
  });
});
