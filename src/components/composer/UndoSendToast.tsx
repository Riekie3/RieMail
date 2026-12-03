// Modified for RieMail by Rie Sources. See NOTICE.
import { useRef } from "react";
import { CSSTransition } from "react-transition-group";
import { useComposerStore } from "@/stores/composerStore";
import { useAccountStore } from "@/stores/accountStore";

const UNDO_DELAY_SECONDS = 5;

/** Stays until the user reopens or discards the message: it may be the only copy. */
function FailedSendNotice() {
  const failed = useComposerStore((s) => s.failedSends[0]);
  const isComposing = useComposerStore((s) => s.isOpen);
  const restoreFailedSend = useComposerStore((s) => s.restoreFailedSend);
  const discardFailedSend = useComposerStore((s) => s.discardFailedSend);

  if (!failed) return null;

  const handleOpen = () => {
    const { activeAccountId, setActiveAccount } = useAccountStore.getState();
    if (activeAccountId !== failed.accountId) setActiveAccount(failed.accountId);
    restoreFailedSend();
  };

  return (
    <div
      role="alert"
      className="fixed top-12 left-1/2 -translate-x-1/2 z-[60] w-full max-w-md bg-bg-primary border border-danger rounded-lg shadow-lg px-4 py-3"
    >
      <p className="text-sm font-medium text-text-primary truncate">
        Not sent: {failed.message.subject || "(no subject)"}
      </p>
      <p className="text-xs text-text-secondary mt-1 line-clamp-3 break-words">{failed.error}</p>
      <div className="flex items-center justify-end gap-3 mt-2">
        {isComposing && (
          <span className="text-xs text-text-tertiary mr-auto">
            Close the current message to open it.
          </span>
        )}
        <button
          onClick={discardFailedSend}
          className="text-sm text-text-secondary hover:text-text-primary"
        >
          Discard
        </button>
        <button
          onClick={handleOpen}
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
  const { undoSendVisible, undoSendTimer, setUndoSendTimer, setUndoSendVisible } =
    useComposerStore();
  const toastRef = useRef<HTMLDivElement>(null);

  const handleUndo = () => {
    if (undoSendTimer) {
      clearTimeout(undoSendTimer);
      setUndoSendTimer(null);
    }
    setUndoSendVisible(false);
  };

  return (
    <>
      <FailedSendNotice />
      <CSSTransition nodeRef={toastRef} in={undoSendVisible} timeout={200} classNames="toast" unmountOnExit>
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
