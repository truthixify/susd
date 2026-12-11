import { randomUUID } from "node:crypto";
import {
  type CkbMinter,
  type TokenActivity,
  testnetClient,
} from "./ckb/minter.js";
import { FakeFiberHub, type FiberHub } from "./fiber/hub.js";
import { parseMultiaddr, assertPublicPeerTarget } from "./fiber/multiaddr.js";
import { Store, type Drip } from "./store.js";
import {
  checkRate,
  defaults,
  rateRules,
  recordRate,
  type Action,
  type Limits,
} from "./rate-limit.js";
import {
  SUSD_UNIT as U,
  PUDGE_XUDT_OUT_POINT,
  renderFiberUdtWhitelistYaml,
  validatePudgeAddress,
} from "./susd.js";
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: { retryAfterSec: number; nextAllowedAt: number },
  ) {
    super(message);
  }
}
export const explorerBaseUrl = "https://pudge.explorer.nervos.org";
export interface Settings {
  limits: Limits;
  dripUnits: bigint;
  channelUnits: bigint;
  pingMax: bigint;
  minCkbReserve: bigint;
  minHubReserve: bigint;
  accessCode: string;
  turnstileSecret: string;
  turnstileSiteKey: string;
  hubMultiaddr: string;
  allowPrivatePeers: boolean;
}
export const standard: Settings = {
  limits: defaults,
  dripUnits: 500n * U,
  channelUnits: 500n * U,
  pingMax: 5n * U,
  minCkbReserve: 1000n * U,
  minHubReserve: 5000n * U,
  accessCode: "",
  turnstileSecret: "",
  turnstileSiteKey: "",
  hubMultiaddr: "",
  allowPrivatePeers: false,
};
function recentDrip(d: Drip) {
  return {
    id: d.id,
    address: d.address,
    addressShort: d.address.slice(0, 9) + "…" + d.address.slice(-6),
    amountUnits: d.amountUnits,
    txHash: d.txHash,
    explorerUrl: explorerBaseUrl + "/transaction/" + d.txHash,
    createdAt: d.createdAt,
    mode: d.mode,
  };
}
export class SusdService {
  private activityCache?: { result: Promise<TokenActivity>; expiresAt: number };
  constructor(
    readonly store: Store,
    readonly minter: CkbMinter,
    readonly hub: FiberHub,
    readonly settings: Settings = standard,
  ) {}
  get mode() {
    return this.minter.mode;
  }
  private async hubStatus() {
    const status = await this.hub.status();
    return this.settings.hubMultiaddr
      ? { ...status, multiaddrs: [this.settings.hubMultiaddr] }
      : status;
  }
  private async metadata(status: Awaited<ReturnType<FiberHub["status"]>>) {
    const typeScript = await this.minter.susdTypeScript();
    return {
      name: "Sapa USD",
      symbol: "SUSD",
      decimals: 8,
      network: "pudge-testnet",
      typeScript,
      cellDeps: [
        {
          out_point: {
            tx_hash: PUDGE_XUDT_OUT_POINT.txHash,
            index: PUDGE_XUDT_OUT_POINT.index,
          },
          dep_type: "code",
        },
      ],
      fiberHub: { nodeId: status.nodeId, multiaddrs: status.multiaddrs },
      fiberUdtWhitelistYaml: renderFiberUdtWhitelistYaml(typeScript.args),
      explorerBaseUrl,
    };
  }
  async tokenMetadata() {
    return this.metadata(await this.hubStatus());
  }
  tokenActivity() {
    if (this.activityCache && Date.now() < this.activityCache.expiresAt)
      return this.activityCache.result;
    const entry = {
      expiresAt: Infinity,
      result: this.minter.tokenActivity().then(
        (activity) => {
          entry.expiresAt = Date.now() + 60_000;
          return activity;
        },
        () => {
          entry.expiresAt = Date.now() + 5_000;
          throw new HttpError(503, "CKB transaction index unavailable");
        },
      ),
    };
    this.activityCache = entry;
    return entry.result;
  }
  async publicConfig() {
    const [hub, treasury] = await Promise.all([
      this.hubStatus(),
      this.minter.treasuryBalance(),
    ]);
    const s = this.settings;
    return {
      mode: this.mode,
      token: await this.metadata(hub),
      hub,
      treasury,
      limits: s.limits,
      dripUnits: s.dripUnits,
      channelUnits: s.channelUnits,
      pingMaxUnits: s.pingMax,
      accessCodeRequired: !!s.accessCode,
      turnstileSiteKey: s.turnstileSiteKey,
    };
  }
  recent() {
    return this.store.snapshot().drips.slice(-20).reverse().map(recentDrip);
  }
  private rules(action: Action, ipHash: string) {
    const rules = rateRules(action, ipHash, this.settings.limits);
    const check = checkRate(this.store.snapshot(), rules);
    if (!check.allowed)
      throw new HttpError(429, check.reason, {
        retryAfterSec: check.retryAfterSec,
        nextAllowedAt: check.nextAllowedAt,
      });
    return rules;
  }
  drip({ address, ip }: { address: string; ip: string }) {
    return this.store.exclusive(async () => {
      const { lockHash, requiredCapacityShannons } = await validatePudgeAddress(
        address,
        testnetClient(),
      );
      const ipHash = this.store.hashIp(ip),
        rules = this.rules({ kind: "drip", lockHash }, ipHash);
      if (
        (await this.minter.treasuryBalance()).ckbShannons -
          requiredCapacityShannons <
        this.settings.minCkbReserve
      )
        throw new HttpError(503, "Treasury reserve too low");
      const amountUnits = this.settings.dripUnits;
      const minted = await this.minter.mintDrip(address, amountUnits);
      const createdAt = Date.now();
      const row = {
        id: randomUUID(),
        address,
        ...minted,
        createdAt,
        amountUnits,
        ipHash,
        mode: this.mode,
      };
      this.store.update((s) => {
        s.drips.push(row);
        recordRate(s, rules, createdAt);
      });
      return {
        ...recentDrip(row),
        ckbCapacityShannons: minted.ckbCapacityShannons,
        nextAllowedAt: createdAt + this.settings.limits.addressCooldown * 1000,
      };
    });
  }
  async channels() {
    return {
      channels: await this.hub.listPublicChannels(),
      requests: this.store
        .snapshot()
        .channelRequests.slice(-20)
        .reverse()
        .map(({ id, peerId, channelId, createdAt, fundingUnits, status }) => ({
          id,
          peerId,
          channelId,
          createdAt,
          fundingUnits,
          status,
        })),
    };
  }
  requestChannel({ multiaddr, ip }: { multiaddr: string; ip: string }) {
    return this.store.exclusive(async () => {
      const parsed = parseMultiaddr(multiaddr);
      if (this.mode === "live")
        multiaddr = await assertPublicPeerTarget(parsed, {
          allowPrivatePeers: this.settings.allowPrivatePeers,
        });
      const { peerId } = parsed;
      const channels = await this.hub.listPublicChannels();
      if (
        channels.some((c) => c.peerId === peerId) ||
        this.store
          .snapshot()
          .channelRequests.some(
            (r) =>
              r.peerId === peerId &&
              r.status === "opening" &&
              Date.now() - r.createdAt < 60_000,
          )
      )
        throw new HttpError(
          409,
          "Peer already has an active or pending SUSD channel",
        );
      const ipHash = this.store.hashIp(ip),
        rules = this.rules({ kind: "channel", peerId }, ipHash),
        fundingUnits = this.settings.channelUnits;
      if (
        (await this.hub.status()).susdBalanceUnits - fundingUnits <
        this.settings.minHubReserve
      )
        throw new HttpError(503, "Insufficient hub SUSD reserve");
      const result = await this.hub.openInboundChannel(multiaddr, fundingUnits);
      const createdAt = Date.now();
      this.store.update((s) => {
        s.channelRequests.push({
          id: randomUUID(),
          peerId,
          multiaddr,
          channelId: result.temporaryChannelId,
          fundingUnits,
          createdAt,
          ipHash,
          status: this.mode === "simulated" ? "ChannelReady" : "opening",
        });
        recordRate(s, rules, createdAt);
      });
      return {
        ...result,
        fundingUnits,
        nextAllowedAt:
          createdAt + this.settings.limits.channelIpCooldown * 1000,
      };
    });
  }
  async createTestInvoice({
    amountUnits = U,
    memo,
    ip,
  }: {
    amountUnits?: bigint;
    memo?: string;
    ip: string;
  }) {
    if (amountUnits <= 0n || amountUnits > 50n * U || (memo?.length ?? 0) > 256)
      throw new HttpError(400, "Invalid invoice amount or memo");
    const result = await this.hub.createTestInvoice(amountUnits, memo);
    this.store.update((s) =>
      s.invoicePings.push({
        id: randomUUID(),
        paymentHash: result.paymentHash,
        amountUnits,
        status: "Open",
        createdAt: Date.now(),
        ipHash: this.store.hashIp(ip),
        direction: "send",
      }),
    );
    return result;
  }
  async getTestInvoice(hash: string) {
    if (
      !this.store
        .snapshot()
        .invoicePings.some(
          (p) => p.direction === "send" && p.paymentHash === hash,
        )
    )
      throw new HttpError(404, "Unknown test invoice");
    const result = await this.hub.invoiceStatus(hash);
    if (
      this.store
        .snapshot()
        .invoicePings.some(
          (p) =>
            p.paymentHash === hash &&
            p.direction === "send" &&
            p.status !== result.status,
        )
    )
      this.store.update((s) => {
        const row = s.invoicePings.find(
          (p) => p.paymentHash === hash && p.direction === "send",
        );
        if (row) row.status = result.status;
      });
    return result;
  }
  async simulatePayTestInvoice(hash: string) {
    if (this.mode !== "simulated" || !(this.hub instanceof FakeFiberHub))
      throw new HttpError(403, "Simulation requires simulated mode");
    await this.getTestInvoice(hash);
    await this.hub.simulatePayTestInvoice(hash);
    return this.getTestInvoice(hash);
  }
  payTestInvoice({ invoice, ip }: { invoice: string; ip: string }) {
    return this.store.exclusive(async () => {
      const ipHash = this.store.hashIp(ip),
        rules = this.rules({ kind: "paytest" }, ipHash);
      const result = await this.hub.payTestInvoice(
        invoice,
        this.settings.pingMax,
      );
      const createdAt = Date.now();
      this.store.update((s) => {
        s.invoicePings.push({
          id: randomUUID(),
          paymentHash: result.paymentHash,
          amountUnits: result.amountUnits,
          status: result.status,
          createdAt,
          ipHash,
          direction: "receive",
        });
        recordRate(s, rules, createdAt);
      });
      return result;
    });
  }
}
