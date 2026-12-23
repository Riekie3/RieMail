import { isPublicWebUrl } from "./publicUrl";

describe("isPublicWebUrl", () => {
  it.each([
    "https://news.example.com/unsubscribe?id=1",
    "http://93.184.216.34/u",
    "https://[2606:4700::1111]/u",
  ])("accepts %s", (url) => {
    expect(isPublicWebUrl(url)).toBe(true);
  });

  it.each([
    "http://localhost:8080/x",
    "http://printer/x",
    "http://nas.local/x",
    "http://router.lan./x",
    "http://127.0.0.1/x",
    "http://2130706433/x",
    "http://0x7f.0.0.1/x",
    "http://192.168.1.1/x",
    "http://10.0.0.5/x",
    "http://172.20.0.1/x",
    "http://169.254.169.254/latest",
    "http://[::1]/x",
    "http://[fe80::1]/x",
    "http://[fd00::1]/x",
    "http://[::ffff:127.0.0.1]/x",
    "https://user:pass@example.com/x",
    "file:///c:/windows",
    "javascript:alert(1)",
    "not a url",
  ])("refuses %s", (url) => {
    expect(isPublicWebUrl(url)).toBe(false);
  });
});
