// Modified for RieMail by Rie Sources. See NOTICE.
import { create } from "zustand";
import { getLabelsForAccount, deleteLabel as dbDeleteLabel, updateLabelSortOrder } from "@/services/db/labels";
import { upsertLabel } from "@/services/db/labels";
import { getGmailClient } from "@/services/gmail/tokenManager";
import { getDb } from "@/services/db/connection";
import { LOCAL_FOLDER_PREFIX } from "@/services/pop3/popStore";
import { useAccountStore } from "@/stores/accountStore";

export interface Label {
  id: string;
  accountId: string;
  name: string;
  type: string;
  colorBg: string | null;
  colorFg: string | null;
  sortOrder: number;
}

// System labels that are already shown as nav items in the sidebar
const SYSTEM_LABEL_IDS = new Set([
  "INBOX",
  "SENT",
  "DRAFT",
  "TRASH",
  "SPAM",
  "STARRED",
  "UNREAD",
  "IMPORTANT",
  "SNOOZED",
  "CHAT",
]);

const CATEGORY_PREFIX = "CATEGORY_";

export function isSystemLabel(id: string): boolean {
  return SYSTEM_LABEL_IDS.has(id) || id.startsWith(CATEGORY_PREFIX);
}

interface LabelState {
  labels: Label[];
  isLoading: boolean;
  loadLabels: (accountId: string) => Promise<void>;
  clearLabels: () => void;
  /** Returns the new label's ID. */
  createLabel: (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => Promise<string>;
  updateLabel: (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => Promise<void>;
  deleteLabel: (accountId: string, labelId: string) => Promise<void>;
  reorderLabels: (accountId: string, labelIds: string[]) => Promise<void>;
}

/** A POP account's folders exist only on this PC. */
function isPop(accountId: string): boolean {
  return useAccountStore.getState().accounts.some((a) => a.id === accountId && a.provider === "pop3");
}

export const useLabelStore = create<LabelState>((set, get) => ({
  labels: [],
  isLoading: false,

  loadLabels: async (accountId: string) => {
    set({ isLoading: true });
    try {
      const dbLabels = await getLabelsForAccount(accountId);
      const labels: Label[] = dbLabels
        .filter((l) => !isSystemLabel(l.id))
        .map((l) => ({
          id: l.id,
          accountId: l.account_id,
          name: l.name,
          type: l.type,
          colorBg: l.color_bg,
          colorFg: l.color_fg,
          sortOrder: l.sort_order,
        }));
      set({ labels, isLoading: false });
    } catch (err) {
      console.error("Failed to load labels:", err);
      set({ isLoading: false });
    }
  },

  clearLabels: () => set({ labels: [], isLoading: false }),

  createLabel: async (accountId: string, name: string, color?: { textColor: string; backgroundColor: string }) => {
    if (isPop(accountId)) {
      const id = `folder-${crypto.randomUUID()}`;
      await upsertLabel({
        id,
        accountId,
        name,
        type: "user",
        colorBg: color?.backgroundColor,
        colorFg: color?.textColor,
        imapFolderPath: `${LOCAL_FOLDER_PREFIX}${id}`,
      });
      await get().loadLabels(accountId);
      return id;
    }
    const client = await getGmailClient(accountId);
    const gmailLabel = await client.createLabel(name, color);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
    return gmailLabel.id;
  },

  updateLabel: async (accountId: string, labelId: string, updates: { name?: string; color?: { textColor: string; backgroundColor: string } | null }) => {
    if (isPop(accountId)) {
      const current = get().labels.find((l) => l.id === labelId);
      const keep = updates.color === undefined;
      await upsertLabel({
        id: labelId,
        accountId,
        name: updates.name ?? current?.name ?? "Folder",
        type: "user",
        colorBg: keep ? current?.colorBg : updates.color?.backgroundColor,
        colorFg: keep ? current?.colorFg : updates.color?.textColor,
      });
      await get().loadLabels(accountId);
      return;
    }
    const client = await getGmailClient(accountId);
    const gmailLabel = await client.updateLabel(labelId, updates);
    await upsertLabel({
      id: gmailLabel.id,
      accountId,
      name: gmailLabel.name,
      type: gmailLabel.type,
      colorBg: gmailLabel.color?.backgroundColor ?? null,
      colorFg: gmailLabel.color?.textColor ?? null,
    });
    await get().loadLabels(accountId);
  },

  deleteLabel: async (accountId: string, labelId: string) => {
    if (isPop(accountId)) {
      // The folder's mail goes back to the Inbox rather than out of sight
      const db = await getDb();
      await db.execute(
        `INSERT OR IGNORE INTO thread_labels (account_id, thread_id, label_id)
         SELECT account_id, thread_id, 'INBOX' FROM thread_labels WHERE account_id = $1 AND label_id = $2`,
        [accountId, labelId],
      );
      await db.execute("DELETE FROM thread_labels WHERE account_id = $1 AND label_id = $2", [accountId, labelId]);
      await dbDeleteLabel(accountId, labelId);
      await get().loadLabels(accountId);
      return;
    }
    const client = await getGmailClient(accountId);
    await client.deleteLabel(labelId);
    await dbDeleteLabel(accountId, labelId);
    await get().loadLabels(accountId);
  },

  reorderLabels: async (accountId: string, labelIds: string[]) => {
    const labelOrders = labelIds.map((id, index) => ({ id, sortOrder: index }));
    await updateLabelSortOrder(accountId, labelOrders);
    await get().loadLabels(accountId);
  },
}));
