import { describe, expect, test } from "bun:test";
import { checkLanAddress, isLanAddressHost, lanTransport } from "./inbox-transport-lan";
import { openTransport, parseTransportSpec } from "./inbox-transport";

describe("LAN transport addresses", () => {
  test("accepts private IPv4/IPv6 and local hostnames over http, and rejects public hosts or paths", () => {
    for (const host of ["192.168.88.4", "10.0.0.2", "172.16.5.9", "127.0.0.1", "localhost", "pikujs-mini", "pikujs-mini.local"]) {
      expect([host, isLanAddressHost(host)]).toEqual([host, true]);
    }
    expect(isLanAddressHost("8.8.8.8")).toBe(false);
    expect(isLanAddressHost("example.com")).toBe(false);
  });

  test("normalises to an http origin; loopback is refused outside the test sandbox", () => {
    expect(checkLanAddress("192.168.88.4:19433", {})).toBe("http://192.168.88.4:19433");
    expect(checkLanAddress("http://192.168.88.4:19433/", {})).toBe("http://192.168.88.4:19433");
    expect(checkLanAddress("http://192.168.88.4:19433/api", {})).toBeNull();
    expect(checkLanAddress("https://192.168.88.4:19433", {})).toBeNull();
    expect(checkLanAddress("http://user:pw@192.168.88.4:19433", {})).toBeNull();
    expect(checkLanAddress("http://8.8.8.8:19433", {})).toBeNull();
    expect(checkLanAddress("http://127.0.0.1:19433", {})).toBeNull();
    expect(checkLanAddress("http://127.0.0.1:19433", { PLANNOTATOR_TEST_SANDBOX: "1" })).toBe("http://127.0.0.1:19433");
  });

  test("a lan spec's aliases are tried when the primary cannot be reached", async () => {
    const dead = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const deadPort = dead.port as number;
    dead.stop(true);
    const live = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ ok: true }) });
    try {
      const transport = openTransport({
        kind: "lan",
        url: `http://127.0.0.1:${deadPort}`,
        aliases: [{ kind: "lan", url: `http://127.0.0.1:${live.port}` }],
      });
      const answer = await transport.request("health", "", { method: "GET", headers: {}, signal: AbortSignal.timeout(5000) });
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ ok: true });
      expect(transport.describe()).toBe(`127.0.0.1:${live.port}`);
    } finally {
      live.stop(true);
    }
  });

  test("a kept lan spec parses", () => {
    expect(parseTransportSpec({ kind: "lan", url: "http://192.168.88.4:19433", aliases: [{ kind: "lan", url: "http://192.168.88.5:19433" }, { kind: "lan", url: "http://8.8.8.8:1" }] }, "kept")).toEqual({
      kind: "lan",
      url: "http://192.168.88.4:19433",
      aliases: [{ kind: "lan", url: "http://192.168.88.5:19433" }],
    });
    expect(parseTransportSpec({ kind: "lan", url: "http://192.168.88.4:19433" }, "kept")).toEqual({ kind: "lan", url: "http://192.168.88.4:19433" });
    expect(parseTransportSpec({ kind: "lan", url: "http://8.8.8.8:19433" }, "kept")).toBeNull();
  });

  test("lanTransport speaks the door protocol and bypasses shell proxies", async () => {
    const seen: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const route = new URL(req.url).pathname.replace("/api/inbox/device/", "");
        seen.push(route);
        return Response.json({ ok: true, route });
      },
    });
    const keys = ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"] as const;
    const saved = keys.map((key) => [key, process.env[key]] as const);
    try {
      process.env.HTTP_PROXY = "http://127.0.0.1:9";
      process.env.http_proxy = "http://127.0.0.1:9";
      process.env.NO_PROXY = "";
      process.env.no_proxy = "";
      const transport = lanTransport({ kind: "lan", url: `http://127.0.0.1:${server.port}` });
      const answer = await transport.request("health", "", { method: "GET", headers: {}, signal: AbortSignal.timeout(5000) });
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ ok: true, route: "health" });
      expect(seen).toEqual(["health"]);
    } finally {
      server.stop(true);
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
