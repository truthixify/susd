import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  access,
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  rm,
} from "node:fs/promises";
import { constants } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ccc } from "@ckb-ccc/core";
import { testnetClient } from "../dist/ckb/minter.js";
import { peerIdFromPubkey } from "../dist/fiber/multiaddr.js";
const screens = process.env.SUSD_SCREENSHOTS;
async function chromeBinary() {
  const choices = process.env.CHROME_BIN
    ? [process.env.CHROME_BIN]
    : [
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/google-chrome",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
      ];
  for (const file of choices) {
    try {
      await access(file, constants.X_OK);
      return file;
    } catch {}
  }
  throw new Error("Set CHROME_BIN to a Chrome or Chromium executable");
}
async function until(read, label, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    const v = await read();
    if (v) return v;
    await delay(45);
  } while (Date.now() < end);
  throw new Error("Timed out waiting for " + label);
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
  child.kill("SIGTERM");
  try {
    await exited;
  } finally {
    clearTimeout(timer);
  }
}
async function connect(url, onEvent) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let id = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const msg = JSON.parse(data);
    if (msg.id) {
      const req = pending.get(msg.id);
      if (req) {
        pending.delete(msg.id);
        clearTimeout(req.timer);
        if (msg.error) req.reject(Error(msg.error.message));
        else req.resolve(msg.result);
      }
    } else onEvent(msg.method, msg.params);
  });
  socket.addEventListener("close", () => {
    for (const req of pending.values()) {
      clearTimeout(req.timer);
      req.reject(Error("Chrome disconnected"));
    }
    pending.clear();
  });
  return {
    close: () => socket.close(),
    call(method, params = {}) {
      return new Promise((resolve, reject) => {
        const key = ++id;
        pending.set(key, {
          resolve,
          reject,
          timer: setTimeout(() => {
            pending.delete(key);
            reject(Error("CDP timeout: " + method));
          }, 15000),
        });
        socket.send(JSON.stringify({ id: key, method, params }));
      });
    },
  };
}
async function scenario(bin, width, theme) {
  const dir = await mkdtemp(join(tmpdir(), "susd-browser-"));
  let server, chrome, cdp;
  try {
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("SUSD_")),
    );
    server = spawn(
      process.execPath,
      [
        "bin/susd.mjs",
        "--sim",
        "--port",
        "0",
        "--data-dir",
        join(dir, "store"),
      ],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let banner = "";
    server.stdout.on("data", (b) => (banner += b));
    server.stderr.on("data", (b) => (banner += b));
    const origin = await until(() => {
      if (server.exitCode !== null)
        throw Error("Coordinator exited: " + banner);
      return /http:\/\/127\.0\.0\.1:\d+/.exec(banner)?.[0];
    }, "simulated server");
    const profile = join(dir, "profile");
    chrome = spawn(
      bin,
      [
        "--headless",
        "--disable-background-networking",
        "--no-first-run",
        "--disable-dev-shm-usage",
        "--remote-debugging-port=0",
        "--user-data-dir=" + profile,
        ...(process.getuid?.() === 0 ? ["--no-sandbox"] : []),
        "about:blank",
      ],
      { stdio: "ignore" },
    );
    const port = await until(async () => {
      if (chrome.exitCode !== null) throw Error("Chrome exited");
      try {
        return (
          await readFile(join(profile, "DevToolsActivePort"), "utf8")
        ).split("\n")[0];
      } catch {
        return false;
      }
    }, "DevTools port");
    const pages = await (
      await fetch("http://127.0.0.1:" + port + "/json/list")
    ).json();
    const errors = [],
      failures = [];
    const paused = new Map();
    let expectedCooldown = false,
      cooldownResponses = 0;
    const negative = (url) =>
      expectedCooldown && url === origin + "/api/faucet/drip";
    cdp = await connect(
      pages.find((p) => p.type === "page").webSocketDebuggerUrl,
      (method, p) => {
        if (method === "Fetch.requestPaused")
          paused.set(new URL(p.request.url).pathname, p.requestId);
        if (method === "Runtime.exceptionThrown")
          errors.push(
            p.exceptionDetails.exception?.description ??
              p.exceptionDetails.text,
          );
        if (
          method === "Runtime.consoleAPICalled" &&
          ["error", "assert"].includes(p.type)
        )
          errors.push(p.args.map((a) => a.value ?? a.description).join(" "));
        if (
          method === "Log.entryAdded" &&
          p.entry.level === "error" &&
          !(
            p.entry.source === "network" &&
            negative(p.entry.url) &&
            p.entry.text.includes("429")
          )
        )
          errors.push(p.entry.text);
        if (method === "Network.responseReceived" && p.response.status >= 400) {
          if (negative(p.response.url) && p.response.status === 429)
            cooldownResponses++;
          else failures.push(p.response.status + " " + p.response.url);
        }
        if (
          method === "Network.requestWillBeSent" &&
          /^https?:/.test(p.request.url) &&
          new URL(p.request.url).origin !== origin
        )
          failures.push("External resource: " + p.request.url);
        if (method === "Network.loadingFailed")
          failures.push(p.errorText + " (" + p.type + ")");
      },
    );
    const call = cdp.call;
    for (const name of ["Page", "Runtime", "Log", "Network"])
      await call(name + ".enable");
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source:
        "addEventListener('securitypolicyviolation', e => console.error('CSP ' + e.violatedDirective))",
    });
    await call("Page.bringToFront");
    await call("Emulation.setFocusEmulationEnabled", { enabled: true });
    await call("Browser.grantPermissions", {
      origin,
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    });
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height: width === 375 ? 812 : 960,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const evaluate = async (expression) => {
      const r = await call("Runtime.evaluate", {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture: true,
      });
      if (r.exceptionDetails)
        throw Error(
          r.exceptionDetails.exception?.description ?? r.exceptionDetails.text,
        );
      return r.result.value;
    };
    const wait = (expression, label) =>
      until(() => evaluate("Boolean(" + expression + ")"), label);
    const navigate = async (path) => {
      const result = await call("Page.navigate", { url: origin + path });
      assert.ok(!result.errorText, result.errorText);
      await wait(
        "location.pathname === " +
          JSON.stringify(path) +
          " && !!document.querySelector('h1')",
        "route " + path,
      );
    };
    const ready = () =>
      wait(
        "document.querySelector('.mode')?.textContent==='Simulated mode'",
        "simulated mode pill",
      );
    const button = (name) =>
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
    const click = async (selector) => {
      await wait(
        `Boolean(${selector}) && !(${selector}).disabled`,
        "enabled control " + selector,
      );
      await evaluate(`(${selector}).click()`);
    };
    const input = async (id, value) => {
      await evaluate(`document.getElementById(${JSON.stringify(id)}).focus()`);
      await call("Input.insertText", { text: value });
    };
    const systemAppearance = (value) =>
      call("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value }],
      });
    const checkAppearance = (value) => {
      const color = value === "dark" ? "rgb(12, 17, 15)" : "rgb(245, 247, 242)";
      return wait(
        `getComputedStyle(document.body).backgroundColor === ${JSON.stringify(color)}`,
        value + " canvas",
      );
    };
    const chooseTheme = async (value) => {
      await evaluate("document.querySelector('.theme select').focus()");
      const key = { system: "s", light: "l", dark: "d" }[value];
      await call("Input.dispatchKeyEvent", { type: "keyDown", key, text: key });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key });
      await wait(
        `document.querySelector('.theme select').value === ${JSON.stringify(value)}`,
        "select " + value + " theme",
      );
    };
    const layout = async (expectedMode = "Simulated mode") => {
      await evaluate("document.fonts.ready.then(()=>true)");
      const m = await evaluate(
        `(()=>{const pill=document.querySelector('.mode'),toggle=document.querySelector('.theme'),r=toggle.getBoundingClientRect();return {width:innerWidth,scroll:document.documentElement.scrollWidth,height:pill.getBoundingClientRect().height,white:getComputedStyle(pill).whiteSpace,button:[r.width,r.height]};})()`,
      );
      assert.equal(m.width, width);
      assert.ok(m.scroll <= width, JSON.stringify(m));
      assert.deepEqual(m.button, [44, 44]);
      assert.ok(m.height < 32);
      assert.equal(m.white, "nowrap");
      await checkAppearance(theme);
      assert.equal(
        await evaluate("document.querySelector('.wordmark').innerText.trim()"),
        "SUSD",
      );
      assert.equal(
        await evaluate("document.querySelector('.mode').innerText"),
        expectedMode,
      );
      assert.equal(
        await evaluate(
          "document.body.innerText.match(/Pudge Testnet/gi)?.length ?? 0",
        ),
        Number(expectedMode === "Pudge Testnet Live") +
          Number((await evaluate("location.pathname")) === "/"),
        "Show the network name only in the faucet headline and the live badge",
      );
    };
    const screenshot = async (name) => {
      if (!screens || width !== 1280 || theme !== "light") return;
      await evaluate("document.fonts.ready.then(()=>true)");
      const { cssContentSize } = await call("Page.getLayoutMetrics");
      const { data } = await call("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
        clip: {
          x: 0,
          y: 0,
          width,
          height: Math.ceil(cssContentSize.height),
          scale: 1,
        },
      });
      await mkdir(screens, { recursive: true });
      await writeFile(
        join(screens, name + ".png"),
        Buffer.from(data, "base64"),
      );
    };
    await call("Fetch.enable", {
      patterns: [
        { urlPattern: origin + "/api/config", requestStage: "Request" },
        { urlPattern: origin + "/api/token/activity", requestStage: "Request" },
      ],
    });
    await systemAppearance(theme);
    await navigate("/");
    await until(
      () => paused.size === 2,
      "held dashboard and activity responses",
    );
    await checkAppearance(theme);
    assert.equal(
      await evaluate("document.querySelector('.theme select').value"),
      "system",
    );
    assert.ok(
      await evaluate(
        "document.querySelector('h1').getBoundingClientRect().height>0 && document.querySelector('.mode').textContent==='Connecting'",
      ),
    );
    assert.equal(
      (await evaluate("document.querySelector('h1').innerText"))
        .split(/\s+/)
        .join(" "),
      "No more sapa on Pudge Testnet.",
    );
    const funded = await fetch(origin + "/api/config").then((r) => r.json());
    funded.mode = "live";
    funded.treasury.ckbShannons = "19984999997860";
    funded.hub.susdBalanceUnits = "100000000000000000";
    await call("Fetch.fulfillRequest", {
      requestId: paused.get("/api/config"),
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(JSON.stringify(funded)).toString("base64"),
    });
    const txHash = "0x" + "ab".repeat(32);
    await call("Fetch.fulfillRequest", {
      requestId: paused.get("/api/token/activity"),
      responseCode: 200,
      responseHeaders: [{ name: "Content-Type", value: "application/json" }],
      body: Buffer.from(
        JSON.stringify({
          total: 35,
          recent: [{ txHash, blockNumber: "23355011" }],
        }),
      ).toString("base64"),
    });
    await call("Fetch.disable");
    await wait(
      "document.querySelector('.mode')?.textContent==='Pudge Testnet Live'",
      "live mode pill",
    );
    assert.ok(
      await evaluate(
        "document.querySelector('.telemetry').innerText.includes('1,000,000,000.00')",
      ),
    );
    await layout("Pudge Testnet Live");
    await wait(
      "document.querySelector('#on-chain strong').textContent === '35'",
      "indexed transaction total",
    );
    await click("document.querySelector('#on-chain summary')");
    assert.equal(
      await evaluate("document.querySelector('#on-chain[open] td a').href"),
      "https://testnet.explorer.nervos.org/transaction/" + txHash,
    );
    assert.ok(
      await evaluate(
        "document.querySelector('#on-chain').innerText.includes('23,355,011')",
      ),
    );
    assert.ok(
      await evaluate(
        "[...document.querySelectorAll('.telemetry strong')].every(el => el.scrollWidth <= el.clientWidth)",
      ),
    );
    const opposite = theme === "dark" ? "light" : "dark";
    await systemAppearance(opposite);
    await checkAppearance(opposite);
    await chooseTheme(theme);
    await checkAppearance(theme);
    await call("Page.reload", { ignoreCache: true });
    await wait(
      "performance.getEntriesByType('navigation')[0]?.type==='reload' && document.querySelector('.mode')?.textContent==='Simulated mode'",
      "reloaded theme",
    );
    assert.equal(
      await evaluate("document.querySelector('.theme select').value"),
      theme,
    );
    await checkAppearance(theme);
    await chooseTheme("system");
    await checkAppearance(opposite);
    assert.equal(await evaluate("localStorage.getItem('susd-theme')"), null);
    await systemAppearance(theme);
    await layout();
    await wait(
      "document.querySelector('#on-chain strong').textContent === 'Simulated mode'",
      "simulation excludes on-chain counts",
    );
    const address = (
      await ccc.Address.fromKnownScript(
        testnetClient(),
        ccc.KnownScript.Secp256k1Blake160,
        "0x" + "35".repeat(20),
      )
    ).toString();
    await input("recipient", address);
    await click(button("Drip 500.00 SUSD"));
    await wait(
      "document.querySelector('.receipt')?.textContent.includes('500.00 SUSD') && document.querySelector('tbody tr')",
      "drip receipt and ledger",
    );
    assert.match(
      await evaluate("document.querySelector('.receipt a').href"),
      /^https:\/\/pudge\.explorer\.nervos\.org\/transaction\/0x[0-9a-f]{64}$/,
    );
    await layout();
    expectedCooldown = true;
    await click(button("Drip 500.00 SUSD"));
    await wait(
      "document.querySelector('.cooldown')?.textContent.match(/Next request in [0-9:]+/)?.[0]",
      "rate limit countdown",
    );
    assert.equal(cooldownResponses, 1);
    await navigate("/hub");
    await ready();
    await layout();
    assert.ok(
      await evaluate(
        "document.querySelector('.connection').textContent.includes('/tcp/8228/p2p/')",
      ),
    );
    await click("document.querySelector('[aria-label=\"Copy multiaddr\"]')");
    await wait(
      "document.querySelector('.connection .copy[aria-label=Copied]')!==null",
      "copied multiaddr",
    );
    const peer = peerIdFromPubkey("03" + "24".repeat(32));
    await input("peer", "/ip4/8.8.8.8/tcp/8228/p2p/" + peer);
    await click(button("Request 500.00 SUSD channel"));
    await wait(
      `document.querySelector('.receipt')?.textContent.includes('${peer}') && document.querySelector('tbody tr')?.textContent.includes('500.00')`,
      "inbound channel and ledger",
    );
    await click(button("Generate 1.00 SUSD Invoice"));
    await wait(
      "document.querySelector('.invoice-result .badge')?.textContent==='Open'",
      "open invoice",
    );
    await click(button("Simulate Payment"));
    await wait(
      "document.querySelector('.invoice-result .badge')?.textContent==='Paid'",
      "paid invoice",
    );
    const generated = await (
      await fetch(origin + "/api/fiber/test-invoice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ amountUnits: "300000000" }),
      })
    ).json();
    await input("invoice", generated.invoiceAddress);
    await click(button("Pay test invoice"));
    await wait(
      "document.querySelector('.ping-grid .receipt')?.textContent.includes('Payment settled')",
      "settled receipt",
    );
    assert.ok(
      (
        await evaluate(
          "document.querySelector('.ping-grid .receipt').textContent",
        )
      ).includes(generated.paymentHash),
    );
    await layout();
    // Settle independently to exercise status polling without the button's local state update.
    await click(button("Generate 1.00 SUSD Invoice"));
    await wait(
      "document.querySelector('.invoice-result .badge')?.textContent==='Open'",
      "fresh test invoice",
    );
    const invoice = await evaluate(
      "document.querySelector('.invoice-result pre').textContent",
    );
    const remote = await fetch(origin + "/api/fiber/pay-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invoice }),
    });
    assert.equal(remote.status, 200);
    await wait(
      "document.querySelector('.invoice-result .badge')?.textContent==='Paid'",
      "polled external settlement",
    );
    await navigate("/docs");
    await ready();
    await wait(
      "document.querySelectorAll('.guide pre').length===4",
      "builder code blocks",
    );
    await layout();
    const tokenResponse = await fetch(origin + "/api/token.json"),
      yamlResponse = await fetch(origin + "/config/fiber-udt.yml");
    assert.equal(tokenResponse.status, 200);
    assert.equal(yamlResponse.status, 200);
    const token = await tokenResponse.json(),
      yaml = await yamlResponse.text();
    assert.ok(
      yaml.includes(token.typeScript.args) &&
        yaml.includes(token.typeScript.code_hash),
    );
    assert.equal(
      await evaluate("document.querySelector('.guide pre').textContent"),
      yaml,
    );
    await click(button("Copy config.yml"));
    await wait(
      "document.querySelector('.guide [aria-label=Copied]')!==null",
      "accessible copy state",
    );
    assert.equal(await evaluate("navigator.clipboard.readText()"), yaml);
    await screenshot("docs");
    if (screens && width === 1280 && theme === "light") {
      await navigate("/");
      await ready();
      await wait("!!document.querySelector('tbody tr')", "recent drip");
      await screenshot("faucet");
      await navigate("/hub");
      await ready();
      await wait("!!document.querySelector('tbody tr')", "public channel");
      await screenshot("hub");
    }
    assert.deepEqual(
      errors,
      [],
      "Browser console, CSP or JavaScript errors: " + errors.join(", "),
    );
    assert.deepEqual(failures, [], "Network failures: " + failures.join(", "));
    console.log(
      width +
        "px " +
        theme +
        " passed · three routes, mint, cooldown, channel, both payment directions, polling and clipboard",
    );
  } finally {
    cdp?.close();
    try {
      await stop(chrome);
    } finally {
      await stop(server);
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    }
  }
}
const chrome = await chromeBinary();
for (const width of [375, 768, 1280])
  for (const theme of ["light", "dark"]) await scenario(chrome, width, theme);
