import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  randomBytes,
  scryptSync,
} from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isIPv4 } from "node:net";
import { parseArgs, parseEnv } from "node:util";
import assert from "node:assert/strict";
import {
  Biscuit,
  KeyPair,
  SignatureAlgorithm,
} from "@biscuit-auth/biscuit-wasm";
import { ccc } from "@ckb-ccc/core";
import { LiveCkbMinter, readPrivateFile, testnetClient } from "./ckb/minter.js";
import { LiveFiberHub, hubBalances } from "./fiber/hub.js";
import { peerIdFromPubkey } from "./fiber/multiaddr.js";
import { FiberRpc } from "./fiber/rpc.js";
import {
  buildSusdTypeScript,
  renderFiberUdtWhitelistYaml,
  parseDecimalUnits,
  formatSusd,
  formatCkb,
  PUDGE_GENESIS_HASH,
  type UdtScript,
} from "./susd.js";
import { explorerBaseUrl } from "./service.js";
const templates = fileURLToPath(new URL("../deploy/testnet/", import.meta.url));
const outputs = ["secrets", "config.hub.yml", ".env"];
function freshKey() {
  const key = createECDH("secp256k1");
  key.generateKeys();
  return {
    secret: Buffer.from(key.getPrivateKey("hex").padStart(64, "0"), "hex"),
    publicKey: key.getPublicKey("hex", "compressed"),
  };
}
function wrappingKey(password: string, salt: Buffer) {
  return scryptSync(password, salt, 32, {
    N: 2 ** 17,
    r: 8,
    p: 1,
    maxmem: 256 * 1024 * 1024,
  });
}
function encryptKey(raw: Buffer, password: string) {
  const salt = randomBytes(16),
    nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", wrappingKey(password, salt), nonce);
  return Buffer.concat([
    Buffer.from([0]),
    salt,
    nonce,
    cipher.update(raw),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}
function decryptKey(file: Buffer, password: string) {
  if (file.length !== 77 || file[0] !== 0)
    throw new Error("Invalid encrypted hub key");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    wrappingKey(password, file.subarray(1, 17)),
    file.subarray(17, 29),
  );
  cipher.setAuthTag(file.subarray(-16));
  return Buffer.concat([cipher.update(file.subarray(29, -16)), cipher.final()]);
}
const signer = (key: Buffer) =>
  new ccc.SignerCkbPrivateKey(testnetClient(), ccc.hexFrom(key));
function token(pair: KeyPair, facts: string[]) {
  const b = Biscuit.builder();
  b.addCode(facts.join(";") + ";");
  return b.build(pair.getPrivateKey()).toBase64();
}
export async function initTestnet(
  dir: string,
  options: {
    force?: boolean;
    domain?: string;
    publicIp?: string;
    rusd?: boolean;
  } = {},
) {
  const domain = options.domain ?? "";
  if (
    domain &&
    (domain.length > 253 ||
      domain
        .split(".")
        .some((p) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(p)))
  )
    throw new Error("Invalid domain");
  if (options.publicIp && !isIPv4(options.publicIp))
    throw new Error("Invalid public IPv4 address");
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, ".init-lock");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw new Error("Another init holds the directory lock");
  }
  let stage = "";
  try {
    if (!options.force && outputs.some((name) => existsSync(join(dir, name))))
      throw new Error("Existing operator files; use --force to replace them");
    stage = mkdtempSync(join(dir, ".init-"));
    const sec = join(stage, "secrets");
    mkdirSync(sec, { mode: 0o700 });
    const write = (file: string, data: string | Buffer) =>
      writeFileSync(file, data, { mode: 0o600, flag: "wx" });
    const issuer = freshKey(),
      hub = freshKey(),
      fiber = freshKey(),
      root = new KeyPair(SignatureAlgorithm.Ed25519),
      password = randomBytes(32).toString("hex");
    const issuerAddress = await signer(
        issuer.secret,
      ).getRecommendedAddressObj(),
      hubAddress = await signer(hub.secret).getRecommendedAddress();
    const type = buildSusdTypeScript(issuerAddress.script.hash());
    const pub = root.getPublicKey().toString();
    const addr = options.publicIp
      ? "/ip4/" + options.publicIp + "/tcp/8228"
      : domain
        ? "/dns4/" + domain + "/tcp/8228"
        : "";
    const multiaddr = addr
      ? addr + "/p2p/" + peerIdFromPubkey(fiber.publicKey)
      : "";
    write(join(sec, "issuer.ckb.key"), ccc.hexFrom(issuer.secret));
    write(join(sec, "hub.ckb.key"), encryptKey(hub.secret, password));
    write(join(sec, "hub.fiber.key"), fiber.secret);
    write(join(sec, "biscuit.root.key"), root.getPrivateKey().toString());
    write(join(sec, "biscuit.root.pub"), pub);
    write(join(sec, "health.token"), token(root, ['read("node")']));
    write(
      join(sec, "operator.token"),
      token(root, [
        'read("node")',
        ...["channels", "peers", "payments", "invoices"].flatMap((x) => [
          'read("' + x + '")',
          'write("' + x + '")',
        ]),
      ]),
    );
    const template = readFileSync(
      join(templates, "config.hub.yml.tmpl"),
      "utf8",
    );
    write(
      join(stage, "config.hub.yml"),
      template
        .replace("{{ANNOUNCED_ADDRS}}", JSON.stringify(addr ? [addr] : []))
        .replace("{{BISCUIT_PUBLIC_KEY}}", pub)
        .replace(
          "{{SUSD_WHITELIST}}",
          renderFiberUdtWhitelistYaml(type.args)
            .trimEnd()
            .replace("ckb:", 'ckb:\n  rpc_url: "https://testnet.ckbapp.dev/"'),
        )
        .replace(
          "{{RUSD_WHITELIST}}",
          options.rusd
            ? readFileSync(join(templates, "rusd.yml.tmpl"), "utf8").trimEnd()
            : "",
        ),
    );
    write(
      join(stage, ".env"),
      [
        `SUSD_DOMAIN=${domain || "localhost"}`,
        "SUSD_ORIGIN=http://127.0.0.1:4190",
        "SUSD_CKB_RPC=https://testnet.ckbapp.dev/",
        `SUSD_HUB_MULTIADDR=${multiaddr}`,
        `FIBER_SECRET_KEY_PASSWORD=${password}`,
        "",
      ].join("\n"),
    );
    const saved: string[] = [],
      installed: string[] = [];
    try {
      for (const name of outputs) {
        if (existsSync(join(dir, name))) {
          renameSync(join(dir, name), join(stage, "old-" + name));
          saved.push(name);
        }
        renameSync(join(stage, name), join(dir, name));
        installed.push(name);
      }
    } catch (error) {
      for (const name of installed.reverse())
        renameSync(join(dir, name), join(stage, name));
      for (const name of saved.reverse())
        renameSync(join(stage, "old-" + name), join(dir, name));
      throw error;
    }
    return {
      issuerAddress: issuerAddress.toString(),
      hubAddress,
      type,
      multiaddr,
    };
  } finally {
    if (stage) rmSync(stage, { recursive: true, force: true });
    rmSync(lock, { recursive: true, force: true });
  }
}
export async function verifyTestnet(origin: string, type: UdtScript) {
  const base = new URL(origin).origin;
  async function get(path: string) {
    const r = await fetch(base + path, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error("Verification failed at " + path);
    return r;
  }
  const [health, metadata, yaml, config] = await Promise.all([
    get("/api/health").then((r) => r.json()),
    get("/api/token.json").then((r) => r.json()),
    get("/config/fiber-udt.yml").then((r) => r.text()),
    get("/api/config").then((r) => r.json()),
  ]);
  assert.ok(
    health.ok === true &&
      health.mode === "live" &&
      health.network === "pudge-testnet" &&
      health.hubReachable === true &&
      health.susdConfigured === true,
    "Expected a healthy live Pudge hub",
  );
  assert.deepEqual(metadata.typeScript, type);
  assert.equal(metadata.decimals, 8);
  assert.equal(metadata.network, "pudge-testnet");
  assert.equal(yaml, renderFiberUdtWhitelistYaml(type.args));
  assert.equal(metadata.fiberUdtWhitelistYaml, yaml);
  assert.deepEqual(config.token.typeScript, type);
  assert.equal(config.mode, "live");
  assert.match(config.hub.nodeId, /^(02|03)[0-9a-f]{64}$/i);
  assert.ok(config.hub.multiaddrs.length > 0);
  return {
    ready: true,
    origin: base,
    nodeId: config.hub.nodeId,
    multiaddr: config.hub.multiaddrs[0],
    activeChannels: config.hub.activeChannels,
  };
}
export async function operatorCli(
  args = process.argv.slice(2),
  dir = templates,
) {
  const [command, ...flags] = args;
  const { values: v } = parseArgs({
    args: flags,
    options: {
      domain: { type: "string" },
      "public-ip": { type: "string" },
      force: { type: "boolean" },
      rusd: { type: "boolean" },
      origin: { type: "string" },
      amount: { type: "string" },
    },
  });
  if (command === "init") {
    const result = await initTestnet(dir, {
      domain: v.domain,
      publicIp: v["public-ip"],
      force: v.force,
      rusd: v.rusd,
    });
    console.log(
      "Fund these Pudge addresses at https://faucet.nervos.org/\nIssuer:",
      result.issuerAddress,
      "\nHub:",
      result.hubAddress,
      "\nSUSD type.args:",
      result.type.args,
    );
    return;
  }
  if (!["verify", "status", "fund-hub"].includes(command))
    throw new Error("Expected init, status, fund-hub or verify");
  const e = { ...parseEnv(readPrivateFile(join(dir, ".env"))), ...process.env },
    secret = (name: string) => join(dir, "secrets", name);
  const clientFactory = () =>
    new ccc.ClientPublicTestnet({
      url: e.SUSD_CKB_RPC ?? "https://testnet.ckbapp.dev/",
      fallbacks: [],
    });
  const minter = new LiveCkbMinter({
    keyFile: secret("issuer.ckb.key"),
    clientFactory,
    minReserve: BigInt(e.SUSD_MIN_CKB_RESERVE_SHANNONS ?? "100000000000"),
  });
  const type = await minter.susdTypeScript();
  if (command === "verify") {
    console.log(
      await verifyTestnet(
        v.origin ?? e.SUSD_ORIGIN ?? "http://127.0.0.1:4190",
        type,
      ),
    );
    return;
  }
  const client = clientFactory();
  if ((await client.getHeaderByNumber(0))?.hash !== PUDGE_GENESIS_HASH)
    throw new Error("Expected Pudge genesis");
  const hubWallet = await signer(
    decryptKey(
      readFileSync(secret("hub.ckb.key")),
      e.FIBER_SECRET_KEY_PASSWORD ?? "",
    ),
  ).getRecommendedAddressObj();
  if (command === "fund-hub") {
    const n = parseDecimalUnits(v.amount ?? "1000000");
    const result = await minter.mintToHub(hubWallet.toString(), n);
    console.log(
      formatSusd(n),
      "SUSD to",
      hubWallet.toString(),
      "\n",
      explorerBaseUrl + "/transaction/" + result.txHash,
    );
    return;
  }
  const balance = await hubBalances(client, hubWallet.script, type),
    issuer = await minter.treasuryBalance();
  console.log(
    "Issuer:",
    issuer.issuerAddress,
    formatCkb(issuer.ckbShannons),
    "CKB\nHub:",
    balance.ckbAddress,
    formatCkb(balance.ckbShannons),
    "CKB",
    formatSusd(balance.susdBalanceUnits),
    "SUSD\nSUSD type.args:",
    type.args,
    "\nCKB faucet: https://faucet.nervos.org/",
  );
  const hub = new LiveFiberHub(
    new FiberRpc(
      e.SUSD_FIBER_RPC ?? "http://127.0.0.1:8227",
      readPrivateFile(secret("operator.token")),
    ),
    type,
    { client },
  );
  try {
    const s = await hub.status();
    console.log(
      "Hub:",
      e.SUSD_HUB_MULTIADDR || s.multiaddrs[0],
      "\nConnected peers:",
      s.connectedPeers,
      "\nActive SUSD channels:",
      s.activeChannels,
    );
  } catch {
    console.log("Hub RPC unavailable");
  }
}
