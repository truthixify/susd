# SUSD (Sapa USD)

Sapa USD gives Nervos Fiber builders a Pudge Testnet xUDT, an L1 faucet, and a public liquidity hub they can run for their community. SUSD uses eight decimals, matching RUSD. Its identity comes from the issuer’s lock hash. Each installation publishes its own exact asset script at `/api/token.json`.

## Public deployment

Claim 500 SUSD, request a 500 SUSD inbound channel, or test a Fiber invoice on the public deployment. SUSD has zero mainnet value. [Faucet](https://susd.truthixify.dev/) · [Liquidity Hub](https://susd.truthixify.dev/hub) · [Builder Setup](https://susd.truthixify.dev/docs)

The initial mint delivered **1,000,000,000 SUSD** to the hub. Use the live token metadata to identify the asset and the YAML to configure your Fiber node. [Mint transaction](https://pudge.explorer.nervos.org/transaction/0x298a235591f27148dc8448308ce36b8f43fd96edfea6c0474e4786cbc21ed299) · [Token JSON](https://susd.truthixify.dev/api/token.json) · [Fiber whitelist](https://susd.truthixify.dev/config/fiber-udt.yml)

**On-chain SUSD transactions** counts every indexed CKB transaction that creates or spends a cell with this issuer’s exact SUSD type script. Expand the count on the faucet to see the ten latest transactions. The public API refreshes on demand with a one-minute cache and returns `total` and `recent` (hash and block number). Simulated mode returns a null total. [On-chain activity](https://susd.truthixify.dev/#on-chain) · [Activity JSON](https://susd.truthixify.dev/api/token/activity)

## Try the portal locally

With Node 24+ and npm installed, run:

```sh
make setup
make dev
```

Open **http://127.0.0.1:4190**. Simulated mode accepts `ckt1…` addresses, records receipts locally, and lets you settle an invoice without running a Fiber node.

## Two-minute builder setup

If you use an AI coding assistant, give it the [SUSD integration index](https://susd.truthixify.dev/llms.txt) for the asset script, Fiber configuration, and payment flows.

1. **Get SUSD.** Open the faucet at your operator’s portal. Submit your `ckt1…` wallet address for the default **500.00 SUSD** drip. The issuer funds the recipient cell’s CKB capacity. The receipt includes the transaction hash and explorer link.
2. **Whitelist the asset.** Open **Builder Setup** at `/docs`. Copy the `ckb.udt_whitelist` entry into your Fiber `v0.11.0-rc2` configuration and restart the node. Download the same YAML at `/config/fiber-udt.yml`. The guide also provides the token JSON, `fnn-cli` commands, and a TypeScript example for CCC and `fiber-lsp-sdk`.
3. **Get inbound liquidity.** In **Liquidity Hub** at `/hub`, submit your publicly reachable TCP multiaddr, including your peer ID. The hub opens a public SUSD channel to your node. Watch for `ChannelReady`. To open from your side, use the connection and funding commands in Builder Setup.
4. **Test both directions.** In **Test Receive**, paste an invoice created by your own node for up to **5.00 SUSD**. The hub pays it and returns the amount, fee, and hash. In **Test Send**, generate a **1.00 SUSD** hub invoice, choose **Copy payment command**, and run it on your own Fiber node. Your node needs outbound SUSD liquidity and a route to the hub. The page shows **Paid** when the invoice settles. In simulated mode, use **Simulate Payment**.

## Run your own installation

Use a Linux host with Node 24+, Docker Compose, a DNS name pointing to the host, and inbound TCP ports **80**, **443**, and **8228**. The coordinator and Fiber RPC host ports bind to loopback. Run the following commands from the repository root, substituting the actual domain and public IPv4 address.

```sh
make setup
make testnet-init ARGS="--domain hub.example.org --public-ip YOUR_PUBLIC_IPV4"
```

Back up the generated `deploy/testnet/secrets/`, `.env`, and `config.hub.yml` together. Replacing the issuer key changes the asset identity. Set optional access controls, reserve amounts, and quotas in the generated `.env`. Supported settings are listed in [the environment template](deploy/testnet/.env.example).

Fund **both printed addresses** with testnet CKB. The issuer supplies capacity for faucet cells and the initial mint. The hub needs its own CKB for channel funding. Check the balances, then mint the initial 1,000,000.00 SUSD to the hub. Use `ARGS="--amount 10000"` to choose a different amount. [Nervos testnet faucet](https://faucet.nervos.org/)

```sh
make testnet-status
make testnet-fund-hub
docker compose --env-file deploy/testnet/.env \
  -f deploy/testnet/docker-compose.yml \
  -f deploy/testnet/docker-compose.https.yml up -d --build
make testnet-status
make testnet-verify ARGS="--origin https://hub.example.org"
```

Verification checks the live health response, exact issuer script, whitelist, and hub identity. The base Compose file also supports a loopback-only portal at `http://127.0.0.1:4190`. The HTTPS overlay adds Caddy, HSTS, and trusted client IP forwarding.

## Local verification

```sh
make ci
make e2e
node scripts/check-browser.mjs
```

The Docker proof confirms a 500-unit L1 deposit to a local builder and opens a 500-unit public channel between two real Fiber nodes. It sends one unit in each direction and checks the builder’s balance after each payment. The proof uses disposable devnet UDT and removes its Docker resources afterward. Chrome checks three widths in both themes against isolated simulated coordinators. Set `CHROME_BIN` to select a browser and `SUSD_SCREENSHOTS` to save 1280px Light captures.

The coordinator CLI lists its flags with `node bin/susd.mjs --help` after `make build`.

## Portal design

The portal follows your device’s appearance by default, including changes while a page is open. Choose Light or Dark in the header to save an override, or choose System to follow your device again.

The Mint Press & Treasury Utility design uses a double-framed octagonal S seal and engraved banknote lines. Mint Paper and Vault Slate use emerald for primary actions and brass for warnings. Pair warnings with text and give keyboard focus a visible outline. [Theme colors and styles](www/src/styles.css) · [Treasury seal](www/src/components/SusdSeal.tsx)

The portal self-hosts Space Grotesk for headings, Plus Jakarta Sans for controls and prose, and JetBrains Mono for balances, addresses, and code. Use tabular figures so amounts stay aligned as the ledger updates. [Font definitions](www/src/fonts.css)
