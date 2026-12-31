// Modified for RieMail by Rie Sources. See NOTICE.
/**
 * Looks on the GitHub releases page for a newer version. The download itself is
 * left to the user: installing it from inside the app needs signed releases.
 */
import { createBackgroundChecker } from "./backgroundCheckers";
import type { BackgroundChecker } from "./backgroundCheckers";

const RELEASES_PAGE = "https://github.com/Riekie3/RieMail/releases";
const LATEST_RELEASE = "https://api.github.com/repos/Riekie3/RieMail/releases/latest";

interface UpdateInfo {
  version: string;
  body: string | null;
}

type UpdateCallback = (update: UpdateInfo) => void;

let checker: BackgroundChecker | null = null;
let availableUpdate: { info: UpdateInfo; url: string } | null = null;
let callback: UpdateCallback | null = null;

/** True when `latest` is a higher version than `current`, both written like 1.2.3. */
export function isNewerVersion(latest: string, current: string): boolean {
  const parts = (version: string) => version.split(".").map((part) => parseInt(part, 10) || 0);
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

async function performCheck(): Promise<void> {
  const response = await fetch(LATEST_RELEASE, { headers: { Accept: "application/vnd.github+json" } });
  // Nothing has been published yet
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);

  const release = (await response.json()) as { tag_name?: string; body?: string; html_url?: string };
  const version = (release.tag_name ?? "").replace(/^v/i, "");
  const { getVersion } = await import("@tauri-apps/api/app");
  if (!isNewerVersion(version, await getVersion())) return;

  availableUpdate = {
    info: { version, body: release.body ?? null },
    // Only ever send the user to this project's own releases
    url: release.html_url?.startsWith(`${RELEASES_PAGE}/`) ? release.html_url : RELEASES_PAGE,
  };
  callback?.(availableUpdate.info);
}

const FOUR_HOURS = 4 * 60 * 60 * 1000;

/** Check at once, and again every few hours while the app stays open. */
export function startUpdateChecker(): void {
  if (checker) return;
  checker = createBackgroundChecker("update-checker", performCheck, FOUR_HOURS);
  checker.start();
}

export function stopUpdateChecker(): void {
  checker?.stop();
  checker = null;
}

export async function checkForUpdateNow(): Promise<UpdateInfo | null> {
  await performCheck();
  return availableUpdate?.info ?? null;
}

/** Open the new version's page in the browser. */
export async function openUpdatePage(): Promise<void> {
  if (!availableUpdate) throw new Error("No update available");
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(availableUpdate.url);
}

export function getAvailableUpdate(): UpdateInfo | null {
  return availableUpdate?.info ?? null;
}

export function setUpdateCallback(cb: UpdateCallback | null): void {
  callback = cb;
}

/** Reset module state for testing */
export function _resetForTesting(): void {
  checker?.stop();
  checker = null;
  availableUpdate = null;
  callback = null;
}
