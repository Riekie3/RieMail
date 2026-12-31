// Modified for RieMail by Rie Sources. See NOTICE.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockOpenUrl = vi.fn();
const mockFetch = vi.fn();

vi.mock("@tauri-apps/api/app", () => ({ getVersion: () => Promise.resolve("1.2.0") }));
vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: (url: string) => mockOpenUrl(url),
}));

import {
  checkForUpdateNow,
  openUpdatePage,
  getAvailableUpdate,
  setUpdateCallback,
  startUpdateChecker,
  isNewerVersion,
  _resetForTesting,
} from "./updateManager";

const PAGE = "https://github.com/Riekie3/RieMail/releases";

function release(tag: string, url = `${PAGE}/tag/${tag}`, status = 200) {
  mockFetch.mockResolvedValue({
    ok: status === 200,
    status,
    json: () => Promise.resolve({ tag_name: tag, body: "Notes", html_url: url }),
  });
}

beforeEach(() => {
  _resetForTesting();
  mockOpenUrl.mockReset();
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  _resetForTesting();
  vi.unstubAllGlobals();
});

describe("isNewerVersion", () => {
  it("compares numbers, not text", () => {
    expect(isNewerVersion("1.10.0", "1.9.0")).toBe(true);
    expect(isNewerVersion("2.0", "1.9.9")).toBe(true);
    expect(isNewerVersion("1.2.0", "1.2.0")).toBe(false);
    expect(isNewerVersion("1.1.9", "1.2.0")).toBe(false);
    expect(isNewerVersion("", "1.2.0")).toBe(false);
  });
});

describe("updateManager", () => {
  it("reports a newer release and tells whoever is listening", async () => {
    const listener = vi.fn();
    setUpdateCallback(listener);
    release("v1.3.0");

    expect(await checkForUpdateNow()).toEqual({ version: "1.3.0", body: "Notes" });
    expect(listener).toHaveBeenCalledWith({ version: "1.3.0", body: "Notes" });
    expect(mockFetch.mock.calls[0]?.[0]).toBe("https://api.github.com/repos/Riekie3/RieMail/releases/latest");
  });

  it("checks as soon as the checker starts", async () => {
    release("v1.3.0");
    startUpdateChecker();
    await vi.waitFor(() => expect(getAvailableUpdate()?.version).toBe("1.3.0"));
  });

  it("stays quiet for the same version, and when nothing is published", async () => {
    release("v1.2.0");
    expect(await checkForUpdateNow()).toBeNull();
    release("", "", 404);
    expect(await checkForUpdateNow()).toBeNull();
  });

  it("fails loudly when GitHub cannot be asked", async () => {
    release("", "", 403);
    await expect(checkForUpdateNow()).rejects.toThrow("403");
  });

  it("opens the release page, and never a page elsewhere", async () => {
    release("v1.3.0");
    await checkForUpdateNow();
    await openUpdatePage();
    expect(mockOpenUrl).toHaveBeenLastCalledWith(`${PAGE}/tag/v1.3.0`);

    release("v1.4.0", "https://example.com/setup.exe");
    await checkForUpdateNow();
    await openUpdatePage();
    expect(mockOpenUrl).toHaveBeenLastCalledWith(PAGE);
  });

  it("refuses to open anything without an update", async () => {
    await expect(openUpdatePage()).rejects.toThrow("No update available");
  });
});
