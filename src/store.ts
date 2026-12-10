import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type Mode = "live" | "simulated";
export interface Drip {
  id: string;
  address: string;
  lockHash: string;
  amountUnits: bigint;
  ckbCapacityShannons: bigint;
  txHash: string;
  createdAt: number;
  ipHash: string;
  mode: Mode;
}
export interface ChannelRequest {
  id: string;
  peerId: string;
  multiaddr: string;
  channelId: string;
  fundingUnits: bigint;
  createdAt: number;
  ipHash: string;
  status: string;
}
export interface InvoicePing {
  id: string;
  paymentHash: string;
  amountUnits: bigint;
  status: string;
  createdAt: number;
  ipHash: string;
  direction: "send" | "receive";
}
export interface State {
  drips: Drip[];
  channelRequests: ChannelRequest[];
  invoicePings: InvoicePing[];
  rateEvents: { key: string; at: number; expiresAt: number }[];
  secrets: { storeKey: string };
}

export class SerialQueue {
  private tail: Promise<void> = Promise.resolve();
  exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(
      () => {},
      () => {},
    );
    return result;
  }
}

export class Store extends SerialQueue {
  private state: State;
  private readonly file: string;
  constructor(private readonly dataDir = "") {
    super();
    this.file = join(dataDir, "state.json");
    if (dataDir) {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      chmodSync(dataDir, 0o700);
      if (existsSync(this.file)) {
        this.state = JSON.parse(readFileSync(this.file, "utf8"), (_, v) =>
          v && typeof v === "object" && typeof v.$bigint === "string"
            ? BigInt(v.$bigint)
            : v,
        );
        return;
      }
    }
    this.state = {
      drips: [],
      channelRequests: [],
      invoicePings: [],
      rateEvents: [],
      secrets: { storeKey: randomBytes(32).toString("hex") },
    };
    this.persist(this.state);
  }
  snapshot() {
    return structuredClone(this.state);
  }
  hashIp(ip: string) {
    return createHmac("sha256", Buffer.from(this.state.secrets.storeKey, "hex"))
      .update(ip)
      .digest("hex");
  }
  update(fn: (s: State) => void) {
    const next = this.snapshot();
    fn(next);
    this.persist(next);
    this.state = next;
  }
  private persist(next: State) {
    if (!this.dataDir) return;
    const temp = this.file + "." + randomUUID();
    try {
      const fd = openSync(temp, "wx", 0o600);
      try {
        writeFileSync(
          fd,
          JSON.stringify(next, (_, v) =>
            typeof v === "bigint" ? { $bigint: v.toString() } : v,
          ),
        );
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, this.file);
      const dir = openSync(this.dataDir, "r");
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    } finally {
      rmSync(temp, { force: true });
    }
  }
}
