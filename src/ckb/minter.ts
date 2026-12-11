import { ccc } from "@ckb-ccc/core";
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import {
  buildSusdTypeScript,
  cccScript,
  encodeUdtAmountLe,
  PUDGE_XUDT_OUT_POINT,
  SUSD_UNIT,
  validatePudgeAddress,
  type UdtScript,
} from "../susd.js";
import { SerialQueue, type Mode } from "../store.js";
export interface MintReceipt {
  txHash: string;
  lockHash: string;
  ckbCapacityShannons: bigint;
}
export interface TokenActivity {
  total: number | null;
  recent: { txHash: string; blockNumber: bigint }[];
}
export interface CkbMinter {
  mode: Mode;
  issuerAddress(): Promise<string>;
  susdTypeScript(): Promise<UdtScript>;
  treasuryBalance(): Promise<{ ckbShannons: bigint; issuerAddress: string }>;
  tokenActivity(): Promise<TokenActivity>;
  mintDrip(address: string, amountUnits: bigint): Promise<MintReceipt>;
  mintToHub(address: string, amountUnits: bigint): Promise<MintReceipt>;
}
function guardReserve(balance: bigint, cost: bigint, reserve: bigint) {
  if (balance - cost < reserve) throw new Error("Treasury reserve too low");
}
export function readPrivateFile(path: string) {
  if ((statSync(path).mode & 0o077) !== 0)
    throw new Error("Secret file must have owner-only permissions");
  return readFileSync(path, "utf8").trim();
}
export const testnetClient = () =>
  new ccc.ClientPublicTestnet({
    url: "https://testnet.ckb.dev",
    fallbacks: [],
  });
export class FakeCkbMinter implements CkbMinter {
  readonly mode = "simulated";
  readonly client = testnetClient();
  private count = 0;
  constructor(
    private balance = 100_000n * SUSD_UNIT,
    private reserve = 1_000n * SUSD_UNIT,
  ) {}
  private owner() {
    return ccc.Address.fromKnownScript(
      this.client,
      ccc.KnownScript.Secp256k1Blake160,
      "0x" + "aa".repeat(20),
    );
  }
  async issuerAddress() {
    return (await this.owner()).toString();
  }
  async susdTypeScript() {
    return buildSusdTypeScript((await this.owner()).script.hash());
  }
  async treasuryBalance() {
    return {
      ckbShannons: this.balance,
      issuerAddress: await this.issuerAddress(),
    };
  }
  async tokenActivity(): Promise<TokenActivity> {
    return { total: null, recent: [] };
  }
  async mintDrip(address: string, amountUnits: bigint) {
    const data = encodeUdtAmountLe(amountUnits);
    if (amountUnits === 0n) throw new Error("Zero mint amount");
    const { lockHash, requiredCapacityShannons } = await validatePudgeAddress(
      address,
      this.client,
    );
    guardReserve(this.balance, requiredCapacityShannons, this.reserve);
    this.balance -= requiredCapacityShannons;
    return {
      txHash:
        "0x" +
        createHash("sha256")
          .update([lockHash, data, ++this.count].join("/"))
          .digest("hex"),
      lockHash,
      ckbCapacityShannons: requiredCapacityShannons,
    };
  }
  mintToHub(address: string, units: bigint) {
    return this.mintDrip(address, units);
  }
}
class IssuerSigner extends ccc.SignerCkbPrivateKey {
  override async getAddressObjs() {
    return [await this.getAddressObjSecp256k1()];
  }
}
interface LiveOptions {
  keyFile?: string;
  keyHex?: string;
  clientFactory?: () => ccc.Client;
  minReserve?: bigint;
}
export class LiveCkbMinter implements CkbMinter {
  readonly mode = "live";
  private signer: IssuerSigner;
  private key: string;
  private queue = new SerialQueue();
  private spent: { point: ccc.OutPoint; until: number }[] = [];
  constructor(private options: LiveOptions) {
    this.key = options.keyFile
      ? readPrivateFile(options.keyFile)
      : (options.keyHex ?? "");
    if (!/^(0x)?[0-9a-f]{64}$/i.test(this.key))
      throw new Error("Invalid issuer private key");
    this.signer = this.newSigner();
  }
  private newSigner() {
    return new IssuerSigner(
      (this.options.clientFactory ?? testnetClient)(),
      this.key,
    );
  }
  issuerAddress() {
    return this.signer.getRecommendedAddress();
  }
  async susdTypeScript() {
    return buildSusdTypeScript(
      (await this.signer.getRecommendedAddressObj()).script.hash(),
    );
  }
  async treasuryBalance() {
    return {
      issuerAddress: await this.issuerAddress(),
      ckbShannons: await this.signer.getBalance(),
    };
  }
  async tokenActivity(): Promise<TokenActivity> {
    const type = cccScript(await this.susdTypeScript());
    const recent: TokenActivity["recent"] = [];
    let total = 0;
    let previousHash: string | undefined;
    // Input and output matches for one transaction are adjacent, even across pages.
    for await (const {
      txHash,
      blockNumber,
    } of this.signer.client.findTransactionsByType(type, false, "desc", 100)) {
      if (txHash === previousHash) continue;
      previousHash = txHash;
      total++;
      if (recent.length < 10) recent.push({ txHash, blockNumber });
    }
    return { total, recent };
  }
  mintDrip(address: string, units: bigint) {
    return this.queue.exclusive(() => this.issue(address, units));
  }
  mintToHub(address: string, units: bigint) {
    return this.mintDrip(address, units);
  }
  private async issue(address: string, units: bigint): Promise<MintReceipt> {
    const data = encodeUdtAmountLe(units);
    if (units === 0n) throw new Error("Zero mint amount");
    const {
      lockHash,
      lockScript,
      requiredCapacityShannons: capacity,
    } = await validatePudgeAddress(address, this.signer.client);
    const type = cccScript(await this.susdTypeScript());
    for (let attempt = 0; ; attempt++) {
      const signer = this.signer;
      this.spent = this.spent.filter((s) => s.until > Date.now());
      await signer.client.cache.markUnusable(this.spent.map((s) => s.point));
      const tx = ccc.Transaction.from({
        cellDeps: [{ outPoint: PUDGE_XUDT_OUT_POINT, depType: "code" }],
        outputs: [{ lock: lockScript, type, capacity }],
        outputsData: [data],
      });
      await tx.completeInputsByCapacity(signer);
      await tx.completeFeeBy(signer, 2000n);
      guardReserve(
        await signer.getBalance(),
        capacity + (await tx.getFee(signer.client)),
        this.options.minReserve ?? 1000n * SUSD_UNIT,
      );
      let txHash: string;
      try {
        txHash = await signer.sendTransaction(tx);
      } catch (error) {
        if (
          !/PoolRejectedDuplicatedTransaction|UnknownOutPoint/.test(
            String(error),
          ) ||
          attempt >= 3
        )
          throw error;
        const known = await signer.client.getTransaction(tx.hash());
        if (
          known &&
          ["pending", "proposed", "committed"].includes(known.status)
        ) {
          txHash = tx.hash();
        } else {
          this.signer = this.newSigner();
          await delay(150 * (attempt + 1));
          continue;
        }
      }
      this.spent.push(
        ...tx.inputs.map((i) => ({
          point: i.previousOutput,
          until: Date.now() + 45_000,
        })),
      );
      return { txHash, lockHash, ckbCapacityShannons: capacity };
    }
  }
}
