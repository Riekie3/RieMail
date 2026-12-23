// Modified for RieMail by Rie Sources. See NOTICE.
import { create } from "zustand";

export type ComposerMode = "new" | "reply" | "replyAll" | "forward";
export type ComposerViewMode = "modal" | "fullpage";

export interface ComposerAttachment {
  id: string;
  file: File;
  filename: string;
  mimeType: string;
  size: number;
  content: string; // base64
}

/** Everything needed to put a message back in the composer. */
export type ComposerMessage = Pick<
  ComposerState,
  | "mode"
  | "to"
  | "cc"
  | "bcc"
  | "subject"
  | "bodyHtml"
  | "threadId"
  | "inReplyToMessageId"
  | "draftId"
  | "draftKey"
  | "fromEmail"
  | "attachments"
  | "signatureHtml"
  | "signatureId"
>;

/** A message waiting out the undo delay. */
export interface PendingSend {
  timer: ReturnType<typeof setTimeout>;
  accountId: string;
  message: ComposerMessage;
}

/** A message that did not go out. */
export interface UnsentMessage {
  accountId: string;
  /** Why it could not be sent, or null if the user undid the send. */
  error: string | null;
  message: ComposerMessage;
}

export interface ComposerState {
  pendingSends: PendingSend[];
  /** Messages waiting for the user to reopen or discard them. */
  unsent: UnsentMessage[];
  /** The composer holds a reopened message, whose signature must be left as it was. */
  isRestored: boolean;
  /** Goes up with each message opened, also when the composer was already open. */
  openCount: number;
  isOpen: boolean;
  mode: ComposerMode;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyHtml: string;
  threadId: string | null;
  inReplyToMessageId: string | null;
  showCcBcc: boolean;
  draftId: string | null;
  /** Names the message being written while its draft has no ID yet (offline). */
  draftKey: string | null;
  attachments: ComposerAttachment[];
  lastSavedAt: number | null;
  isSaving: boolean;
  fromEmail: string | null;
  viewMode: ComposerViewMode;
  signatureHtml: string;
  signatureId: string | null;

  openComposer: (opts?: {
    mode?: ComposerMode;
    to?: string[];
    cc?: string[];
    bcc?: string[];
    subject?: string;
    bodyHtml?: string;
    threadId?: string | null;
    inReplyToMessageId?: string | null;
    draftId?: string | null;
  }) => void;
  closeComposer: () => void;
  /** Open a message as it was written, signature and attachments included. */
  openMessage: (message: ComposerMessage) => void;
  setTo: (to: string[]) => void;
  setCc: (cc: string[]) => void;
  setBcc: (bcc: string[]) => void;
  setSubject: (subject: string) => void;
  setBodyHtml: (bodyHtml: string) => void;
  setShowCcBcc: (show: boolean) => void;
  setDraftId: (id: string | null) => void;
  setDraftKey: (key: string) => void;
  addAttachment: (attachment: ComposerAttachment) => void;
  removeAttachment: (id: string) => void;
  clearAttachments: () => void;
  setLastSavedAt: (ts: number | null) => void;
  setIsSaving: (saving: boolean) => void;
  setFromEmail: (email: string | null) => void;
  setViewMode: (mode: ComposerViewMode) => void;
  setSignatureHtml: (html: string) => void;
  setSignatureId: (id: string | null) => void;
  addPendingSend: (pending: PendingSend) => void;
  removePendingSend: (timer: PendingSend["timer"]) => void;
  /** Stop the latest waiting send and put its message first among the unsent ones. */
  undoSend: () => void;
  addUnsent: (unsent: UnsentMessage) => void;
  /** Reopen the first unsent message, unless another one is being written. */
  restoreUnsent: () => void;
  discardUnsent: () => void;
}

/** The state of a composer holding a message that was written before. */
function holding(message: ComposerMessage, openCount: number) {
  return {
    ...message,
    openCount: openCount + 1,
    isRestored: true,
    isOpen: true,
    showCcBcc: message.cc.length > 0 || message.bcc.length > 0,
    viewMode: "modal" as const,
    lastSavedAt: null,
    isSaving: false,
  };
}

