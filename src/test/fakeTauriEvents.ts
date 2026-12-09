/**
 * Stand-in for `@tauri-apps/api/event` that delivers events within one test.
 * Payloads go through JSON, as they do between windows.
 */
type Handler = (event: { payload: unknown }) => void;

const listeners = new Map<string, Set<Handler>>();

export async function listen(name: string, handler: Handler): Promise<() => void> {
  const handlers = listeners.get(name) ?? new Set<Handler>();
  listeners.set(name, handlers.add(handler));
  return () => {
    handlers.delete(handler);
  };
}

export async function emit(name: string, payload?: unknown): Promise<void> {
  const sent: unknown = payload === undefined ? null : JSON.parse(JSON.stringify(payload));
  listeners.get(name)?.forEach((handler) => handler({ payload: sent }));
}

export function listenerCount(name: string): number {
  return listeners.get(name)?.size ?? 0;
}

export function resetFakeEvents(): void {
  listeners.clear();
}
