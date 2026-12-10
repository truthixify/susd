import { ccc } from "@ckb-ccc/core";
import { randomBytes, createHash } from "node:crypto";
import { testnetClient } from "../ckb/minter.js";
import { cccScript, SUSD_UNIT as U, type UdtScript } from "../susd.js";
import { SerialQueue, type Mode } from "../store.js";
import {
  parseMultiaddr,
  assertPublicPeerTarget,
  peerIdFromPubkey,
} from "./multiaddr.js";
import { FiberRpc, fromHex, hex, waitFor } from "./rpc.js";
export interface PublicChannelSummary {
  channelId: string;
  peerId: string;
  state: string;
  localBalanceUnits: bigint;
  remoteBalanceUnits: bigint;
  isPublic: boolean;
}
export interface HubStatus {
  nodeId: string;
  multiaddrs: string[];
  name: string;
  connectedPeers: number;
  activeChannels: number;
  localBalanceUnits: bigint;
  remoteBalanceUnits: bigint;
  ckbAddress: string;
  ckbShannons: bigint;
  susdBalanceUnits: bigint;
  autoAcceptAmount: bigint;
}
export interface HubInvoice {
  invoiceAddress: string;
  paymentHash: string;
  amountUnits: bigint;
  expiresAt: number;
}
export type InvoiceState =
  "Open" | "Received" | "Paid" | "Cancelled" | "Expired";
