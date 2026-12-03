// Modified for RieMail by Rie Sources. See NOTICE.
import { getReplyHeaders, type ReplyHeaders } from "../composer/replyHeaders";
import {
  getPendingScheduledEmails,
  updateScheduledEmailStatus,
  type DbScheduledEmail,
} from "../db/scheduledEmails";
import { getEmailProvider } from "../email/providerFactory";
import { buildRawEmail, type EmailAttachment } from "@/utils/emailBuilder";
import { getAccount } from "../db/accounts";
import { createBackgroundChecker } from "../backgroundCheckers";

/** The headers saved when the email was scheduled, else those of the parent by its local ID. */
async function replyHeadersFor(email: DbScheduledEmail): Promise<ReplyHeaders> {
  if (email.in_reply_to_header || email.references_header) {
    return {
      inReplyTo: email.in_reply_to_header ?? undefined,
      references: email.references_header ?? undefined,
    };
  }
  return getReplyHeaders(email.account_id, email.reply_to_message_id);
}

/** Whether a failed send is worth trying again later. */
function isTransientError(message: string): boolean {
  const lower = message.toLowerCase();
  // An SMTP 5xx reply is final, unlike an HTTP 5xx status
  if (lower.includes("permanent error (")) return false;
  return (
    /\b5\d{2}\b/.test(message) ||
    ["transient error (", "connection error", "network", "timeout", "econnrefused"].some(
      (pattern) => lower.includes(pattern),
    )
  );
}

/**
 * Check for scheduled emails that are ready to be sent.
 */
async function checkScheduledEmails(): Promise<void> {
  const pending = await getPendingScheduledEmails();

  for (const email of pending) {
    try {
      const account = await getAccount(email.account_id);
      if (!account) {
        await updateScheduledEmailStatus(email.id, "failed");
        continue;
      }

      // Mark as "sending" BEFORE attempting send to prevent duplicate sends
      await updateScheduledEmailStatus(email.id, "sending");

      const provider = await getEmailProvider(email.account_id);

      // Parse attachments from JSON if present
      let attachments: EmailAttachment[] | undefined;
      if (email.attachment_paths) {
        try {
          attachments = JSON.parse(email.attachment_paths) as EmailAttachment[];
        } catch {
          console.warn(`Failed to parse attachment_paths for scheduled email ${email.id}`);
        }
      }

      const raw = buildRawEmail({
        from: email.from_email ?? account.email,
        to: email.to_addresses.split(",").map((a) => a.trim()),
        cc: email.cc_addresses
          ? email.cc_addresses.split(",").map((a) => a.trim())
          : undefined,
        bcc: email.bcc_addresses
          ? email.bcc_addresses.split(",").map((a) => a.trim())
          : undefined,
        subject: email.subject ?? "",
        htmlBody: email.body_html,
        ...(await replyHeadersFor(email)),
        threadId: email.thread_id ?? undefined,
        attachments,
      });

      await provider.sendMessage(raw, email.thread_id ?? undefined);
      await updateScheduledEmailStatus(email.id, "sent");
    } catch (err) {
      console.error(`Failed to send scheduled email ${email.id}:`, err);
      // Tauri commands reject with a plain string
      const message = err instanceof Error ? err.message : String(err);
      // Revert to pending for transient errors (allows retry), mark failed for permanent
      await updateScheduledEmailStatus(email.id, isTransientError(message) ? "pending" : "failed");
    }
  }
}

const scheduledSendChecker = createBackgroundChecker("ScheduledSend", checkScheduledEmails);
export const startScheduledSendChecker = scheduledSendChecker.start;
export const stopScheduledSendChecker = scheduledSendChecker.stop;
