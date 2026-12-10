import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SusdSeal } from "./components/SusdSeal";
import { ThemeToggle } from "./components/ThemeToggle";
import { FaucetPage } from "./pages/FaucetPage";
import { DocsPage } from "./pages/DocsPage";
import { HubPage } from "./pages/HubPage";
import { useResource, type Config } from "./api";
import "./fonts.css";
import "./styles.css";
function App() {
  const [revision, setRevision] = useState(0);
  const { value: config, error } = useResource<Config>(
    "/api/config",
    revision,
    20000,
  );
  const path = location.pathname;
  const props = { config, revision, refresh: () => setRevision((n) => n + 1) };
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="mast">
        <div className="nav-inner">
          <a className="wordmark" href="/" aria-label="SUSD faucet">
            <SusdSeal />
            SUSD <span>Pudge Testnet</span>
          </a>
          <nav aria-label="Primary navigation">
            {[
              ["/", "Faucet"],
              ["/hub", "Liquidity Hub"],
              ["/docs", "Builder Setup"],
            ].map(([url, title]) => (
              <a
                href={url}
                key={url}
                aria-current={path === url ? "page" : undefined}
              >
                {title}
              </a>
            ))}
          </nav>
          <div className="nav-tools">
            <span className={"mode " + (config?.mode === "live" ? "live" : "")}>
              <i />
              {config
                ? config.mode === "live"
                  ? "Pudge Testnet Live"
                  : "Simulated mode"
                : "Connecting"}
            </span>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main id="main" className="container">
        {error && (
          <div className="notice error" role="alert">
            {error}{" "}
            <button className="copy" onClick={props.refresh}>
              Retry
            </button>
          </div>
        )}
        {path === "/hub" ? (
          <HubPage {...props} />
        ) : path === "/docs" ? (
          <DocsPage {...props} />
        ) : (
          <FaucetPage {...props} />
        )}
      </main>
      <footer>
        <div className="foot-inner">
          <div className="foot-brand">
            <SusdSeal />
            <div>
              <strong>Sapa USD</strong>
              <small>Pudge Testnet · Community treasury</small>
            </div>
          </div>
          <div className="foot-links">
            <a href="/api/token.json">Token JSON</a>
            <a href="/config/fiber-udt.yml">Fiber YAML</a>
            <a href="https://pudge.explorer.nervos.org">Pudge Explorer ↗</a>
            <a href="https://faucet.nervos.org/">CKB faucet ↗</a>
          </div>
        </div>
      </footer>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
