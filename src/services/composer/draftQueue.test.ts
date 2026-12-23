// @vitest-environment node
/** Drafts saved while offline, against the real queue. */
import { runMigrations } from "@/services/db/migrations";
import { compactQueue } from "@/services/db/pendingOperations";
import { createDraft, updateDraft, sendEmail, executeQueuedAction, forgetQueuedDraft } from "@/services/emailActions";
import { useUIStore } from "@/stores/uiStore";
import { useComposerStore } from "@/stores/composerStore";
import { createSqliteDatabase } from "@/test/sqliteDatabase";

let db: ReturnType<typeof createSqliteDatabase>;
vi.mock("@/services/db/connection", () => ({ getDb: vi.fn(async () => db) }));

const provider = vi.hoisted(() => ({
  createDraft: vi.fn(async () => ({ draftId: "server-draft" })),
  deleteDraft: vi.fn(),
  sendMessage: vi.fn(async () => ({ id: "sent" })),
}));
// The router needs a browser page, which this test has none of
vi.mock("@/router/navigate", () => ({ navigateToThread: vi.fn(), getSelectedThreadId: vi.fn() }));
vi.mock("@/services/email/providerFactory", () => ({ getEmailProvider: vi.fn(async () => provider) }));

interface Queued {
  operation_type: string;
  params: string;
}

async function queued(): Promise<Queued[]> {
  return db.select<Queued[]>("SELECT operation_type, params FROM pending_operations ORDER BY rowid");
}

/** Run the queue the way the queue processor does: every waiting operation, in order. */
async function flush(): Promise<void> {
  useUIStore.setState({ isOnline: true });
  for (const op of await queued()) {
    await executeQueuedAction("acc-1", op.operation_type, JSON.parse(op.params));
  }
}

describe("drafts saved offline", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.stubGlobal("window", new EventTarget());
    vi.spyOn(console, "log").mockImplementation(() => {});
    db = createSqliteDatabase();
    await runMigrations();
    await db.execute("INSERT INTO accounts (id, email) VALUES ('acc-1', 'me@example.com')");
    useUIStore.setState({ isOnline: false });
    useComposerStore.setState({ draftId: null, draftKey: "key-1" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("queues one new draft however often it is saved", async () => {
    await createDraft("acc-1", "first", undefined, "key-1");
    await createDraft("acc-1", "second", undefined, "key-1");

    const ops = await queued();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.params).toContain("second");
  });

  it("keeps only the latest queued update of a draft", async () => {
    await updateDraft("acc-1", "d-1", "first");
    await updateDraft("acc-1", "d-1", "second");

    await compactQueue();

    const ops = await queued();
    expect(ops).toHaveLength(1);
    expect(ops[0]!.params).toContain("second");
  });

  it("gives the composer the ID of the draft once it is on the server", async () => {
    await createDraft("acc-1", "text", undefined, "key-1");

    await flush();

    expect(useComposerStore.getState().draftId).toBe("server-draft");
  });

  it("removes the draft of a message that was queued to be sent", async () => {
    await createDraft("acc-1", "text", undefined, "key-1");
    await sendEmail("acc-1", "text", undefined, undefined, "key-1");

    await flush();

    expect(provider.deleteDraft).toHaveBeenCalledWith("server-draft");
  });

  it("does not create the queued draft of a message that has gone out", async () => {
    await createDraft("acc-1", "text", undefined, "key-2");
    useUIStore.setState({ isOnline: true });

    await sendEmail("acc-1", "text", undefined, undefined, "key-2");

    expect(await queued()).toHaveLength(0);
  });

  it("drops the queued draft of a discarded message", async () => {
    await createDraft("acc-1", "text", undefined, "key-3");

    await forgetQueuedDraft("acc-1", "key-3");

    expect(await queued()).toHaveLength(0);
  });
});
