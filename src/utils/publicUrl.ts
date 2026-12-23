/**
 * Whether a web address chosen by a mail sender may be opened: it must be on
 * the public internet, not on this PC or its network.
 *
 * This looks at the address as written. The one-click request, which needs no
 * click in a browser, also checks what the name resolves to (unsubscribe.rs).
 */
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

function isPublicIpv4(octets: number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

export function isPublicWebUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;

  // The URL parser has already turned forms like http://2130706433 into dotted ones
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) {
    // Global unicast only, without the ranges that lead to IPv4 or nowhere
    const address = host.slice(1, -1);
    return /^[23][0-9a-f]{3}:/.test(address) && !/^(2002:|2001:db8:|2001::)/.test(address);
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPublicIpv4(host.split(".").map(Number));
  // A name without a dot only means something on the local network
  return host.includes(".") && !LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
