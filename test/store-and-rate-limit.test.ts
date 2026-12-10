import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { Store } from "../src/store.js";
import {
  defaults,
  activePeer,
  checkRate,
  rateRules,
  recordRate,
} from "../src/rate-limit.js";
it("reloads atomic records, preserves bigint and stable private IP hashes", () => {
  const dir = mkdtempSync(join(tmpdir(), "susd-"));
  try {
    const store = new Store(dir),
      ipHash = store.hashIp("192.0.2.1");
    store.update((s) =>
      s.invoicePings.push({
        id: "1",
        amountUnits: 2n ** 80n,
        ipHash,
        createdAt: 0,
        direction: "send",
        paymentHash: "hash",
        status: "Open",
      }),
    );
    const next = new Store(dir);
    expect(next.snapshot()).toEqual(store.snapshot());
    expect(next.hashIp("192.0.2.1")).toBe(ipHash);
    expect(ipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(readFileSync(join(dir, "state.json"), "utf8")).not.toContain(
      "192.0.2.1",
    );
    expect(statSync(dir).mode & 511).toBe(448);
    expect(statSync(join(dir, "state.json")).mode & 511).toBe(384);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("serializes work even after failures", async () => {
  const store = new Store();
  const trace: number[] = [];
  await Promise.allSettled(
    [0, 1, 2].map((i) =>
      store.exclusive(async () => {
        trace.push(i);
        await Promise.resolve();
        trace.push(i);
        if (i === 1) throw Error();
      }),
    ),
  );
  expect(trace).toEqual([0, 0, 1, 1, 2, 2]);
});
it("applies address, IP and global windows, computing the next allowed instant", () => {
  const s = new Store().snapshot();
  const rules = (addr: string, ip: string) =>
    rateRules({ kind: "drip", lockHash: addr }, ip, {
      ...defaults,
      dripDaily: 4,
    });
  recordRate(s, rules("a", "x"), 100);
  expect(checkRate(s, rules("a", "y"), 501)).toMatchObject({
    allowed: false,
    retryAfterSec: 43200,
    nextAllowedAt: 43200100,
  });
  for (const addr of ["b", "c"]) recordRate(s, rules(addr, "x"), 200);
  expect(checkRate(s, rules("d", "x"), 500)).toMatchObject({
    reason: "ip drip limit reached",
  });
  expect(checkRate(s, rules("d", "y"), 500)).toEqual({ allowed: true });
  recordRate(s, rules("d", "y"), 500);
  expect(checkRate(s, rules("e", "z"), 600)).toMatchObject({
    reason: "global drip limit reached",
    nextAllowedAt: 86400100,
  });
  recordRate(s, rules("f", "x"), 86401000);
  expect(s.rateEvents).toHaveLength(3);
});
it("isolates channel and payment quotas and checks active peer requests", () => {
  const s = new Store().snapshot();
  const channel = rateRules({ kind: "channel", peerId: "a" }, "h", {
    ...defaults,
    channelDaily: 1,
  });
  recordRate(s, channel, 0);
  expect(checkRate(s, channel, 1000)).toMatchObject({ retryAfterSec: 86399 });
  expect(
    checkRate(
      s,
      rateRules({ kind: "channel", peerId: "b" }, "h2", {
        ...defaults,
        channelDaily: 1,
      }),
      1000,
    ),
  ).toMatchObject({ reason: "global channel limit reached" });
  const pay = rateRules({ kind: "paytest" }, "h", defaults);
  expect(checkRate(s, pay, 0).allowed).toBe(true);
  for (let i = 0; i < 5; i++) recordRate(s, pay, i);
  expect(checkRate(s, pay, 500)).toMatchObject({ retryAfterSec: 3600 });
  s.channelRequests.push({
    id: "1",
    peerId: "a",
    channelId: "c",
    multiaddr: "m",
    fundingUnits: 10n,
    ipHash: "h",
    createdAt: 0,
    status: "opening",
  });
  expect(activePeer(s, "a")).toBe(true);
  s.channelRequests[0].status = "CLOSED";
  expect(activePeer(s, "a")).toBe(false);
});
