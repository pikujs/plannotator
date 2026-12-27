/**
 * Plannotator Inbox: how one Inbox reaches another machine's Inbox
 * (docs/agent-guides/inbox-machines.md). The seam is two calls: one request
 * to the other Inbox's device door, and its event stream. Everything a link
 * does goes through these two; nothing outside a transport's own file knows
 * how the bytes travel.
 *
 * One transport today: `tailnet`, HTTPS over the person's tailnet to the
 * door Tailscale publishes on 8443 (inbox-transport-tailnet.ts). A later one
 * (the relay, or a server reached only over SSH) is one more file and one
 * more `kind` here; the link, the outbox and the routes do not change.
 */

import { tailnetTransport, checkTailnetAddress, type AddressSource } from "./inbox-transport-tailnet";
import { lanTransport, checkLanAddress } from "./inbox-transport-lan";

/** One address a linked machine is reachable on (LAN HTTP or tailnet HTTPS). */
export interface InboxTransportEndpoint {
  kind: "lan" | "tailnet";
  url: string;
}

/**
 * How a link reaches its machine, as `machines.json` keeps it. `url` is the primary endpoint;
 * `aliases` are further endpoints tried in order when the primary cannot be reached (one node on
 * several networks, e.g. its LAN IP at home and its tailnet name when away). Older files have no
 * `aliases`.
 */
export type InboxTransportSpec =
  | { kind: "tailnet"; url: string; aliases?: InboxTransportEndpoint[] }
  | { kind: "lan"; url: string; aliases?: InboxTransportEndpoint[] };

export interface InboxDoorRequest {
  method: "GET" | "POST";
  /** Sent as they are: the link adds `Authorization`, the caller what it forwards. */
  headers: Record<string, string>;
  body?: BodyInit | null;
  signal?: AbortSignal;
}

export interface InboxPeerTransport {
  readonly spec: InboxTransportSpec;
  /** One request to the door: `route` is the door route (`threads`, `messages/msg_…/reply`), `search` its query (`?a=b` or ""). */
  request(route: string, search: string, init: InboxDoorRequest): Promise<Response>;
  /** The door's event stream (`events`), held open until `signal` aborts. */
  events(headers: Record<string, string>, search: string, signal: AbortSignal): Promise<Response>;
  /** Where it reaches, for the person (`mini.tail1234.ts.net:8443`). */
  describe(): string;
}

/** The ordered endpoints a spec names: its primary first, then aliases, without duplicates. */
export function transportEndpoints(spec: InboxTransportSpec): InboxTransportEndpoint[] {
  const out: InboxTransportEndpoint[] = [{ kind: spec.kind, url: spec.url }];
  for (const alias of spec.aliases ?? []) {
    if (!out.some((e) => e.kind === alias.kind && e.url === alias.url)) out.push(alias);
  }
  return out;
}

function singleTransport(endpoint: InboxTransportEndpoint): InboxPeerTransport {
  return endpoint.kind === "tailnet"
    ? tailnetTransport({ kind: "tailnet", url: endpoint.url })
    : lanTransport({ kind: "lan", url: endpoint.url });
}

function replayableBody(body: BodyInit | null | undefined): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body === "string") return true;
  if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return true;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return true;
  if (typeof Blob !== "undefined" && body instanceof Blob) return true;
  return false;
}

export function openTransport(spec: InboxTransportSpec): InboxPeerTransport {
  const endpoints = transportEndpoints(spec);
  if (endpoints.length === 1) return { ...singleTransport(endpoints[0]!), spec };
  let active = 0;
  const order = (): number[] => [active, ...endpoints.map((_, i) => i).filter((i) => i !== active)];
  return {
    spec,
    request: async (route, search, init) => {
      let lastError: unknown;
      for (const index of order()) {
        if (init.signal?.aborted) throw lastError ?? new DOMException("The operation was aborted.", "AbortError");
        try {
          const response = await singleTransport(endpoints[index]!).request(route, search, init);
          active = index;
          return response;
        } catch (error) {
          lastError = error;
          // A stream body cannot be sent twice; everything else may try the next address.
          if (!replayableBody(init.body)) break;
        }
      }
      throw lastError;
    },
    events: async (headers, search, signal) => {
      let lastError: unknown;
      for (const index of order()) {
        if (signal.aborted) throw lastError ?? new DOMException("The operation was aborted.", "AbortError");
        try {
          const response = await singleTransport(endpoints[index]!).events(headers, search, signal);
          active = index;
          return response;
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError;
    },
    describe: () => new URL(endpoints[active]!.url).host,
  };
}

/**
 * A spec checked before a link is opened; null when it is not one. `source` as `checkTailnetAddress` takes it: this
 * Inbox's own `machines.json` is `kept`, so a link made on this computer to an Inbox on its loopback lasts a restart.
 */
function checkedEndpoint(value: unknown, source: AddressSource, env: Record<string, string | undefined>): InboxTransportEndpoint | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as Record<string, unknown>;
  if (entry.kind === "tailnet" && typeof entry.url === "string") {
    const url = checkTailnetAddress(entry.url, source);
    return url ? { kind: "tailnet", url } : null;
  }
  if (entry.kind === "lan" && typeof entry.url === "string") {
    const url = checkLanAddress(entry.url, env);
    return url ? { kind: "lan", url } : null;
  }
  return null;
}

export function parseTransportEndpoint(value: unknown, source: AddressSource, env: Record<string, string | undefined> = process.env): InboxTransportEndpoint | null {
  return checkedEndpoint(value, source, env);
}

export function parseTransportSpec(value: unknown, source: AddressSource, env: Record<string, string | undefined> = process.env): InboxTransportSpec | null {
  if (!value || typeof value !== "object") return null;
  const spec = value as Record<string, unknown>;
  const primary = checkedEndpoint({ kind: spec.kind, url: spec.url }, source, env);
  if (!primary) return null;
  const aliases: InboxTransportEndpoint[] = [];
  if (Array.isArray(spec.aliases)) {
    for (const raw of spec.aliases) {
      const alias = checkedEndpoint(raw, source, env);
      if (alias && !(alias.kind === primary.kind && alias.url === primary.url) && !aliases.some((a) => a.kind === alias.kind && a.url === alias.url)) aliases.push(alias);
    }
  }
  return aliases.length > 0 ? ({ kind: primary.kind, url: primary.url, aliases } as InboxTransportSpec) : ({ kind: primary.kind, url: primary.url } as InboxTransportSpec);
}
