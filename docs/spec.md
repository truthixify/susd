# SUSD (Sapa USD) Technical Specification

## 1. Purpose & Non-Goals

**SUSD (Sapa USD)** is a community public-good testnet stablecoin infrastructure kit for **Nervos CKB Pudge Testnet** and **Nervos Fiber Network (`v0.11.0-rc2`)**. It unblocks builders who need reliable `8`-decimal USD testnet liquidity for channels, Hold Invoices, LSP testing, and product demos when third-party `RUSD` faucets are depleted.

**Non-goals:**

- SUSD has **zero mainnet value** and is strictly restricted to CKB Pudge Testnet (`ckt1...` addresses; mainnet `ckb1...` addresses are rejected).
- SUSD is a **community public utility**, not a standalone product hackathon submission.
- SUSD does not host a Cashu/FiberNuts ecash mint in v1 (though `/api/token.json` exposes everything another operator needs to pair SUSD with a mint).

---

## 2. Asset Specification (Pudge Testnet xUDT)

SUSD uses the canonical Pudge Testnet **xUDT (RFC-0052)** script already deployed on-chain. No custom RISC-V contract deployment is required.

| Field                     | Value                                                                                                                                                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name                      | `Sapa USD`                                                                                                                                                                                                        |
| Symbol                    | `SUSD`                                                                                                                                                                                                            |
| Decimals                  | `8` (`1 SUSD = 100_000_000n` base units, matching Pudge `RUSD`)                                                                                                                                                   |
| Network                   | CKB Pudge Testnet (`chain: testnet`, genesis `0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606`)                                                                                                |
| `code_hash`               | `0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb`                                                                                                                                              |
| `hash_type`               | `"type"`                                                                                                                                                                                                          |
| `args`                    | `0x<issuer_owner_lock_hash_32_bytes>00000000` (`36` bytes total: 32-byte Blake2b-256 hash of the issuer's `secp256k1_blake160` lock script + 4-byte `0x00000000` xUDT owner-mode flags with no extension scripts) |
| `cell_deps` (`type_id`)   | `code_hash`: `0x00000000000000000000000000000000000000000000000000545950455f4944`, `hash_type`: `"type"`, `args`: `0x44ec8b96663e06cc94c8c468a4d46d7d9af69eaf418f6390c9f11bb763dda0ae`                            |
| `cell_deps` (`out_point`) | `tx_hash`: `0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f`, `index`: `0x0`, `dep_type`: `"code"`                                                                                             |
| Cell data encoding        | `16`-byte little-endian unsigned 128-bit integer (`u128`)                                                                                                                                                         |

### Dynamic Cell Capacity Invariant

Every L1 xUDT output cell on CKB must hold enough CKB shannons to cover its own byte size (`occupiedSize`):

- A standard `secp256k1_blake160` recipient lock requires `146` CKB (`53` lock + `69` xUDT type + `16` data + `8` header).
- Smart locks such as **JoyID** or **Omnilock** have larger lock scripts.
- When minting an SUSD drip cell for a recipient address `to`:
  1. Parse `to` via `@ckb-ccc/core` and enforce Pudge Testnet prefix (`ckt`).
  2. Compute exact occupied capacity for `CellOutput { lock: to.script, type: susdType }` with `16`-byte data (`output.occupiedSize`).
  3. Reject any recipient lock whose required cell capacity exceeds **`300 CKB`** (`30_000_000_000n` shannons) so an attacker cannot drain treasury CKB using oversized lock `args`.
  4. Fund the drip cell with `max(occupiedCapacity, 150 CKB)` (or exact `occupiedCapacity` when `occupiedCapacity > 150 CKB` and `<= 300 CKB`).

### Copy-Paste Fiber `v0.11.0-rc2` Whitelist Block

Served dynamically at `GET /config/fiber-udt.yml` and embedded in `GET /api/token.json`:

```yaml
ckb:
  udt_whitelist:
    - name: SUSD
      script:
        code_hash: "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb"
        hash_type: type
        args: "<SUSD_TYPE_ARGS>"
      cell_deps:
        - type_id:
            code_hash: "0x00000000000000000000000000000000000000000000000000545950455f4944"
            hash_type: type
            args: "0x44ec8b96663e06cc94c8c468a4d46d7d9af69eaf418f6390c9f11bb763dda0ae"
      auto_accept_amount: 0
```

---

## 3. Core Services & Invariants

### 3.1 Durable Store & Serialized L1 Queue (`src/store.ts`, `src/rate-limit.ts`)

- Atomic JSON-on-disk state (temp file + `fsync` + atomic `rename` + directory `fsync`, `0o700` dir / `0o600` files, identical durability guarantees to production single-writer coordinators). Supports in-memory mode (`dataDir = ""`) for unit tests.
- Tables:
  - `drips`: record of every faucet mint (`id`, `address`, `lockHash`, `amountUnits`, `ckbCapacityShannons`, `txHash`, `createdAt`, `ipHash`, `mode`).
  - `channelRequests`: record of every inbound channel opened by the hub (`id`, `peerId`, `multiaddr`, `channelId`, `fundingUnits`, `createdAt`, `ipHash`, `status`).
  - `invoicePings`: record of every bounded test-receive payment (`id`, `paymentHash`, `amountUnits`, `status`, `createdAt`, `ipHash`) and generated test-send invoice.
  - `rateEvents`: timestamped hashed keys (`addr:<lockHash>`, `ip:<ipHash>`, `peer:<peerId>`, `global:drip`, `global:channel`, `global:paytest`) pruned automatically outside retention windows.
- **Privacy:** Raw client IP addresses are never stored on disk; rate-limit buckets store `HMAC-SHA256(storeKey, ip)`.
- **Single-writer L1 serialization:** All L1 mint transactions pass through an exclusive async queue (`store.exclusive(...)`) so concurrent faucet requests never contend for the same issuer CKB UTXOs. In live CKB mode, the minter tracks recently spent outpoints for `45s` (or refreshes from a fresh CCC client and retries transient `PoolRejectedDuplicatedTransaction` / `UnknownOutPoint` errors up to 3 times with backoff) so back-to-back drips succeed reliably.

### 3.2 Rate Limits & Anti-Abuse Guardrails

All limits are configurable via environment variables with conservative safe defaults:

| Guard                                     | Default                                   | Env Override                                                                                                          |
| ----------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Drip amount per request                   | `500.00 SUSD` (`50_000_000_000n`)         | `SUSD_DRIP_UNITS`                                                                                                     |
| Per-address (by `lockHash`) drip cooldown | `12 hours` (`1` drip / 12h)               | `SUSD_DRIP_ADDR_COOLDOWN_SEC`                                                                                         |
| Per-IP drip limit                         | `3` drips / `12 hours`                    | `SUSD_DRIP_IP_MAX`, `SUSD_DRIP_IP_WINDOW_SEC`                                                                         |
| Global daily drip cap                     | `200` drips / `24 hours`                  | `SUSD_DRIP_DAILY_CAP`                                                                                                 |
| Minimum issuer CKB reserve                | `1,000 CKB` (`100_000_000_000n` shannons) | `SUSD_MIN_CKB_RESERVE_SHANNONS`                                                                                       |
| Inbound channel funding amount            | `500.00 SUSD` (`50_000_000_000n`)         | `SUSD_CHANNEL_UNITS`                                                                                                  |
| Per-`peerId` inbound channel limit        | `1` active channel per `peerId`           | (enforced via live `list_channels` + store)                                                                           |
| Per-IP inbound channel cooldown           | `1` request / `24 hours`                  | `SUSD_CHANNEL_IP_COOLDOWN_SEC`                                                                                        |
| Global daily inbound channel cap          | `25` channels / `24 hours`                | `SUSD_CHANNEL_DAILY_CAP`                                                                                              |
| Minimum hub SUSD reserve                  | `5,000.00 SUSD` (`500_000_000_000n`)      | `SUSD_MIN_HUB_SUSD_RESERVE`                                                                                           |
| Test-receive max invoice amount           | `5.00 SUSD` (`500_000_000n`)              | `SUSD_PING_MAX_UNITS`                                                                                                 |
| Test-receive per-IP limit                 | `5` pays / `1 hour`                       | `SUSD_PING_IP_MAX`, `SUSD_PING_IP_WINDOW_SEC`                                                                         |
| Optional builder access code              | Disabled (open by default)                | `SUSD_ACCESS_CODE` (when set, required in `X-SUSD-Access-Code` or JSON `accessCode`, compared with `timingSafeEqual`) |
| Optional Cloudflare Turnstile secret      | Disabled by default                       | `SUSD_TURNSTILE_SECRET` (verified server-side against `siteverify` when set)                                          |

- Every `429 Too Many Requests` response returns JSON `{ error, retryAfterSec, nextAllowedAt }` AND sets the standard HTTP `Retry-After` header.
- Trusted proxy IP extraction: Only read `X-Forwarded-For` / `CF-Connecting-IP` when `SUSD_TRUST_PROXY=1` (enabled in Caddy Docker deployment); otherwise use `req.socket.remoteAddress`.

### 3.3 L1 xUDT Minter (`src/ckb/minter.ts`)

- Interface `CkbMinter`:
  - `mode: "simulated" | "live"`
  - `issuerAddress(): Promise<string>`
  - `susdTypeScript(): Promise<UdtScript>`
  - `treasuryBalance(): Promise<{ ckbShannons: bigint; issuerAddress: string }>`
  - `mintDrip(address: string, amountUnits: bigint): Promise<{ txHash: string; lockHash: string; ckbCapacityShannons: bigint }>`
  - `mintToHub(hubCkbAddress: string, amountUnits: bigint): Promise<{ txHash: string; ckbCapacityShannons: bigint }>`
- `FakeCkbMinter`: Deterministic in-memory Pudge-format xUDT minter for `--sim` mode and unit tests (validates real `ckt1...` addresses via `@ckb-ccc/core`, computes real `occupiedSize` and `lockHash`, tracks simulated CKB treasury reserve, returns realistic `0x...` 32-byte tx hashes).
- `LiveCkbMinter`: Real `@ckb-ccc/core` `ClientPublicTestnet` + `SignerCkbPrivateKey` (reads issuer private key from `SUSD_ISSUER_KEY_FILE` with `0o600` permission check). Builds a real xUDT issuance transaction:
  - Includes at least one input cell locked by the issuer lock (owner mode, authorizing xUDT minting!).
  - Adds the canonical Pudge xUDT `cell_dep` (`type_id` / `out_point`).
  - Creates output `[0]` locked to recipient `to.script`, `type: susdType`, `data: ccc.numLeToBytes(amountUnits, 16)`, `capacity: max(occupiedCapacity, 150 CKB)`.
  - Completes inputs & change cleanly with `tx.completeInputsByCapacity(signer)` and `tx.completeFeeBy(signer, 2000n)`.
  - Signs and submits via `signer.sendTransaction(tx)` and records spent outpoints to avoid UTXO races.

### 3.4 Public Fiber Liquidity Hub Adapter (`src/fiber/hub.ts`)

- Interface `FiberHub`:
  - `mode: "simulated" | "live"`
  - `status(): Promise<HubStatus>` (node ID, public multiaddrs, announced name, connected peer count, active SUSD channel count, total local & remote SUSD channel capacity, hub L1 CKB address, hub L1 SUSD balance)
  - `listPublicChannels(): Promise<PublicChannelSummary[]>` (sanitized list: channelId, peerId, state, localBalanceUnits, remoteBalanceUnits, isPublic)
  - `openInboundChannel(multiaddr: string, fundingUnits: bigint): Promise<{ peerId: string; temporaryChannelId: string }>`
  - `createTestInvoice(amountUnits: bigint, memo?: string): Promise<{ invoiceAddress: string; paymentHash: string; amountUnits: bigint; expiresAt: number }>`
  - `invoiceStatus(paymentHash: string): Promise<{ paymentHash: string; status: "Open" | "Received" | "Paid" | "Cancelled" | "Expired" }>`
  - `payTestInvoice(invoiceAddress: string, maxAmountUnits: bigint): Promise<{ paymentHash: string; amountUnits: bigint; status: string; feeUnits: bigint }>`
- **Strict Multiaddr & SSRF Validation (`src/fiber/multiaddr.ts`):**
  - Accepts `/ip4/<ipv4>/tcp/<port>/p2p/<peerId>` and `/dns4/<host>/tcp/<port>/p2p/<peerId>` (rejecting invalid peer IDs, ports outside `1..65535`, malformed paths).
  - In `--live` mode (unless explicitly overridden in local Docker tests via `SUSD_ALLOW_PRIVATE_PEERS=1`), resolves hostnames and **blocks all non-public IPs** (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `100.64.0.0/10`, `0.0.0.0/8`, IPv6 loopback/ULA/link-local) so attackers cannot use `connect_peer` to probe internal VPS/cloud metadata services!
- Fiber identifies a connected peer by its compressed public key in `list_channels` and `open_channel`. The hub matches its SHA-256 multihash to the requested peer ID and dials the validated IPv4 address.
- **Bounded Test-Receive Invoice Verification:**
  - Before calling `send_payment` in `payTestInvoice`:
    1. Call Fiber RPC `parse_invoice` on the user's invoice string.
    2. Verify `currency` matches `Fibt` (testnet), `udt_type_script` matches the exact SUSD `typeScript` (rejects CKB or other UDT invoices!), `amount` is present, `amount > 0n`, and `amount <= maxAmountUnits` (`<= 5.00 SUSD`).
    3. Only then call `send_payment` with `max_fee_amount` capped tightly (e.g. `<= 0.10 SUSD`).
- `LiveFiberHub`: Talks to `nervos/fiber:0.11.0-rc2` JSON-RPC using Biscuit `Authorization: Bearer <token>` (read from `SUSD_FIBER_TOKEN_FILE`) with `AbortSignal.timeout(15000)` and zero secret leakage in errors or logs.
- The local Docker proof uses the dev chain’s `Fibd` currency and freshly issued dev UDT. Deployed Pudge nodes require `Fibt`.
- `FakeFiberHub`: In-memory simulated hub for `--sim` mode and unit tests supporting deterministic channel open, test invoice creation, one-click simulated settlement of test invoices, and bounded `payTestInvoice` checks.

---

## 4. HTTP API Contract (`src/server/app.ts`)

Default port: **`4190`** (`SUSD_PORT`), Vite dev server **`5190`**.

| Method & Path                                            | Purpose                                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/health`                                        | `{ ok, mode, network: "pudge-testnet", version, susdConfigured, hubReachable }`                                                                                                                                                                                    |
| `GET /api/token.json`                                    | Canonical machine-readable SUSD metadata (`name`, `symbol`, `decimals: 8`, `network`, `typeScript`, `cellDeps`, `fiberHub`, `fiberUdtWhitelistYaml`, `explorerBaseUrl`)                                                                                            |
| `GET /config/fiber-udt.yml`                              | Raw `text/yaml; charset=utf-8` snippet ready to paste into Fiber `config.yml`                                                                                                                                                                                      |
| `GET /api/config`                                        | Public dashboard payload: token metadata, faucet limits/drip amount, treasury CKB balance, hub status (peers, SUSD channels, available liquidity), `accessCodeRequired`, `turnstileSiteKey`, and `mode`                                                            |
| `GET /api/faucet/recent`                                 | Last 20 faucet drips (redacted/public fields only: `address` truncated + full, `amountUnits`, `txHash`, `explorerUrl`, `createdAt`, `mode`)                                                                                                                        |
| `POST /api/faucet/drip`                                  | Body: `{ address, accessCode?, turnstileToken? }`. Validates address, capacity, rate limits, treasury reserve, and mints `500.00 SUSD`. Returns `{ id, address, amountUnits, ckbCapacityShannons, txHash, explorerUrl, nextAllowedAt }`                            |
| `GET /api/channels`                                      | Live public SUSD channels on the hub + recent channel requests                                                                                                                                                                                                     |
| `POST /api/channels/request`                             | Body: `{ multiaddr, accessCode?, turnstileToken? }`. Validates multiaddr + SSRF + rate limits + no duplicate active channel for `peerId`, connects peer, opens `500.00 SUSD` public channel. Returns `{ peerId, temporaryChannelId, fundingUnits, nextAllowedAt }` |
| `POST /api/fiber/test-invoice`                           | Body: `{ amountUnits?, memo? }` (default `1.00 SUSD`, max `50.00 SUSD`). Creates a hub SUSD invoice builders can pay from their node to verify outbound routing. Returns `{ invoiceAddress, paymentHash, amountUnits, expiresAt }`                                 |
| `GET /api/fiber/test-invoice/:paymentHash`               | Polls settlement status (`Open` / `Received` / `Paid` / `Expired`) of a hub test invoice                                                                                                                                                                           |
| `POST /api/fiber/test-invoice/:paymentHash/simulate-pay` | Available **only** when `mode === "simulated"` (`403` in live mode) so local evaluators can watch live invoice settlement without a testnet node                                                                                                                   |
| `POST /api/fiber/pay-test`                               | Body: `{ invoice, accessCode?, turnstileToken? }`. Parses invoice, verifies exact SUSD `udt_type_script` and `0 < amount <= 5.00 SUSD`, enforces rate limits, pays live over Fiber. Returns `{ paymentHash, amountUnits, feeUnits, status }`                       |

### Security Headers & Static Asset Serving (`src/server/web.ts`)

- Strict CSP (`default-src 'self'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' data:`, `connect-src 'self'`, `frame-ancestors 'none'`, `base-uri 'self'`, `object-src 'none'`).
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: geolocation=(), microphone=(), camera=()`.
- Gzip compression on text/JS/CSS/JSON/SVG/YAML responses when `Accept-Encoding` includes `gzip`, immutable caching for hashed `/assets/*`, `no-cache` for `index.html`, and strict path traversal protection.
- Body size limit `64 KiB` on all JSON `POST` routes.

---

## 5. Web Portal Routes (`www/`)

Follows the **Mint Press & Treasury Utility** visual design system (documented in `brand.md`):

- **`/` (Faucet & Live Treasury):**
  - Clear editorial hero (_"No more sapa on Pudge Testnet."_) with live mode badge (`Pudge Testnet Live` vs `Simulated Development Mode`).
  - Live Treasury & Hub Telemetry Strip (`Issuer CKB Reserve`, `Hub SUSD Liquidity`, `Active SUSD Channels`, `Connected Peers`, `Drip Amount`).
  - Primary **Drip `500.00 SUSD`** card: `ckt1...` address input (with helpful inline validation & example format), optional access-code field when enabled, clear cooldown feedback, instant receipt card with copyable tx hash and Pudge Explorer link.
  - **Recent Drips** ledger table with relative timestamps and Pudge Explorer links.
- **`/hub` (Public Fiber Liquidity Hub & Live Ping Tester):**
  - Hub Identity Card: copyable `multiaddr`, `node_id`, `auto_accept_amount`, and quick `fnn-cli connect_peer` command.
  - **Request Inbound `500.00 SUSD` Channel** card: paste your node's `multiaddr` -> hub connects and opens a real public SUSD channel back to your node!
  - **Live Fiber Ping Tester** (2 side-by-side interactive cards):
    - _Test Receive:_ paste your `<= 5.00 SUSD` SUSD invoice -> hub pays it immediately and shows settlement receipt + payment hash.
    - _Test Send:_ click `Generate 1.00 SUSD Invoice` -> copy the invoice, pay it from your node, and watch live polling flip from `Open` to `Paid` (with a `Simulate Payment` button visible only in simulated mode).
  - **Active Public SUSD Channels** table showing local/remote SUSD balances across connected builder nodes.
- **`/docs` (2-Minute Builder Integration Guide):**
  - Copyable `SUSD` Token Script JSON + direct link to `/api/token.json` and `/config/fiber-udt.yml`.
  - Copyable Fiber `v0.11.0-rc2` `ckb.udt_whitelist` YAML block.
  - Copyable `fnn-cli` walkthrough (`connect_peer`, `open_channel` with SUSD `funding_udt_type_script`, `new_invoice`).
  - Copyable TypeScript `@ckb-ccc/core` & `fiber-lsp-sdk` snippet for integrating SUSD into any hackathon app.

---

## 6. Deployment & Operator Tooling (`deploy/testnet/`, `scripts/testnet-bootstrap.mjs`)

- **Digest-pinned Fiber node:** `nervos/fiber:0.11.0-rc2@sha256:825825143a5a36e4fc745ba3f52613e3ca32e44114f8aa175a3f6d20e5db25ec` with explicit `healthcheck` checking Pudge genesis hash via authenticated `fnn-cli`.
- **Two Compose overlays:**
  - `deploy/testnet/docker-compose.yml`: `hub` (`fnn`, exposing public P2P port `8228:8228/tcp`, keeping RPC `8227` private on loopback/internal Docker network) + `susd` (Node coordinator + static web portal on `127.0.0.1:4190:4190`).
  - `deploy/testnet/docker-compose.https.yml` + `deploy/testnet/Caddyfile`: Automatic Let's Encrypt HTTPS with `encode zstd gzip`, HSTS, strict reverse proxy forwarding `X-Forwarded-For` (`SUSD_TRUST_PROXY=1`).
- **Operator bootstrap CLI (`scripts/testnet-bootstrap.mjs`):**
  - `make testnet-init`: Generates fresh issuer CKB key (`secrets/issuer.ckb.key`), hub CKB key (`secrets/hub.ckb.key`), hub Fiber secret key (`secrets/hub.fiber.key`), Biscuit root key + scoped operator/health tokens (`secrets/operator.token`, `secrets/health.token`), derives the exact deterministic `SUSD` `type.args` (`<issuer_owner_lock_hash>00000000`), and renders `deploy/testnet/config.hub.yml` + `deploy/testnet/.env`. Refuses to overwrite existing secrets without `--force`.
  - `make testnet-status`: Queries Pudge CKB RPC + live hub Fiber RPC and prints issuer CKB address & balance (with `https://faucet.nervos.org/` link), hub CKB address & CKB/SUSD balances, hub public `multiaddr`, connected peers, and active SUSD channels.
  - `make testnet-fund-hub`: Uses `LiveCkbMinter.mintToHub` to mint initial SUSD liquidity (default `1,000,000.00 SUSD`, configurable via `--amount`) straight from the funded issuer wallet to the hub's CKB address so the hub immediately holds SUSD on-chain for channel opens.
  - `make testnet-verify`: Verifies live `/api/health`, `/api/token.json`, `/config/fiber-udt.yml`, live hub RPC reachability, and prints readiness summary.

### Coordinator process

After `make build`, run `node bin/susd.mjs --sim` or `--live`. Options are `--host`, `--port`, `--data-dir`, `--ckb-rpc`, `--fiber-rpc`, `--issuer-key-file`, `--fiber-token-file`, `--hub-multiaddr`, `--origin`, and `--trust-proxy`. Live startup checks the configured CKB endpoint’s genesis. Public API quantities are decimal strings in base units. Timestamps are Unix milliseconds. The development store defaults to `.sandbox/simulated`.

The browser loads the local theme bootstrap before rendering the faucet. Fonts are self-hosted. When the operator configures a Turnstile site key, a same-origin challenge frame loads the Cloudflare widget under a separate frame-specific CSP. Application pages keep their self-only scripts policy.

The packaged operator creates a raw 32-byte Fiber P2P key and a Fiber-compatible encrypted hub CKB key. Only the issuer key and scoped operator token are copied to the coordinator’s private tmpfs before dropping to UID 1000. The hub health token grants node-info read access. `init --rusd` includes the pinned upstream RUSD whitelist alongside SUSD. `--domain` and `--public-ip` set public announcements, with the explicit IPv4 address taking precedence. `verify` compares live public metadata to the locally derived issuer script.

## 7. Reproducible local verification

`make ci` typechecks the coordinator and portal, runs offline suites, and builds the production bundle. `make e2e` provisions a disposable CKB chain and two real Fiber nodes. It checks the hub’s on-chain UDT balance and the recipient’s channel balance increase, verifies rejected invoices remain open, observes settlement in both directions, and purges its Docker resources.

After building, `node scripts/check-browser.mjs` drives Chrome against isolated simulated stores at 375, 768, and 1280 CSS pixels in Light and Dark themes. It holds the first configuration response until the faucet heading appears, reloads the persisted theme, checks copy operations, and exercises cooldowns, channel requests, payments, and independent invoice polling. `SUSD_SCREENSHOTS` selects an output directory for the 1280px Light captures.
