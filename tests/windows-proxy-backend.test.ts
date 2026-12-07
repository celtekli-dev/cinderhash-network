import { describe, expect, it } from "vitest";
import { encodePowerShell, parseBackendOutput, WindowsProxyBackend } from "../src/main/engine/windows-proxy-backend";

const encode = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64");

describe("parseBackendOutput", () => {
  it("normalises present and absent values", () => {
    const output = parseBackendOutput(
      encode({
        AutoConfigURL: "http://127.0.0.1:18964/proxy.pac",
        ProxyEnable: 0,
        ProxyServer: null,
        ProxyOverride: "<local>",
        ConnectionFlags: 13,
        Notified: true,
      }),
    );
    expect(output).toEqual({
      snapshot: {
        autoConfigUrl: "http://127.0.0.1:18964/proxy.pac",
        proxyEnable: 0,
        proxyServer: null,
        proxyOverride: "<local>",
        connectionFlags: 13,
      },
      notified: true,
    });
  });

  it("keeps non-ASCII values intact and tolerates odd registry types", () => {
    const output = parseBackendOutput(
      `${encode({
        AutoConfigURL: "http://örnek.example/p.pac",
        ProxyEnable: "1",
        ProxyServer: 42,
        ProxyOverride: null,
        ConnectionFlags: null,
        Notified: false,
      })}\r\n`,
    );
    expect(output.snapshot).toEqual({
      autoConfigUrl: "http://örnek.example/p.pac",
      proxyEnable: 1,
      proxyServer: null,
      proxyOverride: null,
      connectionFlags: null,
    });
  });

  it("rejects malformed output", () => {
    expect(() => parseBackendOutput("not base64 json")).toThrow();
    expect(() => parseBackendOutput(encode({ AutoConfigURL: null }))).toThrow();
  });

  it("encodes scripts as UTF-16LE base64 for -EncodedCommand", () => {
    expect(Buffer.from(encodePowerShell("ş"), "base64").toString("utf16le")).toBe("ş");
  });
});

describe.runIf(process.platform === "win32")("WindowsProxyBackend (read-only, real registry)", () => {
  it("reads the current Internet Settings without changing them", async () => {
    const snapshot = await new WindowsProxyBackend().read();
    expect(snapshot).toHaveProperty("autoConfigUrl");
    expect(snapshot.connectionFlags === null || Number.isInteger(snapshot.connectionFlags)).toBe(true);
  }, 30_000);
});
