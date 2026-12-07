import net from "node:net";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { buildPacScript, isOwnPacUrl, pacUrl } from "../src/main/engine/pac";

/** Minimal PAC runtime. isInNet throws on names: the script must never trigger DNS lookups. */
function loadPac(port: number): (host: string) => string {
  const ipToInt = (ip: string): number => ip.split(".").reduce((acc, part) => acc * 256 + Number(part), 0);
  const context = vm.createContext({
    isPlainHostName: (host: string) => !host.includes("."),
    dnsDomainIs: (host: string, domain: string) => host.endsWith(domain),
    isInNet: (host: string, pattern: string, mask: string) => {
      if (!net.isIPv4(host)) throw new Error(`isInNet called with a name: ${host}`);
      const m = ipToInt(mask);
      return (ipToInt(host) & m) >>> 0 === (ipToInt(pattern) & m) >>> 0;
    },
  });
  vm.runInContext(buildPacScript(port), context);
  return (host: string) =>
    vm.runInContext(
      `FindProxyForURL("https://" + ${JSON.stringify(host)} + "/", ${JSON.stringify(host)})`,
      context,
    ) as string;
}

describe("PAC script", () => {
  const find = loadPac(18964);
  const proxied = "PROXY 127.0.0.1:18964; DIRECT";

  it("proxies public hosts with a DIRECT fallback", () => {
    for (const host of ["discord.com", "gateway.discord.gg", "8.8.8.8", "2606:4700::1111", "DISCORD.COM"]) {
      expect(find(host)).toBe(proxied);
    }
  });

  it("keeps local and private destinations direct", () => {
    for (const host of [
      "localhost",
      "printer",
      "nas.local",
      "router.lan",
      "box.home.arpa",
      "app.localhost",
      "127.0.0.1",
      "10.1.2.3",
      "172.20.0.1",
      "192.168.1.10",
      "169.254.1.1",
      "100.64.0.1",
      "::1",
      "[::1]",
      "fe80::1",
      "fd00::1",
    ]) {
      expect(find(host), host).toBe("DIRECT");
    }
  });

  it("does not treat lookalike public addresses as private", () => {
    expect(find("172.32.0.1")).toBe(proxied);
    expect(find("11.0.0.1")).toBe(proxied);
  });

  it("is plain ES3 (no let/const/arrow functions) for the legacy WinINet engine", () => {
    const script = buildPacScript(1234);
    expect(script).not.toMatch(/\b(?:let|const)\b|=>/);
  });

  it("validates the port and recognises its own URL", () => {
    expect(() => buildPacScript(0)).toThrow(RangeError);
    expect(pacUrl(18964)).toBe("http://127.0.0.1:18964/proxy.pac");
    expect(isOwnPacUrl("http://127.0.0.1:5555/proxy.pac")).toBe(true);
    expect(isOwnPacUrl("http://192.168.1.1/proxy.pac")).toBe(false);
    expect(isOwnPacUrl("http://127.0.0.1:5555/other.pac")).toBe(false);
    expect(isOwnPacUrl(null)).toBe(false);
  });
});
