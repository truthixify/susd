import { useState } from "react";
import {
  ArrowRight,
  Coins,
  Clock3,
  Database,
  Network,
  Users,
  Landmark,
  Layers,
} from "lucide-react";
import { api, useResource, type Config, type Result } from "../api";
import { amount, formatCkb, relative, shorten } from "../format";
import { Banknote } from "../components/Banknote";
import {
  CopyButton,
  External,
  Feedback,
  GuardFields,
  useAction,
} from "../components/Controls";
export type PageProps = {
  config: Config | null;
  revision: number;
  refresh: () => void;
};
export function FaucetPage({ config: c, revision, refresh }: PageProps) {
  const [address, setAddress] = useState(""),
    [receipt, setReceipt] = useState<Result<"drip"> | null>(null),
    [guardKey, resetGuard] = useState(0);
  const action = useAction(),
    activity = useResource<Result<"tokenActivity">>(
      "/api/token/activity",
      revision,
      60000,
    ),
    recent = useResource<Result<"recent">>(
      "/api/faucet/recent",
      revision,
      20000,
    );
  const drip = c ? amount(c.dripUnits) : "…";
  const invalid = !!address && !address.startsWith("ckt1");
  const kpis = [
    { Icon: Coins, label: "Drip Size", value: drip, unit: "SUSD" },
    {
      Icon: Landmark,
      label: "Issuer CKB Reserve",
      value: c ? formatCkb(c.treasury.ckbShannons) : "…",
      unit: "CKB",
    },
    {
      Icon: Database,
      label: "Hub SUSD Liquidity",
      value: c ? amount(c.hub.susdBalanceUnits) : "…",
      unit: "SUSD",
    },
    {
      Icon: Layers,
      label: "Active Channels",
      value: c?.hub.activeChannels ?? "…",
      unit: "",
    },
    {
      Icon: Users,
      label: "Connected Peers",
      value: c?.hub.connectedPeers ?? "…",
      unit: "",
    },
  ];
  return (
    <>
      <header className="hero">
        <div>
          <p className="eyebrow">
            <span className="rule" />
            Sapa USD (SUSD)
          </p>
          <h1>
            No more sapa on
            <br />
            <em>Pudge Testnet.</em>
          </h1>
          <p className="intro">
            Get SUSD for your wallet or open a Fiber channel to test payments.
          </p>
        </div>
        <div className="note-wrap">
          <Banknote denomination={c ? drip.replace(/\.00$/, "") : "S"} />
        </div>
      </header>
      <section className="telemetry" aria-label="Treasury and hub telemetry">
        {kpis.map(({ Icon, label, value, unit }) => (
          <div key={label}>
            <span className="k-label">
              <Icon size={14} />
              {label}
            </span>
            <strong>
              {value} <small>{unit}</small>
            </strong>
          </div>
        ))}
      </section>
      <details id="on-chain" className="chain-activity">
        <summary>
          On-chain SUSD transactions{" "}
          <strong>
            {activity.error
              ? "Unavailable"
              : !activity.value
                ? "…"
                : activity.value.total === null
                  ? "Simulated mode"
                  : activity.value.total.toLocaleString("en-US")}
          </strong>
        </summary>
        <p className="muted">
          {activity.error ||
            (activity.value?.total === null
              ? "Live transaction history is available on the public faucet."
              : "Counts each confirmed CKB transaction that creates or spends an SUSD cell. Fiber payments happen off-chain.")}
        </p>
        {!activity.error && !!activity.value?.recent.length && (
          <div className="table-wrap">
            <table aria-label="Latest on-chain SUSD transactions">
              <thead>
                <tr>
                  <th>Latest transactions</th>
                  <th>Block</th>
                </tr>
              </thead>
              <tbody>
                {activity.value.recent.map(({ txHash, blockNumber }) => (
                  <tr key={txHash}>
                    <td>
                      <External
                        href={`https://testnet.explorer.nervos.org/transaction/${txHash}`}
                      >
                        {shorten(txHash)}
                      </External>
                    </td>
                    <td>{BigInt(blockNumber).toLocaleString("en-US")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </details>
      <div className="press-layout">
        <section className="card press">
          <div className="eyebrow">
            <span className="icon-box">
              <Coins size={18} />
            </span>{" "}
            L1 Faucet
          </div>
          <h2>Drip {drip} SUSD</h2>
          <p className="muted">
            Mint a funded SUSD cell directly to your wallet.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              void action.run(async () => {
                setReceipt(null);
                try {
                  setReceipt(
                    await api<Result<"drip">>("/api/faucet/drip", data),
                  );
                  refresh();
                } finally {
                  resetGuard((k) => k + 1);
                }
              });
            }}
          >
            <label htmlFor="recipient">Recipient address</label>
            <input
              id="recipient"
              name="address"
              autoComplete="off"
              spellCheck={false}
              placeholder="ckt1…"
              value={address}
              required
              aria-invalid={invalid}
              aria-describedby="address-hint"
              onChange={(e) => setAddress(e.target.value.trim())}
            />
            <small id="address-hint" className={invalid ? "invalid" : "hint"}>
              {invalid
                ? "Use a testnet address beginning with ckt1."
                : "Your address should begin with ckt1."}
            </small>
            <GuardFields config={c} key={guardKey} />
            <button className="primary" disabled={!c || invalid || action.busy}>
              {action.busy ? "Minting…" : "Drip " + drip + " SUSD"}{" "}
              <ArrowRight size={17} />
            </button>
          </form>
          <Feedback error={action.error} />
          {receipt && (
            <div className="receipt" role="status">
              <h3>Minted receipt</h3>
              <p>
                {amount(receipt.amountUnits)} SUSD ·{" "}
                {formatCkb(receipt.ckbCapacityShannons)} CKB capacity
              </p>
              <code>{receipt.txHash}</code>
              <div className="receipt-actions">
                <CopyButton text={receipt.txHash} label="Copy tx hash" />
                <External href={receipt.explorerUrl}>View transaction</External>
              </div>
            </div>
          )}
        </section>
        <aside className="policy">
          <h2>Treasury policy</h2>
          <div>
            <Clock3 />
            <section>
              <h3>Address cooldown</h3>
              <p>
                One drip per wallet every{" "}
                {c ? c.limits.addressCooldown / 3600 : "…"} hours.
              </p>
            </section>
          </div>
          <div>
            <Coins />
            <section>
              <h3>Cell capacity included</h3>
              <p>The treasury funds the CKB needed to hold your SUSD.</p>
            </section>
          </div>
          <div>
            <Network />
            <section>
              <h3>Put SUSD to work</h3>
              <p>Open a channel and test a payment.</p>
              <a href="/hub">
                Explore the liquidity hub <ArrowRight size={14} />
              </a>
            </section>
          </div>
        </aside>
      </div>
      <section className="ledger">
        <h2>Recent Drips</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {["Time", "Recipient", "Amount", "Transaction"].map((t) => (
                  <th key={t}>{t}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {recent.value?.map((d) => (
                <tr key={d.id}>
                  <td>{relative(d.createdAt)}</td>
                  <td title={d.address}>{shorten(d.address)}</td>
                  <td>{amount(d.amountUnits)} SUSD</td>
                  <td>
                    <External href={d.explorerUrl}>
                      {shorten(d.txHash)}
                    </External>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!recent.value?.length && (
          <div className="empty">
            {recent.error ||
              (recent.value
                ? "No drips recorded yet."
                : "Loading treasury ledger…")}
          </div>
        )}
      </section>
    </>
  );
}
