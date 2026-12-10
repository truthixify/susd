import { setTimeout as delay } from "node:timers/promises";
export function hex(n: bigint) {
  if (n < 0n) throw new Error("Expected unsigned amount");
  return "0x" + n.toString(16);
}
export function fromHex(n: string) {
  if (typeof n !== "string" || !/^0x[0-9a-f]+$/i.test(n))
    throw new Error("Invalid Fiber amount");
  return BigInt(n);
}
export class FiberRpc {
  private id = 0;
  constructor(
    private url: string,
    private token = "",
    private transport: typeof fetch = fetch,
  ) {}
  async call<T>(method: string, param?: object): Promise<T> {
    const id = ++this.id;
    try {
      const response = await this.transport(this.url, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(this.token ? { Authorization: "Bearer " + this.token } : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method,
          params: param ? [param] : [],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw Error();
      const msg = await response.json();
      if (msg.id !== id || msg.error || !("result" in msg)) throw Error();
      return msg.result;
    } catch {
      throw new Error("Fiber RPC failed (" + method + ")");
    }
  }
}
export async function waitFor<T>(
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  description: string,
  timeout = 30_000,
) {
  const until = Date.now() + timeout;
  do {
    const value = await read();
    if (ready(value)) return value;
    await delay(300);
  } while (Date.now() < until);
  throw new Error("Timed out waiting for " + description);
}
