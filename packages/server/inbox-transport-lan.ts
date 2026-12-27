/**
 * The LAN transport (inbox-transport.ts): plain HTTP to the other Inbox's
 * device door at `http://<lan address>:<port>/api/inbox/device/<route>`.
 *
 * LAN is trusted: the Inbox serves the window, `/mcp` and the device door on
 * a private/LAN address when `inboxListen` is not loopback (opt-in; the
 * default stays `127.0.0.1`). Only loopback, RFC1918/ULA/link-local addresses
 * and local hostnames are accepted, so a pasted link code cannot make this
 * Inbox send a pairing secret or a token to the public internet.
 *
 * The door stays token-gated exactly as on the tailnet: pairing secret for
 * one route, then a per-machine bearer token; nothing else is given by the
 * address.
 */

import { directFetchInit } from "@plannotator/shared/loopback-proxy";
import type { InboxDoorRequest, InboxPeerTransport, InboxTransportSpec } from "./inbox-transport";
import { DOOR_ACCEPT_ENCODING, decodedAnswer } from "./inbox-transport-tailnet";

const DOOR = "/api/inbox/device/";

/** True for a host a LAN link may name: loopback, private IPv4/IPv6, or a local hostname. */
export function isLanAddressHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (host === "localhost" || host === "::1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    if (!v4.slice(1).every((octet) => Number(octet) <= 255)) return false;
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
  }
  if (host.includes(":")) {
    // ULA (fc00::/7), link-local (fe80::/10), and IPv4-mapped private addresses are not
    // worth parsing fully here; keep the accepted set explicit.
    return /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  }
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(host) || /\.(?:local|lan|internal|home\.arpa)$/.test(host);
}

/**
 * An address as a link code or `--address`/`--back` gave it (`192.168.88.4:19433`), as its HTTP origin; null when
 * unusable. Loopback is only accepted inside the test sandbox, where two Inboxes on one computer stand in for the
 * LAN: outside it, `checkTailnetAddress` owns loopback and its source rules.
 */
export function checkLanAddress(raw: string, env: Record<string, string | undefined> = process.env): string | null {
  const text = raw.trim();
  if (!text) return null;
  const schemed = /^[a-z]+:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(schemed ? text : `http://${text}`);
  } catch {
    return null;
  }
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) return null;
  if (url.protocol !== "http:") return null;
  if (!isLanAddressHost(url.hostname)) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
  if (loopback && !env.PLANNOTATOR_TEST_SANDBOX) return null;
  return url.origin;
}

export function lanTransport(spec: Extract<InboxTransportSpec, { kind: "lan" }>): InboxPeerTransport {
  const origin = spec.url;
  const url = (route: string, search: string) => `${origin}${DOOR}${route}${search}`;
  // A LAN address is reached directly, never through a proxy the shell exports.
  const direct = directFetchInit;
  return {
    spec,
    request: async (route: string, search: string, init: InboxDoorRequest) =>
      decodedAnswer(
        await fetch(
          url(route, search),
          direct({
            method: init.method,
            headers: { "Accept-Encoding": DOOR_ACCEPT_ENCODING, ...init.headers },
            body: init.body ?? undefined,
            signal: init.signal,
            redirect: "error" as const,
          }),
        ),
      ),
    events: (headers: Record<string, string>, search: string, signal: AbortSignal) =>
      fetch(url("events", search), direct({ method: "GET", headers: { Accept: "text/event-stream", ...headers }, signal, redirect: "error" as const })),
    describe: () => new URL(origin).host,
  };
}
