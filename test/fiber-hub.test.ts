import { it, expect, vi } from "vitest";
import { ccc } from "@ckb-ccc/core";
import { LiveFiberHub, FakeFiberHub } from "../src/fiber/hub.js";
import { FiberRpc } from "../src/fiber/rpc.js";
import { peerIdFromPubkey } from "../src/fiber/multiaddr.js";
import { testnetClient } from "../src/ckb/minter.js";
import { buildSusdTypeScript, cccScript, SUSD_UNIT as U } from "../src/susd.js";
const pubkey = "03" + "14".repeat(32),
  address = "/ip4/8.8.8.8/tcp/8228/p2p/" + peerIdFromPubkey(pubkey),
  type = buildSusdTypeScript("0x" + "01".repeat(32));
it("opens a simulated channel once and settles only valid, bounded invoices", async () => {
  const h = new FakeFiberHub("ckt");
  await h.openInboundChannel(address, 500n * U);
  await expect(h.openInboundChannel(address, U)).rejects.toThrow("already");
  expect((await h.status()).activeChannels).toBe(1);
  const large = await h.createTestInvoice(6n * U);
  await expect(h.payTestInvoice(large.invoiceAddress, 5n * U)).rejects.toThrow(
    "amount",
  );
  await expect(h.payTestInvoice("fib1bad", U)).rejects.toThrow("simulated");
  const i = await h.createTestInvoice(U);
  expect((await h.invoiceStatus(i.paymentHash)).status).toBe("Open");
  expect((await h.payTestInvoice(i.invoiceAddress, U)).status).toBe("Success");
  expect((await h.invoiceStatus(i.paymentHash)).status).toBe("Paid");
});
function transport(
  handler: (method: string, param: Record<string, unknown>) => unknown,
) {
  return vi.fn<typeof fetch>(async (_, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer private",
    );
    const { id, method, params } = JSON.parse(String(init?.body));
    return Response.json({ id, result: handler(method, params[0]) });
  });
}
it("verifies testnet currency, exact molecule script and amount before a capped send", async () => {
  const binary = ccc.hexFrom(cccScript(type).toBytes());
  let script: string | undefined = binary,
    payee = pubkey,
    amount = "0x01",
    currency = "Fibt";
  let sends = 0;
  const fetcher = transport((method, p) => {
    if (method === "parse_invoice")
      return {
        invoice: {
          currency,
          amount,
          data: {
            payment_hash: "h",
            attrs: [
              { payee_public_key: payee },
              ...(script ? [{ udt_script: script }] : []),
            ],
          },
        },
      };
    if (method === "node_info") return { pubkey };
    expect(method).toBe("send_payment");
    expect(p.max_fee_amount).toBe("0x989680");
    sends++;
    return { payment_hash: "h", status: "Success", fee: "0x0" };
  });
  const hub = new LiveFiberHub(
    new FiberRpc("http://local", "private", fetcher),
    type,
  );
  for (const v of [undefined, "0x00"]) {
    script = v;
    await expect(hub.payTestInvoice("i", 5n)).rejects.toThrow("exact");
  }
  script = binary;
  for (const n of ["0x0", "0x06"]) {
    amount = n;
    await expect(hub.payTestInvoice("i", 5n)).rejects.toThrow("amount");
  }
  amount = "0x1";
  currency = "Fibd";
  await expect(hub.payTestInvoice("i", 5n)).rejects.toThrow("currency");
  expect(sends).toBe(0);
  currency = "Fibt";
  await expect(hub.payTestInvoice("i", 5n)).rejects.toThrow(
    "Pay it from your own Fiber node",
  );
  expect(sends).toBe(0);
  payee = "02" + "32".repeat(32);
  expect(await hub.payTestInvoice("i", 5n)).toMatchObject({
    amountUnits: 1n,
    status: "Success",
  });
  expect(sends).toBe(1);
});
it("checks pending and private channels before opening and redacts transport failures", async () => {
  const client = testnetClient();
  vi.spyOn(client, "getBalanceSingle").mockResolvedValue(1n);
  vi.spyOn(client, "findCellsByLock").mockImplementation(async function* () {
    yield ccc.Cell.from({
      cellOutput: {
        capacity: 1n,
        lock: cccScript(type),
        type: cccScript(type),
      },
      outputData: "0xff" + "00".repeat(15),
      outPoint: { txHash: "0x" + "00".repeat(32), index: 0 },
    });
  });
  const fetcher = transport((method) => {
    switch (method) {
      case "node_info":
        return {
          pubkey,
          addresses: [address],
          default_funding_lock_script: type,
          udt_cfg_infos: [],
        };
      case "list_peers":
        return { peers: [{ pubkey }] };
      case "list_channels":
        return {
          channels: [
            {
              pubkey,
              state: { state_name: "NegotiatingFunding" },
              is_public: false,
              funding_udt_type_script: type,
            },
          ],
        };
      default:
        throw Error();
    }
  });
  const h = new LiveFiberHub(
    new FiberRpc("http://local", "private", fetcher),
    type,
    { client, minReserve: 0n },
  );
  expect(await h.listPublicChannels()).toEqual([]);
  await expect(h.openInboundChannel(address, 10n)).rejects.toThrow("already");
  const r = new FiberRpc("http://private.host", "token", async () => {
    throw Error("private.host/token");
  });
  await expect(r.call("node_info")).rejects.toThrow(
    /^Fiber RPC failed \(node_info\)$/,
  );
});
