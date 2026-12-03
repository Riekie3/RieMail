// Modified for RieMail by Rie Sources. See NOTICE.
import { fireEvent, render, waitFor } from "@testing-library/react";
import { EmailRenderer } from "./EmailRenderer";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { DbAttachment } from "@/services/db/attachments";

// Mock dependencies
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/utils/sanitize", () => ({
  sanitizeHtml: (html: string) => html,
  escapeHtml: (text: string) => text,
}));

vi.mock("@/services/db/imageAllowlist", () => ({
  addToAllowlist: vi.fn(),
}));

vi.mock("@/stores/uiStore", () => ({
  useUIStore: (selector: (s: { theme: string }) => string) =>
    selector({ theme: "light" }),
}));

const mockFetchAttachment = vi.fn();

vi.mock("@/services/email/providerFactory", () => ({
  getEmailProvider: vi.fn().mockResolvedValue({
    fetchAttachment: (...args: unknown[]) => mockFetchAttachment(...args),
  }),
}));

// Mock ResizeObserver for jsdom
class MockResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

function makeAttachment(overrides: Partial<DbAttachment> = {}): DbAttachment {
  return {
    id: "att-1",
    message_id: "msg-1",
    account_id: "acc-1",
    filename: "icon.png",
    mime_type: "image/png",
    size: 1024,
    gmail_attachment_id: "gmail-att-1",
    content_id: "icon@example.com",
    is_inline: 1,
    local_path: null,
    ...overrides,
  };
}

describe("EmailRenderer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enforces image blocking with a policy that is gone after loading images", () => {
    const { container, getByText } = render(
      <EmailRenderer html='<img src="https://tracker.example/p.gif">' text={null} blockImages />,
    );
    const blockedFrame = container.querySelector("iframe")!;
    expect(blockedFrame.contentDocument!.head.innerHTML).toContain("img-src data:");

    fireEvent.click(getByText("Load images"));

    const openFrame = container.querySelector("iframe")!;
    expect(openFrame).not.toBe(blockedFrame);
    expect(openFrame.contentDocument!.head.innerHTML).not.toContain("Content-Security-Policy");
    expect(openFrame.contentDocument!.body.innerHTML).toContain('src="https://tracker.example/p.gif"');
  });

  function clickLink(html: string, linkRiskThreshold: number | null) {
    const view = render(
      <EmailRenderer html={html} text={null} linkRiskThreshold={linkRiskThreshold} />,
    );
    fireEvent.click(view.container.querySelector("iframe")!.contentDocument!.querySelector("a")!);
    return view;
  }

  const disguisedLink = '<a href="https://evil.example/x">www.paypal.com</a>';

  it("asks before opening a risky link", () => {
    const { getByText } = clickLink(disguisedLink, 40);
    expect(openUrl).not.toHaveBeenCalled();

    fireEvent.click(getByText("Open Anyway"));

    expect(openUrl).toHaveBeenCalledWith("https://evil.example/x");
  });

  it("does not open a risky link after Go Back", () => {
    const { getByText } = clickLink(disguisedLink, 40);
    fireEvent.click(getByText("Go Back"));
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens an ordinary link straight away", () => {
    const { queryByText } = clickLink('<a href="https://example.com/page">Read</a>', 40);
    expect(openUrl).toHaveBeenCalledWith("https://example.com/page");
    expect(queryByText("Open Anyway")).toBeNull();
  });

  it("opens any link straight away when links are not checked", () => {
    clickLink(disguisedLink, null);
    expect(openUrl).toHaveBeenCalledWith("https://evil.example/x");
  });

  it("renders plain text when no html provided", () => {
    const { container } = render(
      <EmailRenderer html={null} text="Hello world" />,
    );
    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("renders html content in iframe", () => {
    const { container } = render(
      <EmailRenderer html="<p>Hello</p>" text={null} />,
    );
    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("resolves cid: references by fetching inline attachment data", async () => {
    const base64Data = btoa("fake-image-data");
    mockFetchAttachment.mockResolvedValue({ data: base64Data, size: 100 });

    const inlineAttachments = [makeAttachment()];

    const { container } = render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "gmail-att-1");
    });

    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("skips cid resolution when no inline attachments", () => {
    render(
      <EmailRenderer
        html='<img src="cid:missing@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={[]}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("skips cid resolution when accountId or messageId missing", () => {
    const inlineAttachments = [makeAttachment()];

    render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        inlineAttachments={inlineAttachments}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });

  it("handles fetch failure gracefully", async () => {
    mockFetchAttachment.mockRejectedValue(new Error("Network error"));

    const inlineAttachments = [makeAttachment()];

    const { container } = render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalled();
    });

    expect(container.querySelector("iframe")).toBeTruthy();
  });

  it("resolves multiple cid references", async () => {
    mockFetchAttachment
      .mockResolvedValueOnce({ data: btoa("img1"), size: 50 })
      .mockResolvedValueOnce({ data: btoa("img2"), size: 60 });

    const inlineAttachments = [
      makeAttachment({ id: "att-1", content_id: "img1@ex.com", gmail_attachment_id: "g1" }),
      makeAttachment({ id: "att-2", content_id: "img2@ex.com", gmail_attachment_id: "g2", mime_type: "image/jpeg" }),
    ];

    render(
      <EmailRenderer
        html='<img src="cid:img1@ex.com" /><img src="cid:img2@ex.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    await waitFor(() => {
      expect(mockFetchAttachment).toHaveBeenCalledTimes(2);
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "g1");
      expect(mockFetchAttachment).toHaveBeenCalledWith("msg-1", "g2");
    });
  });

  it("ignores attachments without content_id or gmail_attachment_id", () => {
    const inlineAttachments = [
      makeAttachment({ content_id: null }),
      makeAttachment({ id: "att-2", gmail_attachment_id: null }),
    ];

    render(
      <EmailRenderer
        html='<img src="cid:icon@example.com" />'
        text={null}
        accountId="acc-1"
        messageId="msg-1"
        inlineAttachments={inlineAttachments}
      />,
    );

    expect(mockFetchAttachment).not.toHaveBeenCalled();
  });
});
