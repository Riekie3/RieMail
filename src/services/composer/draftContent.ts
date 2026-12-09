/**
 * Bring a saved draft's attachments and embedded images into the composer, so
 * that saving or sending the draft does not lose them.
 */
import type { ComposerAttachment } from "@/stores/composerStore";
import { getAttachmentsForMessage, type DbAttachment } from "../db/attachments";
import type { DbMessage } from "../db/messages";
import { getEmailProvider } from "../email/providerFactory";
import type { ParsedAttachment } from "../gmail/messageParser";

export interface DraftContent {
  bodyHtml: string;
  attachments: ComposerAttachment[];
  /** The files that could not be loaded, described for the user. */
  missing: string[];
}

interface DraftPart {
  /** What the provider fetches the part by. */
  id: string;
  filename: string;
  mimeType: string;
  contentId: string | null;
}

const EMBEDDED_IMAGE = /\bsrc=(["'])cid:([^"']*)\1/gi;
const ANY_EMBEDDED_REFERENCE = /(?:\bsrc=["']?|url\(\s*["']?|url\(&quot;)cid:/i;

function fromStored(a: DbAttachment): DraftPart {
  return {
    id: a.gmail_attachment_id ?? "",
    filename: a.filename ?? "attachment",
    mimeType: a.mime_type ?? "application/octet-stream",
    contentId: a.content_id,
  };
}

function fromServer(a: ParsedAttachment): DraftPart {
  return {
    id: a.gmailAttachmentId,
    filename: a.filename,
    mimeType: a.mimeType,
    contentId: a.contentId,
  };
}

/** Standard base64. Gmail answers in the URL-safe alphabet, without padding. */
function toBase64(data: string): string {
  const base64 = data.replace(/-/g, "+").replace(/_/g, "/").replace(/\s/g, "");
  return base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
}

function toAttachment(part: DraftPart, content: string): ComposerAttachment {
  const bytes = Uint8Array.from(atob(content), (c) => c.charCodeAt(0));
  const file = new File([bytes], part.filename, { type: part.mimeType });
  return {
    id: crypto.randomUUID(),
    file,
    filename: part.filename,
    mimeType: part.mimeType,
    size: bytes.length,
    content,
  };
}

/** The Content-ID that a `cid:` address in the body points to. */
function referencedContentId(address: string): string {
  try {
    return decodeURIComponent(address);
  } catch {
    return address;
  }
}

/**
 * `current` lists the attachments of a draft just read from the server. Without
 * it they are the ones sync stored.
 */
export async function loadDraftContent(
  accountId: string,
  isImap: boolean,
  message: Pick<DbMessage, "id" | "body_html" | "body_text">,
  current?: ParsedAttachment[],
): Promise<DraftContent> {
  const body = message.body_html ?? message.body_text ?? "";
  const hasEmbedded = ANY_EMBEDDED_REFERENCE.test(body);
  const known = current
    ? current.map(fromServer)
    : (await getAttachmentsForMessage(accountId, message.id)).map(fromStored);
  if (known.length === 0 && !hasEmbedded) return { bodyHtml: body, attachments: [], missing: [] };

  const shown = new Set([...body.matchAll(EMBEDDED_IMAGE)].map((m) => referencedContentId(m[2]!)));
  const images = new Map<string, string>();
  const attachments: ComposerAttachment[] = [];
  const missing: string[] = [];

  try {
    const provider = await getEmailProvider(accountId);
    // Gmail's attachment IDs change, so stored ones may no longer work
    const parts = isImap || current
      ? known
      : (await provider.fetchMessage(message.id)).attachments.map(fromServer);
    // One at a time: each IMAP fetch opens its own connection
    for (const part of parts) {
      try {
        const content = toBase64((await provider.fetchAttachment(message.id, part.id)).data);
        if (part.contentId && shown.has(part.contentId)) {
          images.set(part.contentId, `data:${part.mimeType};base64,${content}`);
        } else {
          attachments.push(toAttachment(part, content));
        }
      } catch (err) {
        console.error("Failed to load a draft attachment:", err);
        missing.push(part.filename);
      }
    }
  } catch (err) {
    console.error("Failed to load a draft's attachments:", err);
    missing.push(...known.map((part) => part.filename));
  }

  // Double quotes: sending turns exactly this form back into an embedded part
  const bodyHtml = body.replace(EMBEDDED_IMAGE, (match, _quote: string, address: string) => {
    const image = images.get(referencedContentId(address));
    return image ? `src="${image}"` : match;
  });
  if (missing.length === 0 && ANY_EMBEDDED_REFERENCE.test(bodyHtml)) {
    missing.push("an embedded image");
  }

  return { bodyHtml, attachments, missing };
}
