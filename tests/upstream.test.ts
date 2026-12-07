import { describe, expect, it } from "vitest";
import { isLoopbackOrUnspecified, isPrivateAddress } from "../src/main/engine/upstream";

describe("address classification", () => {
  it.each([
    "127.0.0.1",
    "127.255.0.9",
    "0.0.0.0",
    "0.1.2.3",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:0001",
    "::FFFF:0.0.0.0",
    "64:ff9b::7f00:1",
  ])("treats %s as loopback/unspecified", (address) => {
    expect(isLoopbackOrUnspecified(address)).toBe(true);
  });

  it.each(["1.1.1.1", "128.0.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8", "not-an-ip"])(
    "does not treat %s as loopback",
    (address) => {
      expect(isLoopbackOrUnspecified(address)).toBe(false);
    },
  );

  it.each([
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.1.1",
    "100.64.0.1",
    "::ffff:c0a8:101",
    "fd00::1",
    "fe80::1",
    "64:ff9b::c0a8:101",
    "64:ff9b::10.0.0.5",
    "64:ff9b:1::1",
  ])("treats %s as private", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["172.32.0.1", "8.8.8.8", "100.128.0.1", "2001:4860:4860::8888"])(
    "does not treat %s as private",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );
});
