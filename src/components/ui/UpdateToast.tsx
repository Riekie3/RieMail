// Modified for RieMail by Rie Sources. See NOTICE.
import { useState, useEffect, useRef, useCallback } from "react";
import { CSSTransition } from "react-transition-group";
import {
  setUpdateCallback,
  openUpdatePage,
  getAvailableUpdate,
} from "@/services/updateManager";

export function UpdateToast() {
  const [version, setVersion] = useState<string | null>(null);
  const toastRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Pick up any update found before this component mounted
    const existing = getAvailableUpdate();
    if (existing) setVersion(existing.version);

    setUpdateCallback((update) => setVersion(update.version));
    return () => setUpdateCallback(null);
  }, []);

  const handleDownload = useCallback(async () => {
    try {
      await openUpdatePage();
    } catch (err) {
      console.error("Could not open the download page:", err);
    }
  }, []);

  const handleDismiss = useCallback(() => {
    setVersion(null);
  }, []);

  return (
    <CSSTransition
      nodeRef={toastRef}
      in={version !== null}
      timeout={200}
      classNames="toast"
      unmountOnExit
    >
      <div
        ref={toastRef}
        className="fixed bottom-4 right-4 z-50 glass-panel rounded-lg shadow-lg overflow-hidden max-w-xs"
      >
        <div className="px-4 py-3 space-y-2">
          <p className="text-sm font-medium text-text-primary">
            RieMail v{version} is available
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={handleDismiss}
              className="text-xs text-text-secondary hover:text-text-primary transition-colors"
            >
              Later
            </button>
            <button
              onClick={handleDownload}
              className="text-xs font-medium text-accent hover:text-accent-hover transition-colors"
            >
              Download
            </button>
          </div>
        </div>
      </div>
    </CSSTransition>
  );
}
