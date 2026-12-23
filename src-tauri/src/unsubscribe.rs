//! One-click unsubscribe (RFC 8058).
//!
//! The address comes from a mail header, so the sender chooses it. It must not
//! reach this PC or its network, and a redirect must not take it there either.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use tauri_plugin_http::reqwest::Url as PageUrl;

const TIMEOUT: Duration = Duration::from_secs(15);
const REFUSED: &str = "This unsubscribe address points to a local network, so it was not opened";

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0
        || a >= 240
        // Shared address space, used by carriers and VPNs
        || (a == 100 && (64..=127).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        // Benchmarking
        || (a == 198 && (b == 18 || b == 19)))
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_public_v4(v4);
    }
    let s = ip.segments();
    // NAT64: the last 32 bits are the IPv4 address that is really reached
    if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        let [.., a, b, c, d] = ip.octets();
        return is_public_v4(Ipv4Addr::new(a, b, c, d));
    }
    // Only global unicast, without documentation, Teredo and 6to4 addresses
    (s[0] & 0xe000) == 0x2000
        && !(s[0] == 0x2001 && (s[1] == 0x0db8 || s[1] == 0))
        && s[0] != 0x2002
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

/// The addresses `url` leads to, if every one of them is on the public internet.
async fn public_addresses(url: &PageUrl) -> Result<Vec<SocketAddr>, String> {
    if !matches!(url.scheme(), "http" | "https") || !url.username().is_empty() || url.password().is_some() {
        return Err(REFUSED.into());
    }
    let host = url.host_str().ok_or(REFUSED)?.trim_start_matches('[').trim_end_matches(']');
    let port = url.port_or_known_default().ok_or(REFUSED)?;
    let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("Could not look up the unsubscribe server: {e}"))?
        .collect();
    if addresses.is_empty() || !addresses.iter().all(|a| is_public(a.ip())) {
        return Err(REFUSED.into());
    }
    Ok(addresses)
}

/// Send the one-click request and return the HTTP status. Redirects are not followed.
#[tauri::command]
pub async fn unsubscribe_one_click(url: String) -> Result<u16, String> {
    let url = PageUrl::parse(&url).map_err(|e| format!("Not a web address: {e}"))?;
    let addresses = public_addresses(&url).await?;
    let host = url.host_str().ok_or(REFUSED)?;

    let client = tauri_plugin_http::reqwest::Client::builder()
        .redirect(tauri_plugin_http::reqwest::redirect::Policy::none())
        .timeout(TIMEOUT)
        // Connect to the addresses just checked, not to whatever a second lookup says
        .resolve_to_addrs(host, &addresses)
        .no_proxy()
        .build()
        .map_err(|e| e.to_string())?;

    let response = client
        .post(url.clone())
        .header("Content-Type", "application/x-www-form-urlencoded")
        .body("List-Unsubscribe=One-Click")
        .send()
        .await
        .map_err(|e| format!("Unsubscribe request failed: {e}"))?;
    Ok(response.status().as_u16())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_public_addresses_from_local_ones() {
        for local in [
            "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "0.0.0.0",
            "100.64.0.1", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1",
            "fd12::1", "::ffff:192.168.1.1", "64:ff9b::7f00:1", "2002:c0a8:101::1", "ff02::1",
        ] {
            assert!(!is_public(local.parse().unwrap()), "{local}");
        }
        for public in ["93.184.216.34", "8.8.8.8", "2606:4700::1111", "64:ff9b::808:808"] {
            assert!(is_public(public.parse().unwrap()), "{public}");
        }
    }

    #[tokio::test]
    async fn refuses_local_addresses_without_connecting() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();

        for url in [
            format!("http://127.0.0.1:{port}/u"),
            format!("http://localhost:{port}/u"),
            format!("http://[::1]:{port}/u"),
            format!("http://2130706433:{port}/u"),
            "http://user:pass@example.com/u".to_string(),
            "file:///c:/windows".to_string(),
        ] {
            assert!(unsubscribe_one_click(url.clone()).await.is_err(), "{url}");
        }

        let connected = tokio::time::timeout(Duration::from_millis(200), listener.accept()).await;
        assert!(connected.is_err(), "a refused address was contacted");
    }
}
