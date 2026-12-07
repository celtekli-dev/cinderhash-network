export const PAC_PATH = "/proxy.pac";
export const LOOPBACK_HOST = "127.0.0.1";

export function pacUrl(port: number): string {
  return `http://${LOOPBACK_HOST}:${port}${PAC_PATH}`;
}

/** True for a PAC URL that points at our own loopback proxy (any port). */
export function isOwnPacUrl(url: string | null | undefined): boolean {
  return typeof url === "string" && /^http:\/\/127\.0\.0\.1:\d{1,5}\/proxy\.pac$/i.test(url.trim());
}

/**
 * PAC script served to Windows. Written in ES3 so the legacy WinINet/JScript
 * evaluator accepts it. Never calls dnsResolve/isInNet on names, which would
 * trigger a (censored, slow) system DNS lookup for every request.
 * "; DIRECT" makes browsers fall back to a direct connection when the proxy
 * is gone, so a killed app can never leave the user offline.
 */
export function buildPacScript(port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new RangeError("Invalid port");
  return `function FindProxyForURL(url, host) {
  var h = String(host).toLowerCase();
  if (h.charAt(0) == "[") h = h.substring(1, h.length - 1);
  if (h.indexOf(":") != -1) {
    if (h == "::1" || /^f[cd]/.test(h) || /^fe[89ab]/.test(h)) return "DIRECT";
    return "PROXY ${LOOPBACK_HOST}:${port}; DIRECT";
  }
  if (isPlainHostName(h) || h == "localhost" || dnsDomainIs(h, ".localhost") ||
      dnsDomainIs(h, ".local") || dnsDomainIs(h, ".lan") || dnsDomainIs(h, ".home.arpa") ||
      dnsDomainIs(h, ".internal")) {
    return "DIRECT";
  }
  if (/^\\d{1,3}(\\.\\d{1,3}){3}$/.test(h)) {
    if (isInNet(h, "127.0.0.0", "255.0.0.0") || isInNet(h, "10.0.0.0", "255.0.0.0") ||
        isInNet(h, "172.16.0.0", "255.240.0.0") || isInNet(h, "192.168.0.0", "255.255.0.0") ||
        isInNet(h, "169.254.0.0", "255.255.0.0") || isInNet(h, "100.64.0.0", "255.192.0.0") ||
        isInNet(h, "0.0.0.0", "255.0.0.0")) {
      return "DIRECT";
    }
  }
  return "PROXY ${LOOPBACK_HOST}:${port}; DIRECT";
}
`;
}
