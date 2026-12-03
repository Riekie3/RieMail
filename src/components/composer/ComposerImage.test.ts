import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { ComposerImage } from "./ComposerImage";

describe("ComposerImage", () => {
  function createEditor(content: string) {
    const element = document.createElement("div");
    const editor = new Editor({
      element,
      extensions: [StarterKit, ComposerImage.configure({ inline: true, allowBase64: true })],
      content,
    });
    return { element, editor };
  }

  it.each(["https://tracker.example/p.gif", "//tracker.example/p.gif"])(
    "never creates an image element for %s",
    (src) => {
      const { element, editor } = createEditor(`<p><img src="${src}" alt="logo"></p>`);

      expect(element.querySelector("img[src*='tracker']")).toBeNull();
      expect(element.textContent).toContain("Remote image: logo");
      // The outgoing message still contains the image
      expect(editor.getHTML()).toContain(`src="${src}"`);
      editor.destroy();
    },
  );

  it("shows embedded images", () => {
    const { element, editor } = createEditor('<p><img src="data:image/png;base64,abc"></p>');

    expect(element.querySelector("img[src^='data:']")).not.toBeNull();
    editor.destroy();
  });
});
