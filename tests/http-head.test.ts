import { describe, expect, it } from "vitest";
import {
  buildOriginRequest,
  findHeadEnd,
  parseAbsoluteHttpTarget,
  parseAuthority,
  parseRequestHead,
} from "../src/main/engine/http-head";

const head = (text: string): Buffer => Buffer.from(text, "latin1");

describe("parseRequestHead", () => {
  it("parses request line and headers", () => {
    const parsed = parseRequestHead(
      head("CONNECT discord.com:443 HTTP/1.1\r\nHost: discord.com:443\r\nUser-Agent: x\r\n\r\n"),
    );
    expect(parsed).toEqual({
      method: "CONNECT",
      target: "discord.com:443",
      version: "HTTP/1.1",
      headers: [
        ["Host", "discord.com:443"],
        ["User-Agent", "x"],
      ],
    });
  });

  it("rejects malformed heads", () => {
    expect(parseRequestHead(head("GET /\r\n\r\n"))).toBeNull();
    expect(parseRequestHead(head("GET / HTTP/2.0\r\n\r\n"))).toBeNull();
    expect(parseRequestHead(head("G@T / HTTP/1.1\r\n\r\n"))).toBeNull();
    expect(parseRequestHead(head("GET / HTTP/1.1\r\nno-colon\r\n\r\n"))).toBeNull();
    expect(parseRequestHead(head("GET / HTTP/1.1\r\nBad Name: x\r\n\r\n"))).toBeNull();
  });

  it("finds the end of the head", () => {
    expect(findHeadEnd(head("GET / HTTP/1.1\r\n\r\nbody"))).toBe(18);
    expect(findHeadEnd(head("GET / HTTP/1.1\r\n"))).toBe(-1);
  });
});

describe("parseAuthority", () => {
  it("parses names, IPv4 and bracketed IPv6", () => {
    expect(parseAuthority("Discord.COM:443")).toEqual({ host: "discord.com", port: 443 });
    expect(parseAuthority("1.2.3.4:8443")).toEqual({ host: "1.2.3.4", port: 8443 });
    expect(parseAuthority("[2001:db8::1]:443")).toEqual({ host: "2001:db8::1", port: 443 });
    expect(parseAuthority("example.com", 80)).toEqual({ host: "example.com", port: 80 });
  });

  it("rejects bad ports and hosts", () => {
    expect(parseAuthority("example.com")).toBeNull();
    expect(parseAuthority("example.com:0")).toBeNull();
    expect(parseAuthority("example.com:65536")).toBeNull();
    expect(parseAuthority("example.com:12ab")).toBeNull();
    expect(parseAuthority("exa mple.com:443")).toBeNull();
    expect(parseAuthority("[not-v6]:443")).toBeNull();
    expect(parseAuthority(":443")).toBeNull();
  });
});

describe("parseAbsoluteHttpTarget", () => {
  it("splits authority and path", () => {
    expect(parseAbsoluteHttpTarget("http://example.com/a/b?c=d#frag")).toEqual({
      host: "example.com",
      port: 80,
      path: "/a/b?c=d",
    });
    expect(parseAbsoluteHttpTarget("http://example.com:8080")).toEqual({ host: "example.com", port: 8080, path: "/" });
    expect(parseAbsoluteHttpTarget("http://example.com?x")).toEqual({ host: "example.com", port: 80, path: "/?x" });
  });

  it("rejects non-http and credentials in the authority", () => {
    expect(parseAbsoluteHttpTarget("https://example.com/")).toBeNull();
    expect(parseAbsoluteHttpTarget("http://user:pw@example.com/")).toBeNull();
    expect(parseAbsoluteHttpTarget("/relative")).toBeNull();
  });
});

describe("buildOriginRequest", () => {
  it("strips proxy and hop-by-hop headers and forces Connection: close", () => {
    const parsed = parseRequestHead(
      head(
        "GET http://example.com/x HTTP/1.1\r\nHost: example.com\r\nProxy-Connection: keep-alive\r\nConnection: keep-alive, X-Custom\r\nX-Custom: 1\r\nAccept: */*\r\n\r\n",
      ),
    );
    const target = parseAbsoluteHttpTarget("http://example.com/x");
    if (!parsed || !target) throw new Error("setup");
    expect(buildOriginRequest(parsed, target).toString("latin1")).toBe(
      "GET /x HTTP/1.1\r\nHost: example.com\r\nAccept: */*\r\nConnection: close\r\n\r\n",
    );
  });

  it("keeps WebSocket upgrades intact and adds a missing Host", () => {
    const parsed = parseRequestHead(
      head("GET http://example.com:8080/ws HTTP/1.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"),
    );
    const target = parseAbsoluteHttpTarget("http://example.com:8080/ws");
    if (!parsed || !target) throw new Error("setup");
    expect(buildOriginRequest(parsed, target).toString("latin1")).toBe(
      "GET /ws HTTP/1.1\r\nHost: example.com:8080\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n",
    );
  });
});
