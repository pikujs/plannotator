import { describe, expect, test } from "bun:test";
import { resolveInboxLanAddress, resolveInboxListen, resolveInboxLinkSecret, resolveInboxLinks, isLoopbackInboxListen } from "./config";

describe("Inbox listen and LAN address settings", () => {
  test("defaults to loopback, and accepts 0.0.0.0 or a LAN IP; invalid values fall back", () => {
    expect(resolveInboxListen({}, {})).toBe("127.0.0.1");
    expect(resolveInboxListen({ inboxListen: "0.0.0.0" }, {})).toBe("0.0.0.0");
    expect(resolveInboxListen({}, { PLANNOTATOR_INBOX_LISTEN: "192.168.88.4" })).toBe("192.168.88.4");
    expect(resolveInboxListen({ inboxListen: "not an address" }, {})).toBe("127.0.0.1");
    expect(isLoopbackInboxListen("127.0.0.1")).toBe(true);
    expect(isLoopbackInboxListen("localhost")).toBe(true);
    expect(isLoopbackInboxListen("0.0.0.0")).toBe(false);
    expect(isLoopbackInboxListen("192.168.88.4")).toBe(false);
  });

  test("declarative link secret and peer map", () => {
    expect(resolveInboxLinkSecret({}, {})).toBeUndefined();
    expect(resolveInboxLinkSecret({ inboxLinkSecret: " s " }, {})).toBe("s");
    expect(resolveInboxLinkSecret({ inboxLinkSecret: "s" }, { PLANNOTATOR_INBOX_LINK_SECRET: "env" })).toBe("env");
    expect(resolveInboxLinks({ inboxLinks: { alpha: ["192.168.88.4:19433", " "], bad: "x" as never, beta: ["10.0.0.2:19433"] }, })).toEqual({ alpha: ["192.168.88.4:19433"], beta: ["10.0.0.2:19433"] });
  });

  test("the advertised LAN host comes from env, else config, else undefined", () => {
    expect(resolveInboxLanAddress({}, {})).toBeUndefined();
    expect(resolveInboxLanAddress({ inboxLanAddress: "192.168.88.4" }, {})).toBe("192.168.88.4");
    expect(resolveInboxLanAddress({ inboxLanAddress: "192.168.88.4" }, { PLANNOTATOR_INBOX_LAN_ADDRESS: "192.168.88.12" })).toBe("192.168.88.12");
    expect(resolveInboxLanAddress({ inboxLanAddress: "http://192.168.88.4:19433" }, {})).toBeUndefined();
  });
});
