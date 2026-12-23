// Modified for RieMail by Rie Sources. See NOTICE.
import { useComposerStore } from "@/stores/composerStore";
import { getReplyHeaders } from "./replyHeaders";
import { createDraft as createDraftAction, updateDraft as updateDraftAction } from "@/services/emailActions";
import { buildRawEmail } from "@/utils/emailBuilder";
import { useAccountStore } from "@/stores/accountStore";

interface AutoSaveSession {
  accountId: string;
  unsubscribe: () => void;
  /** The message is being sent or discarded: start no more saves. */
  finishing?: boolean;
}

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let session: AutoSaveSession | null = null;
/** Settles when the save in progress, and any waiting behind it, are done. */
let saving: Promise<void> = Promise.resolve();

const DEBOUNCE_MS = 3000;

async function saveDraft(savingFor: AutoSaveSession): Promise<void> {
  // The message may have been sent, discarded or closed since this save was queued
  if (session !== savingFor || savingFor.finishing) return;

  const state = useComposerStore.getState();
  // The session holds the accountId, to avoid mismatch if user switches accounts during debounce
  const { accountId } = savingFor;
  if (!state.isOpen) return;

  const accounts = useAccountStore.getState().accounts;
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return;

  // Don't save empty drafts
  if (!state.bodyHtml && !state.subject && [state.to, state.cc, state.bcc].every((l) => l.length === 0)) {
    return;
  }

  state.setIsSaving(true);

  try {
    const replyHeaders = await getReplyHeaders(accountId, state.inReplyToMessageId);
    // The message may have been sent or discarded while the headers were read
    if (session !== savingFor || savingFor.finishing) return;

    const raw = buildRawEmail({
      from: state.fromEmail ?? account.email,
      to: state.to.length > 0 ? state.to : [""],
      cc: state.cc,
      bcc: state.bcc,
      subject: state.subject,
      htmlBody: state.bodyHtml,
      ...replyHeaders,
      threadId: state.threadId ?? undefined,
      attachments: state.attachments.length > 0
        ? state.attachments.map((a) => ({
            filename: a.filename,
            mimeType: a.mimeType,
            content: a.content,
          }))
        : undefined,
    });

    let { draftKey } = useComposerStore.getState();
    if (!state.draftId && !draftKey) {
      draftKey = crypto.randomUUID();
      state.setDraftKey(draftKey);
    }

    const result = state.draftId
      ? await updateDraftAction(accountId, state.draftId, raw, state.threadId ?? undefined)
      : await createDraftAction(accountId, raw, state.threadId ?? undefined, draftKey ?? undefined);

    // By now the composer may be closed, or hold another message
    if (session !== savingFor) return;

    // An update can return a new ID too
    if (result.data && typeof result.data === "object" && "draftId" in result.data) {
      state.setDraftId((result.data as { draftId: string }).draftId);
    }

    state.setLastSavedAt(Date.now());
  } catch (err) {
    console.error("Failed to auto-save draft:", err);
  } finally {
    state.setIsSaving(false);
  }
}

function scheduleSave(): void {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    const savingFor = session;
    if (!savingFor) return;
    // One at a time: a second save has to know the draft the first one created
    saving = saving.then(() => saveDraft(savingFor)).catch((err) => {
      console.error("Failed to auto-save draft:", err);
    });
  }, DEBOUNCE_MS);
}

/**
 * Start watching composerStore changes and auto-saving drafts.
 */
export function startAutoSave(accountId: string): void {
  stopAutoSave();

  // Subscribe to store changes — trigger debounced save on any field change
  const unsubscribe = useComposerStore.subscribe(
    (state, prevState) => {
      if (!state.isOpen) return;
      // Only save when content-relevant fields change
      if (
        state.bodyHtml !== prevState.bodyHtml ||
        state.subject !== prevState.subject ||
        state.to !== prevState.to ||
        state.cc !== prevState.cc ||
        state.bcc !== prevState.bcc ||
        state.attachments !== prevState.attachments ||
        // The first value is the composer picking its default, not an edit
        (prevState.fromEmail !== null && state.fromEmail !== prevState.fromEmail)
      ) {
        scheduleSave();
      }
    },
  );
  session = { accountId, unsubscribe };
}

/**
 * Wait until no save is in progress, so that the draft ID is the current one.
 */
export async function settleAutoSave(): Promise<void> {
  let current: Promise<void>;
  do {
    current = saving;
    await current;
  } while (current !== saving);
}

/**
 * Stop auto-saving before a message is sent or discarded. A save already under way
 * completes first and records its draft ID, so that the draft can be deleted.
 */
export async function finishAutoSave(): Promise<void> {
  const finishing = session;
  if (!finishing) return;
  finishing.finishing = true;
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  await settleAutoSave();
  if (session === finishing) stopAutoSave();
}

/**
 * Stop auto-saving and clean up.
 */
export function stopAutoSave(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  session?.unsubscribe();
  session = null;
}
