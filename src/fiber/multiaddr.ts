import { lookup as resolve } from "node:dns/promises";
import { BlockList, isIPv4 } from "node:net";
import { createHash } from "node:crypto";
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function peerIdFromPubkey(key: string) {
  if (!/^(02|03)[a-f0-9]{64}$/i.test(key))
    throw new Error("Invalid Fiber public key");
  const hash = createHash("sha256")
    .update(Buffer.from(key, "hex"))
    .digest("hex");
  let n = BigInt("0x1220" + hash),
    id = "";
  while (n) {
    id = alphabet[Number(n % 58n)] + id;
    n /= 58n;
  }
  return id;
}
export function parseMultiaddr(address: string) {
  const m =
    /^\/(ip4|dns4)\/([^/]+)\/tcp\/([1-9]\d{0,4})\/p2p\/(Qm[1-9A-HJ-NP-Za-km-z]{44})$/.exec(
      address,
    );
  if (!m || /\s|[\x00-\x1f\x7f]/.test(address) || +m[3] > 65535)
    throw new Error("Expected /ip4 or /dns4, TCP port, and a Fiber peer ID");
  const [, kind, host, port, peerId] = m;
  let peer = 0n;
  for (const char of peerId) peer = peer * 58n + BigInt(alphabet.indexOf(char));
  if (!/^1220[0-9a-f]{64}$/.test(peer.toString(16)))
    throw new Error("Invalid Fiber peer ID");
  if (
    kind === "ip4"
      ? !isIPv4(host)
      : host.length > 253 ||
        host
          .split(".")
          .some((l) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(l))
  )
    throw new Error("Invalid peer host");
  return { kind, host, port: Number(port), peerId };
}
const blocked = new BlockList();
for (const subnet of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
]) {
  const [ip, len] = subnet.split("/");
  blocked.addSubnet(ip, Number(len), "ipv4");
}
type Lookup = (host: string) => Promise<{ address: string }[]>;
export async function assertPublicPeerTarget(
  p: ReturnType<typeof parseMultiaddr>,
  options: { allowPrivatePeers?: boolean; lookup?: Lookup } = {},
) {
  const lookup =
    options.lookup ?? ((host) => resolve(host, { all: true, family: 4 }));
  const targets =
    p.kind === "ip4" ? [{ address: p.host }] : await lookup(p.host);
  if (
    !targets.length ||
    targets.some(
      (r) =>
        !isIPv4(r.address) ||
        (!options.allowPrivatePeers && blocked.check(r.address, "ipv4")),
    )
  )
    throw new Error("Peer must resolve to a public IPv4 address");
  // Pin the validated address so a second DNS answer cannot redirect the Fiber dial.
  return `/ip4/${targets[0].address}/tcp/${p.port}/p2p/${p.peerId}`;
}
