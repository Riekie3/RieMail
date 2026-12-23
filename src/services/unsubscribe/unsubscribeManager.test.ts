import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { executeUnsubscribe } from "./unsubscribeManager";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../db/connection", () => ({
  getDb: vi.fn(async () => ({ execute: vi.fn(), select: vi.fn(async () => []) })),
}));

const ONE_CLICK = "List-Unsubscribe=One-Click";

function unsubscribe(header: string, post: string | null = ONE_CLICK) {
  return executeUnsubscribe("acc-1", "t-1", "news@example.com", null, header, post);
}

describe("executeUnsubscribe", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends the one-click request through the guarded command", async () => {
    vi.mocked(invoke).mockResolvedValue(202);

    const result = await unsubscribe("<https://example.com/u>");

    expect(invoke).toHaveBeenCalledWith("unsubscribe_one_click", { url: "https://example.com/u" });
    expect(result).toEqual({ method: "http_post", success: true });
    expect(openUrl).not.toHaveBeenCalled();
  });

  it("opens the page in the browser when the request is redirected", async () => {
    vi.mocked(invoke).mockResolvedValue(302);

    const result = await unsubscribe("<https://example.com/u>");

    expect(openUrl).toHaveBeenCalledWith("https://example.com/u");
    expect(result).toEqual({ method: "browser", success: true });
  });

  it("opens nothing for an address on the local network", async () => {
    vi.mocked(invoke).mockRejectedValue("refused");

    const result = await unsubscribe("<http://192.168.1.1/reboot>");

    expect(openUrl).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
  });
});
