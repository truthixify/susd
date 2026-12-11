import { afterEach, it, expect, vi } from "vitest";
import { once } from "node:events";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FakeCkbMinter } from "../src/ckb/minter.js";
import { FakeFiberHub } from "../src/fiber/hub.js";
import { peerIdFromPubkey } from "../src/fiber/multiaddr.js";
import { Store } from "../src/store.js";
import { SusdService, standard, type Settings } from "../src/service.js";
import { createApp } from "../src/server/app.js";
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
});
async function start(
  settings: Partial<Settings> = {},
  options: Parameters<typeof createApp>[1] = {},
  live = false,
) {
  const minter = new FakeCkbMinter();
  const address = await minter.issuerAddress(),
    store = new Store();
  const hub = new FakeFiberHub(address);
  const service = new SusdService(
    store,
    live
      ? {
          mode: "live",
          issuerAddress: () => minter.issuerAddress(),
          treasuryBalance: () => minter.treasuryBalance(),
          susdTypeScript: () => minter.susdTypeScript(),
          tokenActivity: () => minter.tokenActivity(),
          mintDrip: minter.mintDrip.bind(minter),
          mintToHub: minter.mintToHub.bind(minter),
        }
      : minter,
    hub,
    { ...standard, ...settings },
  );
  const server = createApp(service, options);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const a = server.address();
  if (!a || typeof a === "string") throw Error();
  const url = "http://127.0.0.1:" + a.port;
  stops.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const get = (path: string) => fetch(url + path);
  const post = (
    path: string,
    b: object,
    headers: Record<string, string> = {},
  ) =>
    fetch(url + path, {
      method: "POST",
      body: JSON.stringify(b),
      headers: { "content-type": "application/json", ...headers },
    });
  return { address, url, get, post, store, minter };
}
const multiaddr =
  "/ip4/8.8.8.8/tcp/8228/p2p/" + peerIdFromPubkey("02" + "13".repeat(32));
