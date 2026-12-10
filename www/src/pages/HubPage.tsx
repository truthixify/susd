import { useEffect, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, ArrowRight, Network } from "lucide-react";
import { api, useResource, type Result } from "../api";
import { amount, shorten } from "../format";
import {
  Code,
  CopyButton,
  Feedback,
  GuardFields,
  useAction,
} from "../components/Controls";
import type { PageProps } from "./FaucetPage";
export const connect = (addr: string) =>
  "fnn-cli peer connect_peer --address '" + addr.replaceAll("'", "'\\''") + "'";
export function HubPage({ config: c, revision, refresh }: PageProps) {
  const channel = useAction(),
    receive = useAction(),
    send = useAction();
  const [opened, setOpened] = useState<Result<"requestChannel"> | null>(null),
    [paid, setPaid] = useState<Result<"payTestInvoice"> | null>(null),
    [inv, setInv] = useState<Result<"createTestInvoice"> | null>(null),
    [status, setStatus] = useState(""),
    [pollError, setPollError] = useState(""),
    [guard, reset] = useState([0, 0]);
  const channels = useResource<Result<"channels">>(
    "/api/channels",
    revision,
    12000,
  );
  const addr = c?.hub.multiaddrs[0] ?? "",
    funding = c ? amount(c.channelUnits) : "…",
    max = c ? amount(c.pingMaxUnits) : "…";
  useEffect(() => {
    if (!inv) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const data = await api<{ status: string }>(
          "/api/fiber/test-invoice/" + inv!.paymentHash,
          undefined,
          ctrl.signal,
        );
        if (ctrl.signal.aborted) return;
        setStatus(data.status);
        setPollError("");
        if (!["Open", "Received"].includes(data.status)) return;
      } catch {
        if (ctrl.signal.aborted) return;
        setPollError("Checking settlement again…");
      }
      timer = setTimeout(poll, 1500);
    }
    void poll();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [inv]);
  return (
    <>
      <header className="page-head">
        <p className="eyebrow">
          <span className="rule" />
          Nervos Fiber
        </p>
        <h1>
          Liquidity <em>Hub.</em>
        </h1>
        <p className="intro">
          Connect your node, request inbound liquidity, and test SUSD payments
          in both directions.
        </p>
      </header>
      <div className="hub-top">
        <section className="connection">
          <h2>
            <Network size={21} /> Hub connection
          </h2>
          <dl>
            <dt>Node ID</dt>
            <dd>
              <code>{c?.hub.nodeId ?? "Loading…"}</code>
              {c && <CopyButton text={c.hub.nodeId} label="Copy node ID" />}
            </dd>
            <dt>Public multiaddr</dt>
            <dd>
              <code>{addr || "Unavailable"}</code>
              {addr && <CopyButton text={addr} label="Copy multiaddr" />}
            </dd>
            <dt>auto_accept_amount</dt>
            <dd>
              <code>{c?.hub.autoAcceptAmount ?? "…"}</code>
              {c && (
                <CopyButton
                  text={c.hub.autoAcceptAmount}
                  label="Copy threshold"
                />
              )}
            </dd>
          </dl>
          {addr && <Code label="Connect command" value={connect(addr)} />}
        </section>
        <section className="card">
          <p className="eyebrow">Inbound liquidity</p>
          <h2>Request inbound channel</h2>
          <p className="muted">
            The hub opens a public {funding} SUSD channel to your node.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const b = Object.fromEntries(new FormData(e.currentTarget));
              void channel.run(async () => {
                setOpened(null);
                try {
                  setOpened(
                    await api<Result<"requestChannel">>(
                      "/api/channels/request",
                      b,
                    ),
                  );
                  refresh();
                } finally {
                  reset(([a, b]) => [a + 1, b]);
                }
              });
            }}
          >
            <label htmlFor="peer">Your node multiaddr</label>
            <input
              id="peer"
              name="multiaddr"
              placeholder="/ip4/…/tcp/8228/p2p/…"
              required
              spellCheck={false}
            />
            <small className="hint">
              Use a public IPv4 or DNS address with a TCP port and peer ID.
            </small>
            <GuardFields key={guard[0]} config={c} />
            <button className="primary" disabled={!c || channel.busy}>
              {channel.busy
                ? "Opening…"
                : "Request " + funding + " SUSD channel"}{" "}
              <ArrowRight size={16} />
            </button>
          </form>
          <Feedback error={channel.error} />
          {opened && (
            <div className="receipt" role="status">
              <h3>Channel requested</h3>
              <p>{amount(opened.fundingUnits)} SUSD</p>
              <Code label="Peer ID" value={opened.peerId} />
              <Code
                label="Temporary channel ID"
                value={opened.temporaryChannelId}
              />
            </div>
          )}
        </section>
      </div>
      <section className="section">
        <h2>Live Fiber Ping Tester</h2>
        <div className="ping-grid">
          <article className="card">
            <span className="icon-box">
              <ArrowDownLeft />
            </span>
            <h3>Test Receive</h3>
            <p className="muted">
              Create an invoice on your own Fiber node for up to {max} SUSD,
              then paste it here so the hub can pay you.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const b = Object.fromEntries(new FormData(e.currentTarget));
                void receive.run(async () => {
                  setPaid(null);
                  try {
                    setPaid(
                      await api<Result<"payTestInvoice">>(
                        "/api/fiber/pay-test",
                        b,
                      ),
                    );
                    refresh();
                  } finally {
                    reset(([a, b]) => [a, b + 1]);
                  }
                });
              }}
            >
              <label htmlFor="invoice">Your SUSD invoice</label>
              <textarea
                id="invoice"
                name="invoice"
                rows={2}
                placeholder={c?.mode === "simulated" ? "susd-sim-…" : "fibt…"}
                required
              />
              <GuardFields key={guard[1]} config={c} />
              <button className="primary" disabled={!c || receive.busy}>
                {receive.busy ? "Paying…" : "Pay test invoice"}{" "}
                <ArrowRight size={16} />
              </button>
            </form>
            <Feedback error={receive.error} />
            {paid && (
              <div className="receipt" role="status">
                <h3>Payment settled</h3>
                <p>
                  {amount(paid.amountUnits)} SUSD · Fee {amount(paid.feeUnits)}{" "}
                  SUSD
                </p>
                <Code label="Payment hash" value={paid.paymentHash} />
              </div>
            )}
          </article>
          <article className="card">
            <span className="icon-box">
              <ArrowUpRight />
            </span>
            <h3>Test Send</h3>
            <p className="muted">
              Generate an invoice for 1.00 SUSD and pay it from your own Fiber
              node. You need outbound SUSD liquidity and a route to the hub.
            </p>
            {c?.mode === "live" && c.hub.activeChannels === 0 && (
              <p className="muted">
                No public SUSD channel is ready yet. You can{" "}
                <a href="#peer">request an inbound channel</a>, then use Test
                Receive to put SUSD on your side of it.
              </p>
            )}
            <button
              className="secondary"
              disabled={!c || send.busy}
              onClick={() =>
                void send.run(async () => {
                  const i = await api<Result<"createTestInvoice">>(
                    "/api/fiber/test-invoice",
                    {},
                  );
                  setStatus("Open");
                  setInv(i);
                })
              }
            >
              Generate 1.00 SUSD Invoice <ArrowRight size={16} />
            </button>
            {inv && (
              <div className="invoice-result">
                <Code label="Invoice" value={inv.invoiceAddress} />
                {c?.mode === "live" && status === "Open" && (
                  <CopyButton
                    label="Copy payment command"
                    text={`fnn-cli payment send_payment --invoice '${inv.invoiceAddress.replaceAll("'", "'\\''")}'`}
                  />
                )}
                <span className="badge" role="status">
                  {status}
                </span>
                {c?.mode === "simulated" && status === "Open" && (
                  <button
                    className="secondary"
                    disabled={send.busy}
                    onClick={() =>
                      void send.run(async () => {
                        const data = await api<{ status: string }>(
                          "/api/fiber/test-invoice/" +
                            inv.paymentHash +
                            "/simulate-pay",
                          {},
                        );
                        setStatus(data.status);
                      })
                    }
                  >
                    Simulate Payment
                  </button>
                )}
                <small>{pollError}</small>
              </div>
            )}
            <Feedback error={send.error} />
          </article>
        </div>
      </section>
      <section className="ledger">
        <h2>Active Public SUSD Channels</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {[
                  "Peer",
                  "State",
                  "Local SUSD",
                  "Remote SUSD",
                  "Liquidity split",
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {channels.value?.channels.map((ch) => {
                const l = BigInt(ch.localBalanceUnits),
                  sum = l + BigInt(ch.remoteBalanceUnits);
                return (
                  <tr key={ch.channelId}>
                    <td title={ch.peerId}>{shorten(ch.peerId)}</td>
                    <td>{ch.state}</td>
                    <td>{amount(l)}</td>
                    <td>{amount(ch.remoteBalanceUnits)}</td>
                    <td>
                      <meter
                        min={0}
                        max={100}
                        value={sum ? Number((l * 100n) / sum) : 0}
                        aria-label="Local liquidity share"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!channels.value?.channels.length && (
          <p className="empty">
            {channels.error ||
              (channels.value
                ? "No public SUSD channels yet."
                : "Loading public channels…")}
          </p>
        )}
      </section>
    </>
  );
}
