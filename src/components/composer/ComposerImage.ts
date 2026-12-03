import Image from "@tiptap/extension-image";
import { isRemoteUrl } from "@/utils/imageBlocker";

/**
 * The composer holds quoted and forwarded email HTML in the main document, so
 * showing a remote image here would load a sender's tracking pixel. Remote
 * images are drawn as a placeholder; the message that gets sent keeps them.
 */
export const ComposerImage = Image.extend({
  addNodeView() {
    return ({ node, HTMLAttributes }) => {
      const { src, alt } = node.attrs as { src?: string; alt?: string };

      if (src && isRemoteUrl(src)) {
        const placeholder = document.createElement("span");
        placeholder.className =
          "inline-block px-2 py-1 text-xs rounded border border-border-secondary text-text-tertiary";
        placeholder.textContent = alt ? `Remote image: ${alt}` : "Remote image";
        return { dom: placeholder };
      }

      const img = document.createElement("img");
      for (const [name, value] of Object.entries(HTMLAttributes)) {
        if (value != null) img.setAttribute(name, String(value));
      }
      return { dom: img };
    };
  },
});