it("distinguishes simulation, index failure, and a cached live count", async () => {
  const path = "/api/token/activity";
  const sim = await start();
  expect(await (await sim.get(path)).json()).toEqual({
    total: null,
    recent: [],
  });
  const live = await start({}, {}, true);
  const scan = vi
    .spyOn(live.minter, "tokenActivity")
    .mockRejectedValueOnce(new Error("upstream index error"))
    .mockResolvedValue({
      total: 12,
      recent: [{ txHash: "0x" + "ab".repeat(32), blockNumber: 42n }],
    });
  const clock = vi.spyOn(Date, "now");
  const now = Date.now();
  try {
    clock.mockReturnValue(now);
    const failed = await live.get(path);
    expect(failed.status).toBe(503);
    expect(await failed.json()).toEqual({
      error: "CKB transaction index unavailable",
    });
    clock.mockReturnValue(now + 6000);
    const responses = await Promise.all([live.get(path), live.get(path)]);
    for (const r of responses) {
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({
        total: 12,
        recent: [{ txHash: "0x" + "ab".repeat(32), blockNumber: "42" }],
      });
    }
    expect(scan).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(now + 67000);
    expect((await live.get(path)).status).toBe(200);
    expect(scan).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
  }
});
it("serves metadata, YAML, and configs with privacy headers and gzip", async () => {
  const { get } = await start();
  for (const path of [
    "/api/health",
    "/api/token.json",
    "/api/config",
    "/api/channels",
    "/api/faucet/recent",
  ]) {
    const r = await get(path);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-encoding")).toBe("gzip");
    expect(r.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("permissions-policy")).toContain("camera=()");
    expect(await r.json()).toBeDefined();
  }
  const yaml = await get("/config/fiber-udt.yml");
  expect(yaml.headers.get("content-type")).toMatch(/^text\/yaml/);
  const token = await (await get("/api/token.json")).json();
  expect(await yaml.text()).toBe(token.fiberUdtWhitelistYaml);
  expect(token.typeScript.args.length).toBe(74);
});
it("enforces body, host, origin, mainnet and drip limits over HTTP", async () => {
  const { get, post, address, url } = await start();
  const path = "/api/faucet/drip";
  expect((await post(path, { address: "a".repeat(65536) })).status).toBe(413);
  expect(
    (await post(path, { address }, { Origin: "https://external.test" })).status,
  ).toBe(403);
  const { request } = await import("node:http");
  const code = await new Promise<number | undefined>((ok) =>
    request(url, { headers: { Host: "external.test" } }, (r) => {
      r.resume();
      ok(r.statusCode);
    }).end(),
  );
  expect(code).toBe(403);
  expect((await post(path, { address: "ckb1abc" })).status).toBe(400);
  const responses = await Promise.all([
    post(path, { address }),
    post(path, { address }),
  ]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 429]);
  const rate = responses.find((r) => r.status === 429)!;
  expect(Number(rate.headers.get("Retry-After"))).toBeGreaterThan(43190);
  const denied = await rate.json();
  expect(denied.nextAllowedAt).toBeGreaterThan(Date.now());
  expect(denied.retryAfterSec).toBe(Number(rate.headers.get("Retry-After")));
  const rows = await (await get("/api/faucet/recent")).json();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ address, amountUnits: "50000000000" });
  expect(rows[0]).not.toHaveProperty("ipHash");
});
it("opens inbound channels, rejects duplicates and live private targets", async () => {
  const sim = await start();
  expect((await sim.post("/api/channels/request", { multiaddr })).status).toBe(
    200,
  );
  expect((await sim.post("/api/channels/request", { multiaddr })).status).toBe(
    409,
  );
  expect((await (await sim.get("/api/channels")).json()).channels).toHaveLength(
    1,
  );
  const live = await start({}, {}, true);
  expect(
    (
      await live.post("/api/channels/request", {
        multiaddr: multiaddr.replace("8.8.8.8", "169.254.169.254"),
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await live.post(
        "/api/fiber/test-invoice/0x" + "aa".repeat(32) + "/simulate-pay",
        {},
      )
    ).status,
  ).toBe(403);
});
it("creates, polls, simulates and pays bounded invoices", async () => {
  const { get, post } = await start();
  const path = "/api/fiber/test-invoice";
  const make = async (amountUnits: string) => {
    const r = await post(path, { amountUnits });
    expect(r.status).toBe(200);
    return r.json();
  };
  const i = await make("100000000");
  expect((await (await get(path + "/" + i.paymentHash)).json()).status).toBe(
    "Open",
  );
  expect(
    (await post(path + "/" + i.paymentHash + "/simulate-pay", {})).status,
  ).toBe(200);
  expect((await (await get(path + "/" + i.paymentHash)).json()).status).toBe(
    "Paid",
  );
  expect(
    (
      await post("/api/fiber/pay-test", {
        invoice: (await make("500000000")).invoiceAddress,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await post("/api/fiber/pay-test", {
        invoice: (await make("500000001")).invoiceAddress,
      })
    ).status,
  ).toBe(400);
});
it("gates spending with access code and siteverify, trusting forwarded IP only when configured", async () => {
  const verify = vi.fn<typeof fetch>(async (url, init) => {
    expect(String(url)).toBe(
      "https://challenges.cloudflare.com/turnstile/v0/siteverify",
    );
    const b = new URLSearchParams(String(init?.body));
    expect(b.get("remoteip")).toBe("192.0.2.1");
    return Response.json({ success: b.get("response") === "valid" });
  });
  const { post, address, store } = await start(
    { accessCode: "code", turnstileSecret: "secret" },
    { trustProxy: true, fetchVerify: verify },
  );
  const path = "/api/faucet/drip";
  for (const p of [path, "/api/channels/request", "/api/fiber/pay-test"]) {
    expect((await post(p, {})).status).toBe(401);
    expect((await post(p, { accessCode: "wrong" })).status).toBe(401);
  }
  const headers = {
    "X-SUSD-Access-Code": "code",
    "X-Forwarded-For": "1.1.1.1, 192.0.2.1",
  };
  expect(
    (await post(path, { address, turnstileToken: "bad" }, headers)).status,
  ).toBe(403);
  expect(
    (await post(path, { address, turnstileToken: "valid" }, headers)).status,
  ).toBe(200);
  expect(verify).toHaveBeenCalledTimes(2);
  expect(store.snapshot().drips[0].ipHash).toBe(store.hashIp("192.0.2.1"));
});
it("serves cacheable assets and only the three SPA routes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "susd-web-"));
  try {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "<title>Treasury</title>");
    writeFileSync(join(dir, "assets", "site-abcdefgh.js"), "export default 1");
    const { get, url, post } = await start({}, { webDir: dir });
    for (const path of ["/", "/hub", "/docs"]) {
      const r = await get(path);
      expect(r.headers.get("cache-control")).toBe("no-cache");
      expect(await r.text()).toContain("Treasury");
    }
    const js = await get("/assets/site-abcdefgh.js");
    expect(js.headers.get("cache-control")).toContain("immutable");
    expect(js.headers.get("content-type")).toContain("javascript");
    for (const path of ["/", "/hub", "/docs", "/assets/site-abcdefgh.js"]) {
      for (const encoding of ["identity", "gzip"]) {
        const headers = { "Accept-Encoding": encoding };
        const response = await fetch(url + path, { headers });
        const head = await fetch(url + path, { method: "HEAD", headers });
        expect(head.status).toBe(200);
        for (const name of [
          "content-type",
          "cache-control",
          "content-encoding",
          "content-length",
          "vary",
        ]) {
          expect(head.headers.get(name)).toBe(response.headers.get(name));
        }
        expect(Number(head.headers.get("content-length"))).toBeGreaterThan(0);
        expect(await head.text()).toBe("");
        await response.arrayBuffer();
      }
    }
    expect((await fetch(url + "/absent", { method: "HEAD" })).status).toBe(404);
    const unsupported = await post("/", {});
    expect(unsupported.status).toBe(405);
    expect(unsupported.headers.get("allow")).toBe("GET, HEAD");
    expect((await get("/assets/%2e%2e%2fpackage.json")).status).toBe(400);
    expect((await get("/absent")).status).toBe(404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("serves the builder index as plain text without JavaScript", async () => {
  const { get } = await start({}, { webDir: "www/public" });
  const index = await get("/llms.txt");
  expect(index.status).toBe(200);
  expect(index.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  const markdown = await index.text();
  expect(markdown).toMatch(/^# Sapa USD \(SUSD\)/);
  expect(markdown).toContain("](/api/token.json)");
  expect(markdown).toContain("](/config/fiber-udt.yml)");
});
