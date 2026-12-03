/**
 * Send a message from the composer, and keep it if that fails.
 *
 * By the time the send runs, after the undo delay, the composer has closed. A
 * message that cannot be sent has to be handed back, or it is lost.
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
      : await createDraft(accountId, raw, threadId);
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
export async function deliverMessage(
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
    );
    if (result.success) return true;
    error = result.error ?? "Unknown error";
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  console.error("Failed to send email:", error);
  const draftId = await saveAsDraft(accountId, raw, message);
  useComposerStore.getState().addFailedSend({ accountId, error, message: { ...message, draftId } });
  return false;
}
