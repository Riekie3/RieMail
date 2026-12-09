// Modified for RieMail by Rie Sources. See NOTICE.
import { useRef } from "react";
import { CSSTransition } from "react-transition-group";
import { useComposerStore } from "@/stores/composerStore";
import { useAccountStore } from "@/stores/accountStore";

const UNDO_DELAY_SECONDS = 5;

/** Reopen the first unsent message, in the account it was written in. */
function openUnsent(): void {
  const { isOpen, unsent, restoreUnsent } = useComposerStore.getState();
  const first = unsent[0];
  if (isOpen || !first) return;
  const { activeAccountId, setActiveAccount } = useAccountStore.getState();
  if (activeAccountId !== first.accountId) setActiveAccount(first.accountId);
  restoreUnsent();
}

/** Stays until the user reopens or discards the message: it may be the only copy. */
function UnsentNotice() {
  const first = useComposerStore((s) => s.unsent[0]);
  const isComposing = useComposerStore((s) => s.isOpen);
  const discardUnsent = useComposerStore((s) => s.discardUnsent);

  if (!first) return null;
  const failed = first.error !== null;

  return (
    <div
      role="alert"
      className={`fixed top-12 left-1/2 -translate-x-1/2 z-[60] w-full max-w-md bg-bg-primary border rounded-lg shadow-lg px-4 py-3 ${failed ? "border-danger" : "border-border-primary"}`}
    >
      <p className="text-sm font-medium text-text-primary truncate">
        {failed ? "Not sent" : "Send undone"}: {first.message.subject || "(no subject)"}
      </p>
      {failed && (
        <p className="text-xs text-text-secondary mt-1 line-clamp-3 break-words">{first.error}</p>
      )}
      <div className="flex items-center justify-end gap-3 mt-2">
        {isComposing && (
          <span className="text-xs text-text-tertiary mr-auto">
            Close the current message to open it.
          </span>
        )}
        <button
          onClick={discardUnsent}
          className="text-sm text-text-secondary hover:text-text-primary"
        >
          Discard
        </button>
        <button
          onClick={openUnsent}
          disabled={isComposing}
          className="text-sm font-medium text-accent hover:text-accent-hover disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Open message
        </button>
      </div>
    </div>
  );
}

export function UndoSendToast() {
  const isSending = useComposerStore((s) => s.pendingSends.length > 0);
  const undoSend = useComposerStore((s) => s.undoSend);
  const toastRef = useRef<HTMLDivElement>(null);

  const handleUndo = () => {
    // The toast is still on screen while it fades out, after the send has started
    if (!isSending) return;
    undoSend();
    // If another message is being written, the notice holds this one until then
    openUnsent();
  };

  return (
    <>
      <UnsentNotice />
      <CSSTransition nodeRef={toastRef} in={isSending} timeout={200} classNames="toast" unmountOnExit>
        <div ref={toastRef} className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 bg-text-primary text-bg-primary rounded-lg shadow-lg overflow-hidden">
          <div className="px-4 py-2.5 flex items-center gap-3">
            <span className="text-sm">Sending email...</span>
            <button
              onClick={handleUndo}
              className="text-sm font-medium text-accent hover:text-accent-hover underline"
            >
              Undo
            </button>
          </div>
          <div className="h-0.5 bg-white/20">
            <div
              className="h-full bg-accent rounded-full"
              style={{ animation: `countdownBar ${UNDO_DELAY_SECONDS}s linear forwards` }}
            />
          </div>
        </div>
      </CSSTransition>
    </>
  );
}
