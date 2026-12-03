import { getLinkProtection } from "./phishingScanner";
import { getSetting } from "@/services/db/settings";
import { isPhishingAllowlisted } from "@/services/db/phishingAllowlist";

vi.mock("@/services/db/settings", () => ({ getSetting: vi.fn() }));
vi.mock("@/services/db/phishingAllowlist", () => ({ isPhishingAllowlisted: vi.fn() }));

const html = '<a href="https://example.xyz/">Read</a>';

function settings(values: Record<string, string>) {
  vi.mocked(getSetting).mockImplementation(async (key) => values[key] ?? null);
}

describe("getLinkProtection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    settings({});
    vi.mocked(isPhishingAllowlisted).mockResolvedValue(false);
  });

  it("is off when detection is disabled", async () => {
    settings({ phishing_detection_enabled: "false" });
    expect(await getLinkProtection("a1", "m1", html, "bob@example.com")).toBeNull();
  });

  it("is off for a trusted sender", async () => {
    vi.mocked(isPhishingAllowlisted).mockResolvedValue(true);
    expect(await getLinkProtection("a1", "m1", html, "bob@example.com")).toBeNull();
  });

  it("follows the sensitivity setting", async () => {
    const normal = await getLinkProtection("a1", "m1", html, "bob@example.com");
    expect(normal).toMatchObject({ riskThreshold: 40, scan: { showBanner: false } });

    settings({ phishing_sensitivity: "high" });
    const strict = await getLinkProtection("a1", "m1", html, "bob@example.com");
    expect(strict).toMatchObject({ riskThreshold: 20, scan: { showBanner: true } });
  });
});