export const useComposerStore = create<ComposerState>((set) => ({
  pendingSends: [],
  unsent: [],
  isRestored: false,
  openCount: 0,
  isOpen: false,
  mode: "new",
  to: [],
  cc: [],
  bcc: [],
  subject: "",
  bodyHtml: "",
  threadId: null,
  inReplyToMessageId: null,
  showCcBcc: false,
  draftId: null,
  draftKey: null,
  attachments: [],
  viewMode: "modal",
  fromEmail: null,
  lastSavedAt: null,
  isSaving: false,
  signatureHtml: "",
  signatureId: null,

  openComposer: (opts) =>
    set((state) => ({
      openCount: state.openCount + 1,
      isRestored: false,
      isOpen: true,
      mode: opts?.mode ?? "new",
      to: opts?.to ?? [],
      cc: opts?.cc ?? [],
      bcc: opts?.bcc ?? [],
      subject: opts?.subject ?? "",
      bodyHtml: opts?.bodyHtml ?? "",
      threadId: opts?.threadId ?? null,
      inReplyToMessageId: opts?.inReplyToMessageId ?? null,
      showCcBcc: (opts?.cc?.length ?? 0) > 0 || (opts?.bcc?.length ?? 0) > 0,
      draftId: opts?.draftId ?? null,
      draftKey: null,
      viewMode: "modal",
      fromEmail: null,
      attachments: [],
      lastSavedAt: null,
      isSaving: false,
      signatureHtml: "",
      signatureId: null,
    })),
  openMessage: (message) => set((state) => holding(message, state.openCount)),
  closeComposer: () =>
    set({
      isRestored: false,
      isOpen: false,
      mode: "new",
      to: [],
      cc: [],
      bcc: [],
      subject: "",
      bodyHtml: "",
      threadId: null,
      inReplyToMessageId: null,
      showCcBcc: false,
      draftId: null,
      draftKey: null,
      viewMode: "modal",
      fromEmail: null,
      attachments: [],
      lastSavedAt: null,
      isSaving: false,
      signatureHtml: "",
      signatureId: null,
    }),
  setTo: (to) => set({ to }),
  setCc: (cc) => set({ cc }),
  setBcc: (bcc) => set({ bcc }),
  setSubject: (subject) => set({ subject }),
  setBodyHtml: (bodyHtml) => set({ bodyHtml }),
  setShowCcBcc: (showCcBcc) => set({ showCcBcc }),
  setDraftId: (draftId) => set({ draftId }),
  setDraftKey: (draftKey) => set({ draftKey }),
  addAttachment: (attachment) =>
    set((state) => ({ attachments: [...state.attachments, attachment] })),
  removeAttachment: (id) =>
    set((state) => ({
      attachments: state.attachments.filter((a) => a.id !== id),
    })),
  clearAttachments: () => set({ attachments: [] }),
  setLastSavedAt: (lastSavedAt) => set({ lastSavedAt }),
  setIsSaving: (isSaving) => set({ isSaving }),
  setFromEmail: (fromEmail) => set({ fromEmail }),
  setViewMode: (viewMode) => set({ viewMode }),
  setSignatureHtml: (signatureHtml) => set({ signatureHtml }),
  setSignatureId: (signatureId) => set({ signatureId }),
  addPendingSend: (pending) =>
    set((state) => ({ pendingSends: [...state.pendingSends, pending] })),
  removePendingSend: (timer) =>
    set((state) => ({
      pendingSends: state.pendingSends.filter((p) => p.timer !== timer),
    })),
  undoSend: () =>
    set((state) => {
      const latest = state.pendingSends[state.pendingSends.length - 1];
      if (!latest) return {};
      clearTimeout(latest.timer);
      const { accountId, message } = latest;
      return {
        pendingSends: state.pendingSends.slice(0, -1),
        unsent: [{ accountId, message, error: null }, ...state.unsent],
      };
    }),
  addUnsent: (unsent) => set((state) => ({ unsent: [...state.unsent, unsent] })),
  restoreUnsent: () =>
    set((state) => {
      const [first, ...rest] = state.unsent;
      if (!first || state.isOpen) return {};
      return { ...holding(first.message, state.openCount), unsent: rest };
    }),
  discardUnsent: () => set((state) => ({ unsent: state.unsent.slice(1) })),
}));
