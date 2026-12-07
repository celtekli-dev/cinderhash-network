import net from "node:net";

/** Minimal HTTP/1.x request-head parsing for the local proxy. */

export const MAX_HEAD_BYTES = 32 * 1024;

export interface RequestHead {
  method: string;
  target: string;
  version: string;
  headers: Array<[name: string, value: string]>;
}

export interface HostPort {
  host: string;
  port: number;
}

const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*\.?$/i;

/** Index just past the blank line that ends the head, or -1. */
export function findHeadEnd(buf: Buffer): number {
  const index = buf.indexOf("\r\n\r\n");
  return index === -1 ? -1 : index + 4;
}

export function parseRequestHead(head: Buffer): RequestHead | null {
  const lines = head.toString("latin1").split("\r\n");
  const requestLine = lines.shift();
  if (!requestLine) return null;
  const parts = requestLine.split(" ");
  if (parts.length !== 3) return null;
  const [method, target, version] = parts as [string, string, string];
  if (!TOKEN.test(method) || target.length === 0 || !/^HTTP\/1\.[01]$/.test(version)) return null;

  const headers: Array<[string, string]> = [];
  for (const line of lines) {
    if (line === "") continue;
    const colon = line.indexOf(":");
    if (colon <= 0) return null;
    const name = line.slice(0, colon);
    if (!TOKEN.test(name)) return null;
    headers.push([name, line.slice(colon + 1).trim()]);
  }
  return { method: method.toUpperCase(), target, version, headers };
}

export function isValidHost(host: string): boolean {
  return net.isIP(host) !== 0 || HOSTNAME.test(host);
}

function parsePort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Parses an authority such as `example.com:443` or `[2001:db8::1]:443`. */
export function parseAuthority(authority: string, defaultPort?: number): HostPort | null {
  let host: string;
  let portText: string | undefined;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close === -1) return null;
    host = authority.slice(1, close);
    const rest = authority.slice(close + 1);
    if (rest !== "" && !rest.startsWith(":")) return null;
    portText = rest === "" ? undefined : rest.slice(1);
    if (!net.isIPv6(host)) return null;
  } else {
    const colon = authority.lastIndexOf(":");
    if (colon === -1) {
      host = authority;
    } else {
      host = authority.slice(0, colon);
      portText = authority.slice(colon + 1);
    }
  }
  const port = portText === undefined ? (defaultPort ?? null) : parsePort(portText);
  if (port === null || !isValidHost(host)) return null;
  return { host: host.replace(/\.$/, "").toLowerCase(), port };
}

export interface AbsoluteHttpTarget extends HostPort {
  /** origin-form path including query, always starting with "/" */
  path: string;
}

export function parseAbsoluteHttpTarget(target: string): AbsoluteHttpTarget | null {
  if (!/^http:\/\//i.test(target)) return null;
  const rest = target.slice("http://".length);
  const slash = rest.search(/[/?]/);
  const authority = slash === -1 ? rest : rest.slice(0, slash);
  if (authority.includes("@")) return null;
  const hostPort = parseAuthority(authority, 80);
  if (!hostPort) return null;
  let path = slash === -1 ? "/" : rest.slice(slash);
  if (path.startsWith("?")) path = `/${path}`;
  const hash = path.indexOf("#");
  if (hash !== -1) path = path.slice(0, hash);
  return { ...hostPort, path };
}

const HOP_BY_HOP = new Set(["proxy-connection", "proxy-authorization", "keep-alive", "connection", "te", "trailer"]);

/**
 * Turns an absolute-form proxy request into an origin-form request for the
 * upstream server. Forces `Connection: close` (one request per proxied
 * connection, so a reused client connection can never hit the wrong host),
 * except for protocol upgrades such as WebSocket.
 */
export function buildOriginRequest(head: RequestHead, target: AbsoluteHttpTarget): Buffer {
  const connectionTokens = new Set(
    head.headers
      .filter(([name]) => name.toLowerCase() === "connection")
      .flatMap(([, value]) => value.split(",").map((token) => token.trim().toLowerCase())),
  );
  const isUpgrade = connectionTokens.has("upgrade") && head.headers.some(([name]) => name.toLowerCase() === "upgrade");

  const lines = [`${head.method} ${target.path} ${head.version}`];
  let hasHost = false;
  for (const [name, value] of head.headers) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || connectionTokens.has(lower)) {
      if (!(isUpgrade && lower === "upgrade")) continue;
    }
    if (lower === "host") hasHost = true;
    lines.push(`${name}: ${value}`);
  }
  if (!hasHost) {
    const host = net.isIPv6(target.host) ? `[${target.host}]` : target.host;
    lines.splice(1, 0, `Host: ${target.port === 80 ? host : `${host}:${target.port}`}`);
  }
  lines.push(isUpgrade ? "Connection: Upgrade" : "Connection: close");
  return Buffer.from(`${lines.join("\r\n")}\r\n\r\n`, "latin1");
}
