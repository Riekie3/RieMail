/** The strip along the bottom: what is syncing, and how far it has got. */
export interface SyncStatus {
  message: string;
  failed?: boolean;
  current?: number;
  total?: number;
}

export function SyncStatusBar({ status }: { status: SyncStatus }) {
  const percent = status.total
    ? Math.min(100, Math.round(((status.current ?? 0) / status.total) * 100))
    : null;

  return (
    <div
      role="status"
      className={`fixed bottom-0 left-0 right-0 glass-panel text-white text-xs px-4 py-1.5 text-center z-40 animate-[slideUp_200ms_ease-out,fadeIn_200ms_ease-out] ${
        status.failed ? "bg-danger/90" : "bg-accent/90"
      }`}
    >
      {status.message}
      {percent !== null && (
        <>
          {` (${percent}%)`}
          <div
            role="progressbar"
            aria-valuenow={percent}
            aria-valuemin={0}
            aria-valuemax={100}
            className="mt-1 h-1 rounded-full bg-white/25 overflow-hidden"
          >
            <div className="h-full bg-white transition-[width] duration-200" style={{ width: `${percent}%` }} />
          </div>
        </>
      )}
    </div>
  );
}
