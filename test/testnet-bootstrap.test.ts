import { it, expect } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { parseEnv } from "node:util";
import { createDecipheriv, scryptSync } from "node:crypto";
import {
  Biscuit,
  PublicKey,
  SignatureAlgorithm,
} from "@biscuit-auth/biscuit-wasm";
import { ccc } from "@ckb-ccc/core";
import { initTestnet, verifyTestnet } from "../src/testnet-bootstrap.js";
import {
  readPrivateFile,
  testnetClient,
  LiveCkbMinter,
} from "../src/ckb/minter.js";
import {
  PUDGE_XUDT_CODE_HASH,
  buildSusdTypeScript,
  renderFiberUdtWhitelistYaml,
} from "../src/susd.js";
it("creates private Fiber-compatible keys, scoped signed tokens and the exact issuer whitelist", async () => {
  const dir = mkdtempSync(join(tmpdir(), "susd-init-"));
  try {
    const result = await initTestnet(dir, {
        domain: "hub.example.org",
        publicIp: "1.1.1.1",
        rusd: true,
      }),
      sec = join(dir, "secrets");
    for (const name of readdirSync(sec))
      expect(statSync(join(sec, name)).mode & 511).toBe(384);
    expect(statSync(sec).mode & 511).toBe(448);
    const conf = readFileSync(join(dir, "config.hub.yml"), "utf8");
    expect(conf).toContain(PUDGE_XUDT_CODE_HASH);
    expect(conf).toContain(result.type.args);
    expect(conf).toContain("/ip4/1.1.1.1/tcp/8228");
    expect(conf).toContain("name: RUSD");
    expect(result.type.args).toHaveLength(74);
    const m = new LiveCkbMinter({ keyFile: join(sec, "issuer.ckb.key") });
    expect(await m.susdTypeScript()).toEqual(result.type);
    expect(await m.issuerAddress()).toBe(result.issuerAddress);
    const env = parseEnv(readPrivateFile(join(dir, ".env"))),
      data = readFileSync(join(sec, "hub.ckb.key"));
    const dec = createDecipheriv(
      "aes-256-gcm",
      scryptSync(env.FIBER_SECRET_KEY_PASSWORD!, data.subarray(1, 17), 32, {
        N: 131072,
        r: 8,
        p: 1,
        maxmem: 256 * 1024 * 1024,
      }),
      data.subarray(17, 29),
    );
    dec.setAuthTag(data.subarray(-16));
    expect(
      await new ccc.SignerCkbPrivateKey(
        testnetClient(),
        Buffer.concat([dec.update(data.subarray(29, -16)), dec.final()]),
      ).getRecommendedAddress(),
    ).toBe(result.hubAddress);
    expect(readFileSync(join(sec, "hub.fiber.key"))).toHaveLength(32);
    const encodedPub = readPrivateFile(join(sec, "biscuit.root.pub"));
    expect(encodedPub).toMatch(/^ed25519\/[0-9a-f]{64}$/);
    expect(conf).toContain(encodedPub);
    const pub = PublicKey.fromString(
      encodedPub.slice("ed25519/".length),
      SignatureAlgorithm.Ed25519,
    );
    const health = Biscuit.fromBase64(
        readPrivateFile(join(sec, "health.token")),
        pub,
      ).toString(),
      operator = Biscuit.fromBase64(
        readPrivateFile(join(sec, "operator.token")),
        pub,
      ).toString();
    expect(health).toContain('read("node")');
    expect(health).not.toContain("write(");
    expect(operator).toContain('write("payments")');
    expect(operator).not.toContain('write("dev")');
    await expect(initTestnet(dir)).rejects.toThrow("--force");
    expect(await m.issuerAddress()).toBe(result.issuerAddress);
    const replacement = await initTestnet(dir, { force: true });
    expect(replacement.issuerAddress).not.toBe(result.issuerAddress);
    expect(readdirSync(dir).sort()).toEqual([
      ".env",
      "config.hub.yml",
      "secrets",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
it("verifies live metadata, YAML and hub identity over HTTP and rejects simulation and discrepancies", async () => {
  const type = buildSusdTypeScript("0x" + "ef".repeat(32));
  let mode = "live";
  let yaml = renderFiberUdtWhitelistYaml(type.args);
  const token = {
    typeScript: type,
    fiberUdtWhitelistYaml: yaml,
    network: "pudge-testnet",
    decimals: 8,
  };
  const visited = new Set();
  const server = createServer((req, res) => {
    visited.add(req.url);
    switch (req.url) {
      case "/api/health":
        res.end(
          JSON.stringify({
            ok: true,
            mode,
            network: "pudge-testnet",
            susdConfigured: true,
            hubReachable: true,
          }),
        );
        break;
      case "/api/token.json":
        res.end(JSON.stringify(token));
        break;
      case "/config/fiber-udt.yml":
        res.end(yaml);
        break;
      case "/api/config":
        res.end(
          JSON.stringify({
            mode,
            token,
            hub: {
              nodeId: "02" + "01".repeat(32),
              multiaddrs: ["/dns4/hub.example"],
              activeChannels: 0,
            },
          }),
        );
        break;
      default:
        res.writeHead(404).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const a = server.address();
    if (!a || typeof a === "string") throw Error();
    const url = "http://127.0.0.1:" + a.port;
    expect((await verifyTestnet(url, type)).ready).toBe(true);
    expect(visited.size).toBe(4);
    mode = "simulated";
    await expect(verifyTestnet(url, type)).rejects.toThrow("live Pudge");
    mode = "live";
    yaml = "invalid";
    await expect(verifyTestnet(url, type)).rejects.toThrow();
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
