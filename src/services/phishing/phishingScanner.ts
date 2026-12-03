// Modified for RieMail by Rie Sources. See NOTICE.
import { scanMessage, getRiskThreshold } from "@/utils/phishingDetector";
import type { MessageScanResult, PhishingSensitivity } from "@/utils/phishingDetector";
import { getSetting } from "@/services/db/settings";
import { isPhishingAllowlisted } from "@/services/db/phishingAllowlist";

export interface LinkProtection {
  /** Clicking a link that scores at least this much asks for confirmation */
  riskThreshold: number;
  scan: MessageScanResult;
}

/**
 * Link protection for one message.
 *
 * Returns null when links are not checked: detection is switched off
 * (setting: phishing_detection_enabled) or the sender is trusted.
 * Results are not cached. Scanning is cheap, and a stored result would
 * ignore later changes to the sensitivity setting.
 */
export async function getLinkProtection(
  accountId: string,
  messageId: string,
  bodyHtml: string | null,
  senderAddress: string | null,
): Promise<LinkProtection | null> {
  const enabled = await getSetting("phishing_detection_enabled");
  if (enabled === "false") {
    return null;
  }

  if (senderAddress && (await isPhishingAllowlisted(accountId, senderAddress))) {
    return null;
  }

  const sensitivityRaw = await getSetting("phishing_sensitivity");
  const sensitivity: PhishingSensitivity =
    sensitivityRaw === "low" || sensitivityRaw === "high" ? sensitivityRaw : "default";

  return {
    riskThreshold: getRiskThreshold(sensitivity),
    scan: scanMessage(messageId, bodyHtml, sensitivity),
  };
}
