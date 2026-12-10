import { useResource, type Result } from "../api";
import type { PageProps } from "./FaucetPage";
import { Code } from "../components/Controls";
import { connect } from "./HubPage";
export function DocsPage({ config: c, revision }: PageProps) {
  const { value: token, error } = useResource<Result<"tokenMetadata">>(
    "/api/token.json",
    revision,
  );
  const type = token?.typeScript;
  const script = JSON.stringify(type);
  const cli =
    c && type
      ? [
          connect(c.hub.multiaddrs[0] ?? ""),
          "fnn-cli channel open_channel --pubkey " +
            c.hub.nodeId +
            " --funding-amount 0x" +
            BigInt(c.channelUnits).toString(16) +
            " --funding-udt-type-script '" +
            script +
            "'",
          "fnn-cli invoice new_invoice --currency Fibt --amount 0x5f5e100 --udt-type-script '" +
            script +
            "'",
        ].join("\n\n")
      : "";
  const snippet = `import { ccc } from "@ckb-ccc/core";
import type { FundingTerms, Script } from "fiber-lsp-sdk";

const susd = ${JSON.stringify(type, null, 2)} satisfies Script;
const typeScript = ccc.Script.from({
  codeHash: susd.code_hash,
  hashType: susd.hash_type,
  args: susd.args,
});
const asset: Pick<FundingTerms, "fundingAmount" | "udtTypeScript"> = {
  fundingAmount: 500n * 100_000_000n,
  udtTypeScript: susd,
};`;
  return (
    <>
      <header className="page-head">
        <p className="eyebrow">
          <span className="rule" />
          Builder Setup
        </p>
        <h1>
          2-Minute <em>Builder Setup.</em>
        </h1>
        <p className="intro">
          Add SUSD to your Fiber v0.11.0-rc2 node, connect to the hub, and use
          the asset in your app.
        </p>
      </header>
      {error && <p role="alert">{error}</p>}
      <div className="guide">
        <section>
          <span className="step">01</span>
          <div>
            <h2>Add SUSD to Fiber</h2>
            <p>
              Merge the whitelist into your node’s config.yml, then restart
              Fiber.
            </p>
            {token && (
              <Code label="config.yml" value={token.fiberUdtWhitelistYaml} />
            )}
            <a href="/config/fiber-udt.yml" download="fiber-udt.yml">
              Download whitelist YAML ↓
            </a>
          </div>
        </section>
        <section>
          <span className="step">02</span>
          <div>
            <h2>Connect and open a channel</h2>
            <p>
              Run these commands on your funded builder node.
              {c?.mode === "simulated"
                ? " The displayed identity is simulated. Use the live portal for a routable peer."
                : ""}
            </p>
            {cli && <Code label="fnn-cli" value={cli} />}
          </div>
        </section>
        <section>
          <span className="step">03</span>
          <div>
            <h2>Use SUSD in TypeScript</h2>
            <p>
              Reuse the same script for CKB transactions and Fiber channel
              funding.
            </p>
            {type && (
              <>
                <Code label="TypeScript" value={snippet} />
                <Code
                  label="Token script JSON"
                  value={JSON.stringify(type, null, 2)}
                />
              </>
            )}
            <a href="/api/token.json">Open token metadata ↗</a>
          </div>
        </section>
      </div>
    </>
  );
}
