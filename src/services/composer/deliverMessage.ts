// Modified for RieMail by Rie Sources. See NOTICE.
/**
 * Send a written message once the undo delay is over, and keep it if that fails.
 *
 * The composer has closed by then. A message that is not sent has to be handed
 * back, or it is lost.
 */
import { sendEmail, createDraft, updateDraft } from "@/services/emailActions";
import { useComposerStore, type ComposerMessage } from "@/stores/composerStore";

/** Save the message as a draft too, so that it outlasts the app. Returns the draft's ID. */
async function saveAsDraft(
  accountId: string,
  raw: string,
  message: ComposerMessage,
): Promise<string | null> {
  const threadId = message.threadId ?? undefined;
  try {
    const result = message.draftId
      ? await updateDraft(accountId, message.draftId, raw, threadId)
      : await createDraft(accountId, raw, threadId, message.draftKey ?? undefined);
    const data = result.data as { draftId?: string } | undefined;
    return data?.draftId ?? message.draftId;
  } catch (err) {
    console.warn("Could not save the unsent message as a draft:", err);
    return message.draftId;
  }
}

/**
 * Returns true once the message is sent, or queued to be sent when back online.
 * Its draft is deleted only when it has actually gone out.
 */
async function deliverMessage(
  accountId: string,
  raw: string,
  message: ComposerMessage,
): Promise<boolean> {
  let error: string;
  try {
    const result = await sendEmail(
      accountId,
      raw,
      message.threadId ?? undefined,
      message.draftId ?? undefined,
      message.draftKey ?? undefined,
    );
    if (result.success) return true;
    error = result.error ?? "Unknown error";
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  console.error("Failed to send email:", error);
  const draftId = await saveAsDraft(accountId, raw, message);
  useComposerStore.getState().addUnsent({ accountId, error, message: { ...message, draftId } });
  return false;
}

/**
 * Send after `delayMs`, during which the user can undo. `onSent` runs only if the
 * message was sent or queued.
 */
export function sendAfterUndoDelay(
  accountId: string,
  raw: string,
  message: ComposerMessage,
  delayMs: number,
  onSent: () => Promise<void>,
): void {
  const timer = setTimeout(async () => {
    // Too late to undo from here on
    useComposerStore.getState().removePendingSend(timer);
    try {
      if (await deliverMessage(accountId, raw, message)) await onSent();
    } catch (err) {
      console.error("Failed to finish sending:", err);
    }
  }, delayMs);
  useComposerStore.getState().addPendingSend({ timer, accountId, message });
}
