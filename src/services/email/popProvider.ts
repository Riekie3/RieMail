/**
 * A POP account: mail is downloaded once, then everything done to it happens on
 * this PC. Only sending talks to a server, over SMTP.
 */
import { invoke } from "@tauri-apps/api/core";
import { ImapSmtpProvider } from "./imapSmtpProvider";
import type { SyncResult } from "./types";
import { requestServerDelete, syncPopAccount } from "../pop3/popSync";
import { storeLocalMessage } from "../pop3/popStore";
import { dataFileOfAccount } from "../dataFiles";
import { buildImapConfig } from "../imap/imapConfigBuilder";
import { smtpSendEmail, type ImapMessage } from "../imap/tauriCommands";
import { getAccount } from "../db/accounts";
import { deleteMessage, findMessageRefs, getMessageRefsForThread } from "../db/messages";
import { deleteThread, getThreadLabelIds, setThreadLabels } from "../db/threads";

const DRAFT_PREFIX = "pop-draft-";

export class PopProvider extends ImapSmtpProvider {
  override readonly type = "pop3" as const;

  override async initialSync(): Promise<SyncResult> {
    await syncPopAccount(this.accountId);
    return { messages: [] };
  }

  override async deltaSync(): Promise<SyncResult> {
    return this.initialSync();
  }

  // The mail is here, and emailActions has already changed it here
  override async archive(): Promise<void> {}
  override async trash(): Promise<void> {}
  override async markRead(): Promise<void> {}
  override async star(): Promise<void> {}
  override async spam(): Promise<void> {}
  override async moveToFolder(): Promise<void> {}
  override async addLabel(): Promise<void> {}
  override async removeLabel(): Promise<void> {}

  // Removed from the server at the next check, if the account asks for that
  override async permanentDelete(_threadId: string, messageIds: string[]): Promise<void> {
    await requestServerDelete(this.accountId, messageIds);
  }

  override async fetchAttachment(messageId: string, partId: string): Promise<{ data: string; size: number }> {
    const data = await invoke<string>("pop3_attachment", {
      dataFile: await this.dataFilePath(),
      accountId: this.accountId,
      messageId,
      partId,
    });
    return { data, size: data.length };
  }

  override async fetchRawMessage(messageId: string): Promise<string> {
    const raw = await invoke<string>("data_file_read_raw", {
      path: await this.dataFilePath(),
      accountId: this.accountId,
      messageId,
    });
    const binary = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  }

  override async sendMessage(rawBase64Url: string, threadId?: string): Promise<{ id: string }> {
    const result = await smtpSendEmail(await this.getSmtpConfig(), rawBase64Url);
    if (!result.success) throw new Error(`SMTP send failed: ${result.message}`);

    const id = `pop-sent-${this.accountId}-${crypto.randomUUID()}`;
    try {
      await this.store(id, rawBase64Url, "SENT", threadId);
    } catch (err) {
      // Sent all the same: reporting a failure would get it sent twice
      console.error("[pop3] Sent, but could not keep a copy:", err);
    }
    return { id };
  }

  override async createDraft(rawBase64Url: string, threadId?: string): Promise<{ draftId: string }> {
    const draftId = `${DRAFT_PREFIX}${crypto.randomUUID()}`;
    await this.store(draftId, rawBase64Url, "DRAFT", threadId);
    return { draftId };
  }

  override async updateDraft(draftId: string, rawBase64Url: string, threadId?: string): Promise<{ draftId: string }> {
    await this.store(draftId, rawBase64Url, "DRAFT", threadId);
    return { draftId };
  }

  override async deleteDraft(draftId: string): Promise<void> {
    const [row] = await findMessageRefs(this.accountId, [draftId], []);
    if (!row) return;
    await deleteMessage(this.accountId, draftId);

    const left = await getMessageRefsForThread(this.accountId, row.thread_id);
    if (left.length === 0) {
      await deleteThread(this.accountId, row.thread_id);
    } else if (!left.some((m) => m.id.startsWith(DRAFT_PREFIX))) {
      const labels = await getThreadLabelIds(this.accountId, row.thread_id);
      await setThreadLabels(this.accountId, row.thread_id, labels.filter((l) => l !== "DRAFT"));
    }
  }

  override async testConnection(): Promise<{ success: boolean; message: string }> {
    try {
      const account = await getAccount(this.accountId);
      if (!account) throw new Error("Account not found");
      const message = await invoke<string>("pop3_test_connection", { config: buildImapConfig(account) });
      return { success: true, message };
    } catch (err) {
      return { success: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  private async dataFilePath(): Promise<string> {
    const file = await dataFileOfAccount(this.accountId);
    if (!file) throw new Error("This account has no data file");
    return file.path;
  }

  private async store(id: string, raw: string, folder: "SENT" | "DRAFT", threadId?: string): Promise<void> {
    const file = await dataFileOfAccount(this.accountId);
    const message = await invoke<ImapMessage>("pop3_store", {
      dataFile: file?.path ?? null,
      accountId: this.accountId,
      id,
      raw,
    });
    await storeLocalMessage(this.accountId, { id, message, folder, threadId });
  }
}
