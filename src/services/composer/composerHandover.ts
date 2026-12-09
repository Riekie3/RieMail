/**
 * Move the message being written to another window.
 *
 * With attachments it is too large for the new window's URL, so the two windows
 * pass it by events: the new one says it is ready, the old one sends the message,
 * and the new one confirms that it has it. Only then may the old one let go.
 */
import { emit, listen } from "@tauri-apps/api/event";
import type { ComposerAttachment, ComposerMessage } from "@/stores/composerStore";

/** A File does not survive the trip: it is made again from the content. */
type SentMessage = Omit<ComposerMessage, "attachments"> & {
  attachments: Omit<ComposerAttachment, "file">[];
};

const TIMEOUT_MS = 30_000;

const eventName = (label: string, step: "ready" | "message" | "received") =>
  `composer-handover:${label}:${step}`;

function pack(message: ComposerMessage): SentMessage {
  return {
    ...message,
    attachments: message.attachments.map(({ file: _file, ...rest }) => rest),
  };
}

function unpack(message: SentMessage): ComposerMessage {
  return {
    ...message,
    attachments: message.attachments.map((a) => {
      const bytes = Uint8Array.from(atob(a.content), (c) => c.charCodeAt(0));
      return { ...a, file: new File([bytes], a.filename, { type: a.mimeType }) };
    }),
  };
}

/** A promise settled from outside, which fails by itself after the timeout. */
function awaitOtherWindow() {
  let done!: () => void;
  let fail!: (reason: unknown) => void;
  let timer: ReturnType<typeof setTimeout>;
  const promise = new Promise<void>((resolve, reject) => {
    done = resolve;
    fail = reject;
    timer = setTimeout(() => reject(new Error("The other window did not respond")), TIMEOUT_MS);
  }).finally(() => clearTimeout(timer));
  return { promise, done, fail };
}

/**
 * Send a message to the window `label`. Resolves once that window has it, and
 * rejects if it does not get it, in which case the message must be kept.
 *
 * `openWindow` creates the window and reports to `onError` if that fails.
 * `takeMessage` is asked only when the window is ready, so that nothing typed
 * while it was loading is left behind.
 */
export async function sendToNewWindow(
  label: string,
  openWindow: (onError: (reason: unknown) => void) => void,
  takeMessage: () => Promise<ComposerMessage>,
): Promise<void> {
  const received = awaitOtherWindow();
  const unlisten = [
    await listen(eventName(label, "ready"), () => {
      takeMessage()
        .then((message) => emit(eventName(label, "message"), pack(message)))
        .catch(received.fail);
    }),
    await listen(eventName(label, "received"), () => received.done()),
  ];
  try {
    openWindow(received.fail);
    await received.promise;
  } finally {
    received.done(); // stops the timeout if opening the window threw
    unlisten.forEach((stop) => stop());
  }
}

/** In the new window `label`: ask for the message, `accept` it, and confirm. */
export async function receiveInNewWindow(
  label: string,
  accept: (message: ComposerMessage) => void,
): Promise<void> {
  const arrived = awaitOtherWindow();
  const stop = await listen<SentMessage>(eventName(label, "message"), ({ payload }) => {
    try {
      accept(unpack(payload));
      arrived.done();
    } catch (err) {
      arrived.fail(err);
    }
  });
  try {
    await emit(eventName(label, "ready"));
    await arrived.promise;
    await emit(eventName(label, "received"));
  } finally {
    arrived.done();
    stop();
  }
}
