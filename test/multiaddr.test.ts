import { it, expect } from "vitest";
import {
  parseMultiaddr,
  peerIdFromPubkey,
  assertPublicPeerTarget,
} from "../src/fiber/multiaddr.js";
const id = peerIdFromPubkey("02" + "12".repeat(32)),
  end = "/tcp/8228/p2p/" + id;
it("accepts Fiber peer IDs, pins DNS and rejects malformed targets", async () => {
  expect(parseMultiaddr("/ip4/1.1.1.1" + end).peerId).toBe(id);
  const dns = parseMultiaddr("/dns4/builder.example" + end);
  expect(
    await assertPublicPeerTarget(dns, {
      lookup: async () => [{ address: "8.8.8.8" }],
    }),
  ).toBe("/ip4/8.8.8.8" + end);
  for (const bad of [
    "/ip4/01.2.3.4" + end,
    "/dns4/-bad" + end,
    "/dns4/host" + end + "\n",
    "/ip6/::1" + end,
    "/ip4/1.1.1.1" + end.replace("8228", "0"),
    "/ip4/1.1.1.1" + end.replace("8228", "65536"),
    "/ip4/1.1.1.1" + end.replace("tcp", "udp"),
    "/ip4/1.1.1.1" + end.replace(id, "bad"),
  ])
    expect(() => parseMultiaddr(bad)).toThrow();
});
it.each([
  "127.0.0.1",
  "10.1.1.1",
  "172.31.255.255",
  "192.168.0.1",
  "169.254.169.254",
  "100.127.0.1",
  "0.1.2.3",
  "224.0.0.1",
  "::1",
  "fc00::1",
  "fd00::1",
  "fe80::1",
  "::ffff:127.0.0.1",
])("rejects mixed DNS answers containing %s", async (address) => {
  await expect(
    assertPublicPeerTarget(parseMultiaddr("/dns4/peer.example" + end), {
      lookup: async () => [{ address: "8.8.8.8" }, { address }],
    }),
  ).rejects.toThrow("public");
});
