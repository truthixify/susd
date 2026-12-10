import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { ccc } from "@ckb-ccc/core";
import { FakeCkbMinter, LiveCkbMinter, readPrivateFile } from "./ckb/minter.js";
import { FakeFiberHub, LiveFiberHub } from "./fiber/hub.js";
import { FiberRpc } from "./fiber/rpc.js";
import { parseMultiaddr } from "./fiber/multiaddr.js";
import { Store } from "./store.js";
import { SusdService, standard } from "./service.js";
import { createApp } from "./server/app.js";
import { PUDGE_GENESIS_HASH } from "./susd.js";
export function settingsFromEnv(e: NodeJS.ProcessEnv) {
  const n = (key: string, fallback: bigint | number) => {
    const v = e["SUSD_" + key] ?? String(fallback);
    if (!/^\d+$/.test(v)) throw new Error("Invalid SUSD_" + key);
    return BigInt(v);
  };
  const positive = (key: string, d: number) => {
    const v = Number(n(key, d));
    if (!Number.isSafeInteger(v) || v < 1)
      throw new Error("Invalid SUSD_" + key);
    return v;
  };
  const d = standard.limits;
  const pingMax = n("PING_MAX_UNITS", standard.pingMax);
  if (pingMax > standard.pingMax || pingMax === 0n)
    throw new Error("SUSD_PING_MAX_UNITS must be within the 5 SUSD cap");
  return {
    ...standard,
    limits: {
      addressCooldown: positive("DRIP_ADDR_COOLDOWN_SEC", d.addressCooldown),
      dripIpMax: positive("DRIP_IP_MAX", d.dripIpMax),
      dripIpWindow: positive("DRIP_IP_WINDOW_SEC", d.dripIpWindow),
      dripDaily: positive("DRIP_DAILY_CAP", d.dripDaily),
      channelIpCooldown: positive(
        "CHANNEL_IP_COOLDOWN_SEC",
        d.channelIpCooldown,
      ),
      channelDaily: positive("CHANNEL_DAILY_CAP", d.channelDaily),
      payIpMax: positive("PING_IP_MAX", d.payIpMax),
      payIpWindow: positive("PING_IP_WINDOW_SEC", d.payIpWindow),
    },
    dripUnits: n("DRIP_UNITS", standard.dripUnits),
    channelUnits: n("CHANNEL_UNITS", standard.channelUnits),
    minCkbReserve: n("MIN_CKB_RESERVE_SHANNONS", standard.minCkbReserve),
    minHubReserve: n("MIN_HUB_SUSD_RESERVE", standard.minHubReserve),
    pingMax,
    accessCode: e.SUSD_ACCESS_CODE ?? "",
    turnstileSecret: e.SUSD_TURNSTILE_SECRET ?? "",
    turnstileSiteKey: e.SUSD_TURNSTILE_SITE_KEY ?? "",
    hubMultiaddr: e.SUSD_HUB_MULTIADDR ?? "",
    allowPrivatePeers: e.SUSD_ALLOW_PRIVATE_PEERS === "1",
  };
}
export async function startCli(args = process.argv.slice(2), e = process.env) {
  const { values: v } = parseArgs({
    args,
    options: {
      sim: { type: "boolean" },
      live: { type: "boolean" },
      host: { type: "string" },
      port: { type: "string" },
      "data-dir": { type: "string" },
      "ckb-rpc": { type: "string" },
      "fiber-rpc": { type: "string" },
      "issuer-key-file": { type: "string" },
      "fiber-token-file": { type: "string" },
      origin: { type: "string" },
      "hub-multiaddr": { type: "string" },
      "trust-proxy": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (v.help) {
    console.log(
      "susd [--sim | --live] [--host HOST] [--port PORT] [--data-dir DIR] [--ckb-rpc URL] [--fiber-rpc URL] [--issuer-key-file FILE] [--fiber-token-file FILE] [--origin URL] [--hub-multiaddr ADDR] [--trust-proxy]",
    );
    return;
  }
  if (v.sim && v.live) throw new Error("Choose one server mode");
  const host = v.host ?? e.SUSD_HOST ?? "127.0.0.1",
    port = Number(v.port ?? e.SUSD_PORT ?? 4190);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error("Invalid port");
  const settings = settingsFromEnv(e);
  settings.hubMultiaddr = v["hub-multiaddr"] ?? settings.hubMultiaddr;
  if (settings.hubMultiaddr) parseMultiaddr(settings.hubMultiaddr);
  const clientFactory = () =>
    new ccc.ClientPublicTestnet({
      url: v["ckb-rpc"] ?? e.SUSD_CKB_RPC ?? "https://testnet.ckbapp.dev/",
      fallbacks: [],
    });
  const client = clientFactory();
  if (
    v.live &&
    (await client.getHeaderByNumber(0))?.hash !== PUDGE_GENESIS_HASH
  )
    throw new Error("Live mode requires Pudge genesis");
  const minter = v.live
    ? new LiveCkbMinter({
        keyFile: v["issuer-key-file"] ?? e.SUSD_ISSUER_KEY_FILE,
        clientFactory,
        minReserve: settings.minCkbReserve,
      })
    : new FakeCkbMinter(undefined, settings.minCkbReserve);
  const type = await minter.susdTypeScript();
  const hub = v.live
    ? new LiveFiberHub(
        new FiberRpc(
          v["fiber-rpc"] ?? e.SUSD_FIBER_RPC ?? "http://127.0.0.1:8227",
          readPrivateFile(
            v["fiber-token-file"] ?? e.SUSD_FIBER_TOKEN_FILE ?? "",
          ),
        ),
        type,
        {
          client,
          minReserve: settings.minHubReserve,
          allowPrivatePeers: settings.allowPrivatePeers,
        },
      )
    : new FakeFiberHub(
        await minter.issuerAddress(),
        undefined,
        settings.minHubReserve,
      );
  const dataDir =
    v["data-dir"] ?? e.SUSD_DATA_DIR ?? resolve(".sandbox", minter.mode);
  const service = new SusdService(new Store(dataDir), minter, hub, settings);
  const server = createApp(service, {
    host,
    origin: v.origin ?? e.SUSD_ORIGIN,
    trustProxy: v["trust-proxy"] ?? e.SUSD_TRUST_PROXY === "1",
  });
  server.listen(port, host, () => {
    const a = server.address();
    console.log(
      `SUSD ${service.mode} · http://${host}:${typeof a === "object" && a ? a.port : port}\nSUSD type.args ${type.args}`,
    );
  });
  for (const signal of ["SIGTERM", "SIGINT"])
    process.once(signal, () => server.close());
}
