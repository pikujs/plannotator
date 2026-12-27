/**
 * Declarative links: two Inboxes configured with the same `inboxLinkSecret` and an `inboxLinks`
 * peer map auto-link on reconcile, with no manual code. Uses the real door/coordinator on
 * loopback (the test sandbox allows loopback addresses as the kept peer address).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { createInboxDevices } from "./inbox-devices";
import { createInboxMachines, type InboxMachines } from "./inbox-machines";
import { MACHINE_LINKS_PROTOCOL } from "./inbox-peer-link";

const SESSION = "srv_session";
const SECRET = "shared-cluster-secret";
type Json = Record<string, any>;

let root: string;
const cleanups: (() => void)[] = [];
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "plannotator-declarative-links-")); });
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

const readBody = async (req: Request) => ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
const answered = async (run: () => Promise<Response | null>): Promise<Response> => {
  try {
    return (await run()) ?? Response.json({ code: "not_found" }, { status: 404 });
  } catch (error) {
    if (!(error instanceof InboxError)) throw error;
    return Response.json({ error: error.message, code: error.code }, { status: error.code === "validation_error" ? 422 : 409 });
  }
};

function inbox(name: string) {
  const dataDir = join(root, name);
  let port = 0;
  let machines: InboxMachines | null = null;
  const config = { secret: SECRET, peers: {} as Record<string, string[]> };
  const devices = createInboxDevices({
    dataDir,
    serverSession: SESSION,
    port: () => port,
    registry: () => ({ v: 1, pid: process.pid, port, url: "", version: "dev", token: "t".repeat(64), serverSession: SESSION, startedAt: "" }),
    readBody,
    dispatch: async (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/api/inbox/health") return Response.json({ ok: true, inbox_id: machines!.selfId, machine_links: MACHINE_LINKS_PROTOCOL, version: "0.29.58" });
      if (path === "/api/inbox/events") return new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode(`event: hello\ndata: {"cursor":0}\n\n`)) }), { headers: { "Content-Type": "text/event-stream" } });
      if (path === "/api/inbox/threads") return Response.json({ cursor: 0, sections: [], projects: [] });
      return Response.json({ ok: true });
    },
    phones: false,
    inboxLinkSecret: SECRET,
    computerName: () => name,
    machines: () => machines,
  });
  machines = createInboxMachines({
    dataDir,
    serverSession: SESSION,
    computerName: () => name,
    door: devices.machineDoor,
    addressCheckEnv: { PLANNOTATOR_TEST_SANDBOX: "1" },
    linkConfig: () => config,
    windowPort: () => port,
    windowHost: () => "localhost",
    readBody,
    json: (body, status = 200) => Response.json(body, { status }),
    holds: () => false,
    timings: { silenceMs: 60_000, backoffMinMs: 20, backoffMaxMs: 100, requestMs: 2000, sendMs: 2000 },
  });
  const m = machines;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname.startsWith("/api/inbox/device/")) return (await devices.door(req, url, "local")) ?? Response.json({ code: "not_found" }, { status: 404 });
      return answered(() => m.control(req, url.pathname));
    },
  });
  port = server.port as number;
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    m.stop();
    server.stop(true);
  };
  cleanups.push(stop);
  return { name, port, dataDir, config, machines: m, stop };
}

describe("declarative links", () => {
  test("two Inboxes with inboxLinkSecret and inboxLinks auto-link on reconcile", async () => {
    const alpha = inbox("alpha");
    const beta = inbox("beta");
    const alphaUrl = `http://127.0.0.1:${alpha.port}`;
    const betaUrl = `http://127.0.0.1:${beta.port}`;
    alpha.config.peers = { alpha: [alphaUrl], beta: [betaUrl] };
    beta.config.peers = { alpha: [alphaUrl], beta: [betaUrl] };
    await alpha.machines.reconcileDeclarative();
    const alphaPeers = alpha.machines.machinesView().filter((m) => !m.self);
    const betaPeers = beta.machines.machinesView().filter((m) => !m.self);
    expect(alphaPeers).toHaveLength(1);
    expect(betaPeers).toHaveLength(1);
    expect(alphaPeers[0]!.name).toBe("beta");
    expect(betaPeers[0]!.name).toBe("alpha");
    // A second reconcile changes nothing and starts no new pairing.
    await alpha.machines.reconcileDeclarative();
    expect(alpha.machines.machinesView().filter((m) => !m.self)).toHaveLength(1);
    const stored = JSON.parse(readFileSync(join(alpha.dataDir, "inbox", "machines.json"), "utf8")) as { links: Array<{ declared?: string; transport: { kind: string; url: string; aliases?: unknown[] } }> };
    expect(stored.links).toHaveLength(1);
    expect(stored.links[0]!.declared).toBe("beta");
    expect(stored.links[0]!.transport.url).toBe(alpha.config.peers.beta![0]);
  });

  test("a changed address list updates the stored aliases without re-pairing", async () => {
    const alpha = inbox("alpha");
    const beta = inbox("beta");
    const alphaUrl = `http://127.0.0.1:${alpha.port}`;
    const betaUrl = `http://127.0.0.1:${beta.port}`;
    const alias = "192.168.88.99:19433";
    alpha.config.peers = { alpha: [alphaUrl], beta: [betaUrl] };
    beta.config.peers = { alpha: [alphaUrl], beta: [betaUrl] };
    await alpha.machines.reconcileDeclarative();
    alpha.config.peers.beta = [betaUrl, alias];
    await alpha.machines.reconcileDeclarative();
    const stored = JSON.parse(readFileSync(join(alpha.dataDir, "inbox", "machines.json"), "utf8")) as { links: Array<{ transport: { url: string; aliases?: Array<{ kind: string; url: string }> } }> };
    expect(stored.links).toHaveLength(1);
    expect(stored.links[0]!.transport.url).toBe(betaUrl);
    expect(stored.links[0]!.transport.aliases).toEqual([{ kind: "lan", url: `http://${alias}` }]);
  });

  test("a wrong cluster secret at the door is refused", async () => {
    const alpha = inbox("alpha");
    const answer = await fetch(`http://127.0.0.1:${alpha.port}/api/inbox/device/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Mallory", platform: "machine", cluster_secret: "wrong" }),
    });
    expect(answer.status).toBe(401);
  });
});
