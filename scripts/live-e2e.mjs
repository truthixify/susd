import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ccc } from "@ckb-ccc/core";
import { createFiberForge } from "@truthixify/fiber-forge/sdk";
import { LiveFiberHub } from "../src/fiber/hub.ts";
import { FiberRpc, waitFor, hex } from "../src/fiber/rpc.ts";
import { peerIdFromPubkey } from "../src/fiber/multiaddr.ts";
import { SUSD_UNIT as U } from "../src/susd.ts";
const name = "susd-" + randomUUID().slice(0, 12),
  stateDir = mkdtempSync(join(tmpdir(), "susd-forge-"));
const forge = createFiberForge({ stateDir });
try {
  const layout = await forge.up(
    {
      name,
      nodes: [{ name: "hub" }, { name: "builder" }],
      channels: [],
      funding: { perNodeCkb: 10000 },
    },
    { fnnImage: "nervos/fiber:0.11.0-rc2", onProgress: console.log },
  );
  const [hubNode, builderNode] = layout.nodes;
  const rpc = (n) => new FiberRpc("http://127.0.0.1:" + n.rpcHostPort);
  const client = new ccc.ClientPublicTestnet({
    url: "http://127.0.0.1:" + layout.ckbHostPort,
    fallbacks: [],
  });
  const minted = await forge.issueUdt(name, "hub", 10_000);
  const tx = await client.getTransaction(minted);
  const script = tx.transaction.outputs.find((o) => o.type).type;
  const type = {
    code_hash: script.codeHash,
    hash_type: script.hashType,
    args: script.args,
  };
  const options = { client, devnet: true, allowPrivatePeers: true };
  const hub = new LiveFiberHub(rpc(hubNode), type, options),
    builder = new LiveFiberHub(rpc(builderNode), type, options);
  const st = await hub.status();
  assert.equal(st.susdBalanceUnits, 10000n * U);
  assert.ok(st.ckbShannons > 0n);
  assert.ok(st.nodeId);
  const deposit = await forge.issueUdt(name, "builder", 500);
  assert.equal((await client.getTransaction(deposit))?.status, "committed");
  const builderStatus = await builder.status();
  assert.equal(builderStatus.susdBalanceUnits, 500n * U);
  const builderId = peerIdFromPubkey(builderStatus.nodeId);
  const opened = await hub.openInboundChannel(
    `/ip4/${builderNode.ip}/tcp/8228/p2p/${builderId}`,
    500n * U,
  );
  assert.equal(opened.peerId, builderId);
  const channels = await waitFor(
    async () => {
      await forge.mineBlocks(name, 1);
      return hub.listPublicChannels();
    },
    (c) => c.some((v) => v.state === "ChannelReady"),
    "channel confirmations",
    90_000,
  );
  const channel = channels.find((c) => c.peerId === builderId);
  assert.equal(channel?.isPublic, true);
  assert.equal(channel.localBalanceUnits, 500n * U);
  for (const node of layout.nodes) {
    await waitFor(
      () => rpc(node).call("graph_channels", {}),
      (r) => r.channels.some((c) => c.udt_type_script?.args === type.args),
      "public UDT gossip",
    );
  }
  console.log("Public UDT channel ready on both nodes");
  const start = (await builder.status()).localBalanceUnits;
  const invoice = await builder.createTestInvoice(3n * U);
  const paid = await hub.payTestInvoice(invoice.invoiceAddress, 5n * U);
  assert.equal(paid.status, "Success");
  await waitFor(
    () => builder.status(),
    (s) => s.localBalanceUnits === start + 3n * U,
    "builder balance increase",
  );
  const over = await builder.createTestInvoice(6n * U);
  const ckb = await rpc(builderNode).call("new_invoice", {
    currency: "Fibd",
    amount: hex(U),
    description: "CKB check",
  });
  await assert.rejects(
    hub.payTestInvoice(over.invoiceAddress, 5n * U),
    /amount outside/,
  );
  await assert.rejects(
    hub.payTestInvoice(ckb.invoice_address, 5n * U),
    /exact SUSD/,
  );
  for (const hash of [over.paymentHash, ckb.invoice.data.payment_hash])
    assert.equal((await builder.invoiceStatus(hash)).status, "Open");
  const inbound = await hub.createTestInvoice(U);
  await assert.rejects(
    hub.payTestInvoice(inbound.invoiceAddress, 5n * U),
    /Invoice is addressed to this hub/,
  );
  assert.equal((await hub.invoiceStatus(inbound.paymentHash)).status, "Open");
  assert.equal(
    (await builder.payTestInvoice(inbound.invoiceAddress, 5n * U)).status,
    "Success",
  );
  await waitFor(
    () => hub.invoiceStatus(inbound.paymentHash),
    (r) => r.status === "Paid",
    "hub invoice settlement",
  );
  await waitFor(
    () => builder.status(),
    (s) => s.localBalanceUnits === start + 2n * U,
    "one-unit builder debit",
  );
  const reply = await builder.createTestInvoice(U);
  const returned = await hub.payTestInvoice(reply.invoiceAddress, 5n * U);
  assert.equal(returned.status, "Success");
  assert.equal(returned.paymentHash, reply.paymentHash);
  await waitFor(
    () => builder.invoiceStatus(reply.paymentHash),
    (r) => r.status === "Paid",
    "builder invoice settlement",
  );
  await waitFor(
    () => builder.status(),
    (s) => s.localBalanceUnits === start + 3n * U,
    "one-unit round trip",
  );
  console.log(
    "Bidirectional payments settled, builder balance increased, over-cap and CKB invoices stayed open",
  );
} finally {
  await forge.down(name, { purge: true });
  for (const [cmd, args] of [
    ["ps", ["-a"]],
    ["network", ["ls"]],
    ["volume", ["ls"]],
  ]) {
    const names = execFileSync(
      "docker",
      [cmd, ...args, "--format", "{{.Name" + (cmd === "ps" ? "s" : "") + "}}"],
      { encoding: "utf8" },
    );
    assert.ok(!names.split("\n").some((n) => n.startsWith("forge-" + name)));
  }
  rmSync(stateDir, { recursive: true, force: true });
  console.log("All proof containers, networks and volumes removed");
}
