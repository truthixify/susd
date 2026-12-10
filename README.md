# SUSD (Sapa USD)

**Community Pudge Testnet xUDT stablecoin, rate-limited faucet, and public Nervos Fiber liquidity hub.**

SUSD (`Sapa USD`, 8 decimals matching Pudge `RUSD`) gives Nervos Fiber hackathon builders instant, reliable testnet USD liquidity without getting blocked by dry third-party faucets.

## What SUSD Provides

1. **Pudge Testnet xUDT (`SUSD`):** Standard CKB xUDT with `8` decimals (`1 SUSD = 100,000,000` base units), issued directly from the operator's Pudge issuer lock with zero custom smart contract risk.
2. **Rate-Limited L1 Faucet:** Drips `500.00 SUSD` to any valid Pudge `ckt1...` address (automatically sizing cell CKB capacity for standard secp256k1, JoyID, Omnilock, and Fiber funding locks) with per-address, per-IP, daily global, and treasury reserve guards.
3. **Public Fiber Liquidity Hub & Inbound Channel Opener:** Runs a public `nervos/fiber:0.11.0-rc2` node on Pudge that auto-accepts SUSD channels and opens a bounded inbound `500.00 SUSD` channel back to any builder node on request.
4. **Live Fiber Ping Tester:** Builders can test **receiving** SUSD (the hub pays a `<= 5.00 SUSD` SUSD invoice on demand) and **sending** SUSD (generate a `1.00 SUSD` hub invoice and watch live settlement).
5. **Copy-Paste Builder Config:** One-click `config.yml` (`ckb.udt_whitelist`), TypeScript `@ckb-ccc/core` / `fiber-lsp-sdk` asset snippet, `fnn-cli` commands, and `/api/token.json`.

## Quick Start (Local Simulated Mode)

```bash
make setup
make dev
```

Open `http://127.0.0.1:4190`. Simulated mode runs without CKB or Fiber credentials and is clearly labeled in the UI.

## Portal

Open `/` to mint a drip, `/hub` to request a channel or test a payment, and `/docs` for the 2-Minute Builder Setup. Each route follows the [Mint Press design system](brand.md) and includes a persistent Light/Dark toggle.

## Specification

Read [docs/spec.md](docs/spec.md) for the full asset definition, xUDT script constants, rate-limit policy, HTTP API, Fiber Hub RPC behavior, and VPS deployment kit.

The coordinator CLI supports `node bin/susd.mjs --help` after `make build`. Use `--data-dir` to select the durable state directory. Simulated and live mode have separate defaults.

## Operator kit

`make testnet-init ARGS="--domain hub.example.org --public-ip YOUR_PUBLIC_IPV4"` generates the issuer and hub identities, private credentials, and Fiber configuration. The command prints the two Pudge addresses. Keep the generated files backed up together. Use `make testnet-status` to inspect balances and `make testnet-verify ARGS="--origin https://hub.example.org"` to verify a running installation. The HTTPS overlay enables Caddy and trusted forwarding. See [the deployment contract](docs/spec.md#6-deployment--operator-tooling-deploytestnet-scriptstestnet-bootstrapmjs).