export interface FiberHub {
  mode: Mode;
  status(): Promise<HubStatus>;
  listPublicChannels(): Promise<PublicChannelSummary[]>;
  openInboundChannel(
    address: string,
    units: bigint,
  ): Promise<{ peerId: string; temporaryChannelId: string }>;
  createTestInvoice(units: bigint, memo?: string): Promise<HubInvoice>;
  invoiceStatus(
    hash: string,
  ): Promise<{ paymentHash: string; status: InvoiceState }>;
  payTestInvoice(
    invoice: string,
    max: bigint,
  ): Promise<{
    paymentHash: string;
    amountUnits: bigint;
    status: string;
    feeUnits: bigint;
  }>;
}
interface NodeInfo {
  pubkey: string;
  addresses: string[];
  node_name: string | null;
  default_funding_lock_script: UdtScript;
  udt_cfg_infos: { script: UdtScript; auto_accept_amount: string }[];
}
interface Channel {
  channel_id: string;
  pubkey: string;
  state: { state_name: string };
  local_balance: string;
  remote_balance: string;
  is_public: boolean;
  funding_udt_type_script?: UdtScript;
}
interface Invoice {
  currency: string;
  amount: string;
  data: {
    timestamp: string;
    payment_hash: string;
    attrs: {
      udt_script?: string;
      expiry_time?: string;
      payee_public_key?: string;
    }[];
  };
}
interface Payment {
  payment_hash: string;
  status: string;
  fee: string;
}
function match(a: UdtScript | undefined, b: UdtScript) {
  return (
    a?.code_hash === b.code_hash &&
    a.hash_type === b.hash_type &&
    a.args === b.args
  );
}
function totals(channels: PublicChannelSummary[]) {
  const ready = channels.filter((c) => c.state === "ChannelReady");
  return {
    activeChannels: ready.length,
    localBalanceUnits: ready.reduce((n, c) => n + c.localBalanceUnits, 0n),
    remoteBalanceUnits: ready.reduce((n, c) => n + c.remoteBalanceUnits, 0n),
  };
}
function bounded(n: bigint, max: bigint) {
  if (n <= 0n || n > max)
    throw new Error("Invoice amount outside the allowed range");
}
function checkFunding(balance: bigint, n: bigint, reserve: bigint) {
  if (n <= 0n || balance - n < reserve)
    throw new Error("Insufficient hub SUSD reserve");
}
export async function hubBalances(
  client: ccc.Client,
  lock: ccc.Script,
  asset: UdtScript,
) {
  const type = cccScript(asset);
  let susdBalanceUnits = 0n;
  for await (const cell of client.findCellsByLock(lock, type)) {
    if (cell.cellOutput.type?.eq(type) && cell.outputData.length >= 34)
      susdBalanceUnits += ccc.numLeFromBytes(cell.outputData.slice(0, 34));
  }
  return {
    ckbAddress: ccc.Address.fromScript(lock, client).toString(),
    ckbShannons: await client.getBalanceSingle(lock),
    susdBalanceUnits,
  };
}
export class LiveFiberHub implements FiberHub {
  readonly mode = "live";
  private queue = new SerialQueue();
  private client: ccc.Client;
  constructor(
    private rpc: FiberRpc,
    private type: UdtScript,
    private options: {
      client?: ccc.Client;
      allowPrivatePeers?: boolean;
      minReserve?: bigint;
      devnet?: boolean;
    } = {},
  ) {
    this.client = options.client ?? testnetClient();
  }
  private async channels(pubkey?: string) {
    const { channels } = await this.rpc.call<{ channels: Channel[] }>(
      "list_channels",
      pubkey ? { pubkey } : {},
    );
    return channels.filter(
      (c) =>
        match(c.funding_udt_type_script, this.type) &&
        c.state.state_name !== "Closed",
    );
  }
  async listPublicChannels() {
    return (await this.channels())
      .filter((c) => c.is_public)
      .map((c) => ({
        channelId: c.channel_id,
        peerId: peerIdFromPubkey(c.pubkey),
        state: c.state.state_name,
        localBalanceUnits: fromHex(c.local_balance),
        remoteBalanceUnits: fromHex(c.remote_balance),
        isPublic: c.is_public,
      }));
  }
  private peers() {
    return this.rpc.call<{ peers: { pubkey: string }[] }>("list_peers");
  }
  async status() {
    const [info, { peers }, channels] = await Promise.all([
      this.rpc.call<NodeInfo>("node_info"),
      this.peers(),
      this.listPublicChannels(),
    ]);
    const balances = await hubBalances(
      this.client,
      cccScript(info.default_funding_lock_script),
      this.type,
    );
    return {
      nodeId: info.pubkey,
      multiaddrs: info.addresses,
      name: info.node_name ?? "SUSD Treasury",
      connectedPeers: peers.length,
      ...totals(channels),
      ...balances,
      autoAcceptAmount: fromHex(
        info.udt_cfg_infos.find((c) => match(c.script, this.type))
          ?.auto_accept_amount ?? "0x0",
      ),
    };
  }
  openInboundChannel(address: string, units: bigint) {
    return this.queue.exclusive(async () => {
      const parsed = parseMultiaddr(address),
        pinned = await assertPublicPeerTarget(parsed, this.options);
      const byId = (peers: { pubkey: string }[]) =>
        peers.find((p) => peerIdFromPubkey(p.pubkey) === parsed.peerId);
      checkFunding(
        (await this.status()).susdBalanceUnits,
        units,
        this.options.minReserve ?? 5000n * U,
      );
      let peer = byId((await this.peers()).peers);
      if (!peer) {
        await this.rpc.call("connect_peer", { address: pinned });
        peer = await waitFor(
          async () => byId((await this.peers()).peers),
          Boolean,
          "peer handshake",
        );
      }
      if (!peer) throw new Error("Peer handshake failed");
      if ((await this.channels(peer.pubkey)).length)
        throw new Error("Peer already has an active or pending SUSD channel");
      const opened = await this.rpc.call<{ temporary_channel_id: string }>(
        "open_channel",
        {
          pubkey: peer.pubkey,
          public: true,
          funding_amount: hex(units),
          funding_udt_type_script: this.type,
        },
      );
      return {
        peerId: parsed.peerId,
        temporaryChannelId: opened.temporary_channel_id,
      };
    });
  }
  private get currency() {
    return this.options.devnet ? "Fibd" : "Fibt";
  }
  async createTestInvoice(amountUnits: bigint, memo = "SUSD routing test") {
    bounded(amountUnits, 50n * U);
    const r = await this.rpc.call<{
      invoice_address: string;
      invoice: Invoice;
    }>("new_invoice", {
      currency: this.currency,
      amount: hex(amountUnits),
      description: memo,
      expiry: "0x384",
      udt_type_script: this.type,
    });
    return {
      invoiceAddress: r.invoice_address,
      paymentHash: r.invoice.data.payment_hash,
      amountUnits,
      expiresAt: Number(fromHex(r.invoice.data.timestamp)) + 900000,
    };
  }
  async invoiceStatus(paymentHash: string) {
    const { status } = await this.rpc.call<{ status: InvoiceState }>(
      "get_invoice",
      { payment_hash: paymentHash },
    );
    if (!["Open", "Received", "Paid", "Cancelled", "Expired"].includes(status))
      throw new Error("Unknown Fiber invoice state");
    return { paymentHash, status };
  }
  async payTestInvoice(invoice: string, max: bigint) {
    const { invoice: decoded } = await this.rpc.call<{ invoice: Invoice }>(
      "parse_invoice",
      { invoice },
    );
    if (decoded.currency !== this.currency)
      throw new Error("Invoice currency does not match the network");
    const scripts = decoded.data.attrs.filter(
      (a) => a.udt_script !== undefined,
    );
    if (
      scripts.length !== 1 ||
      scripts[0].udt_script !== ccc.hexFrom(cccScript(this.type).toBytes())
    )
      throw new Error("Invoice must use the exact SUSD asset");
    const amountUnits = fromHex(decoded.amount);
    bounded(amountUnits, max);
    const payee = decoded.data.attrs.find(
      (attr) => attr.payee_public_key,
    )?.payee_public_key;
    if (payee && payee === (await this.rpc.call<NodeInfo>("node_info")).pubkey)
      throw new Error(
        "Invoice is addressed to this hub. Pay it from your own Fiber node with outbound SUSD.",
      );
    let p = await this.rpc.call<Payment>("send_payment", {
      invoice,
      max_fee_amount: hex(U / 10n),
    });
    if (!["Success", "Failed"].includes(p.status))
      p = await waitFor(
        () =>
          this.rpc.call<Payment>("get_payment", {
            payment_hash: decoded.data.payment_hash,
          }),
        (v) => ["Success", "Failed"].includes(v.status),
        "payment settlement",
      );
    if (p.status !== "Success") throw new Error("Fiber payment failed");
    return {
      paymentHash: p.payment_hash,
      amountUnits,
      feeUnits: fromHex(p.fee),
      status: p.status,
    };
  }
}
export class FakeFiberHub implements FiberHub {
  readonly mode = "simulated";
  private channels: PublicChannelSummary[] = [];
  private invoices = new Map<string, HubInvoice & { status: InvoiceState }>();
  private count = 0;
  private nodeId = "02" + "11".repeat(32);
  constructor(
    private ckbAddress: string,
    private balance = 100_000n * U,
    private reserve = 5000n * U,
  ) {}
  async status() {
    return {
      nodeId: this.nodeId,
      multiaddrs: [
        "/dns4/hub.example.test/tcp/8228/p2p/" + peerIdFromPubkey(this.nodeId),
      ],
      name: "SUSD Development Hub",
      connectedPeers: this.channels.length,
      ...totals(this.channels),
      ckbAddress: this.ckbAddress,
      ckbShannons: 10000n * U,
      susdBalanceUnits: this.balance,
      autoAcceptAmount: 0n,
    };
  }
  async listPublicChannels() {
    return structuredClone(this.channels);
  }
  async openInboundChannel(address: string, units: bigint) {
    const { peerId } = parseMultiaddr(address);
    if (this.channels.some((c) => c.peerId === peerId))
      throw new Error("Peer already has an active SUSD channel");
    checkFunding(this.balance, units, this.reserve);
    const channelId =
      "0x" +
      createHash("sha256")
        .update(peerId + ++this.count)
        .digest("hex");
    this.balance -= units;
    this.channels.push({
      channelId,
      peerId,
      state: "ChannelReady",
      isPublic: true,
      localBalanceUnits: units,
      remoteBalanceUnits: 0n,
    });
    return { peerId, temporaryChannelId: channelId };
  }
  async createTestInvoice(amountUnits: bigint) {
    bounded(amountUnits, 50n * U);
    const paymentHash = "0x" + randomBytes(32).toString("hex");
    const data = {
      paymentHash,
      invoiceAddress: "susd-sim-" + paymentHash,
      amountUnits,
      expiresAt: Date.now() + 900000,
    };
    this.invoices.set(paymentHash, { ...data, status: "Open" });
    return data;
  }
  private invoice(hash: string) {
    const i = this.invoices.get(hash);
    if (!i) throw new Error("Unknown simulated SUSD invoice");
    if (i.status === "Open" && Date.now() >= i.expiresAt) i.status = "Expired";
    return i;
  }
  async invoiceStatus(paymentHash: string) {
    return { paymentHash, status: this.invoice(paymentHash).status };
  }
  async simulatePayTestInvoice(hash: string) {
    const i = this.invoice(hash);
    if (i.status !== "Open") throw new Error("Invoice is no longer open");
    i.status = "Paid";
    return this.invoiceStatus(hash);
  }
  async payTestInvoice(address: string, max: bigint) {
    if (!address.startsWith("susd-sim-"))
      throw new Error("Expected a simulated SUSD invoice");
    const i = this.invoice(address.slice(9));
    bounded(i.amountUnits, max);
    await this.simulatePayTestInvoice(i.paymentHash);
    return {
      paymentHash: i.paymentHash,
      status: "Success",
      feeUnits: 0n,
      amountUnits: i.amountUnits,
    };
  }
}
