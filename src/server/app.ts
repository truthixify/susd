import { createServer, type IncomingMessage } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { SusdService, HttpError } from "../service.js";
import { security, send, serveWeb } from "./web.js";
import { renderFiberUdtWhitelistYaml } from "../susd.js";
async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (Number(req.headers["content-length"]) > 65536)
    throw new HttpError(413, "JSON body exceeds 64 KiB");
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json")
    throw new HttpError(415, "Expected application/json");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 65536) {
      req.resume();
      throw new HttpError(413, "JSON body exceeds 64 KiB");
    }
    chunks.push(chunk);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString());
    if (!v || typeof v !== "object" || Array.isArray(v)) throw Error();
    return v;
  } catch {
    throw new HttpError(400, "Expected a JSON object");
  }
}
function field(v: unknown, name: string) {
  if (typeof v !== "string" || !v.trim())
    throw new HttpError(400, "Missing or invalid " + name);
  return v;
}
interface Options {
  origin?: string;
  host?: string;
  trustProxy?: boolean;
  webDir?: string;
  fetchVerify?: typeof fetch;
}
function clientIp(req: IncomingMessage, trust: boolean) {
  if (trust) {
    const headers = req.headers;
    const forwarded = headers["x-forwarded-for"];
    const candidate =
      typeof forwarded === "string"
        ? forwarded.split(",").at(-1)?.trim()
        : headers["cf-connecting-ip"];
    if (typeof candidate === "string" && isIP(candidate)) return candidate;
  }
  return req.socket.remoteAddress ?? "unknown";
}
function policy(req: IncomingMessage, o: Options) {
  const port = req.socket.localPort;
  const hosts = new Set(
    ["127.0.0.1", "localhost", "[::1]", o.host]
      .filter(Boolean)
      .map((host) => host + ":" + port),
  );
  if (o.origin) hosts.add(new URL(o.origin).host);
  if (!req.headers.host || !hosts.has(req.headers.host))
    throw new HttpError(403, "Invalid request host");
  const origin = req.headers.origin;
  if (
    origin &&
    origin !==
      (o.origin ? new URL(o.origin).origin : "http://" + req.headers.host)
  )
    throw new HttpError(403, "Cross-origin request rejected");
}
async function authorize(
  req: IncomingMessage,
  b: Record<string, unknown>,
  s: SusdService,
  ip: string,
  transport: typeof fetch,
) {
  const cfg = s.settings;
  if (cfg.accessCode) {
    const supplied = req.headers["x-susd-access-code"] ?? b.accessCode;
    const digest = (s: string) => createHash("sha256").update(s).digest();
    if (
      typeof supplied !== "string" ||
      !timingSafeEqual(digest(supplied), digest(cfg.accessCode))
    )
      throw new HttpError(401, "Builder access code required");
  }
  if (cfg.turnstileSecret) {
    if (typeof b.turnstileToken !== "string" || !b.turnstileToken)
      throw new HttpError(403, "Complete the verification challenge");
    let success = false;
    try {
      const r = await transport(
        "https://challenges.cloudflare.com/turnstile/v0/siteverify",
        {
          method: "POST",
          body: new URLSearchParams({
            secret: cfg.turnstileSecret,
            response: b.turnstileToken,
            remoteip: ip,
          }),
          signal: AbortSignal.timeout(10000),
        },
      );
      success = r.ok && (await r.json()).success === true;
    } catch {
      throw new HttpError(503, "Verification service unavailable");
    }
    if (!success) throw new HttpError(403, "Verification challenge failed");
  }
}
function publicError(error: unknown) {
  if (error instanceof HttpError) return error;
  const msg = error instanceof Error ? error.message : "";
  if (/^Peer already/.test(msg)) return new HttpError(409, msg);
  if (/^(?:Treasury reserve|Insufficient hub)/.test(msg))
    return new HttpError(503, msg);
  if (
    /^(?:Expected |Invalid peer|Invalid Fiber peer|Peer must|Enter a Pudge|Invalid Pudge|Recipient lock|Invoice (must|is|amount|currency)|Unknown simulated|Invalid Fiber amount)/.test(
      msg,
    )
  )
    return new HttpError(400, msg);
  if (msg === "Fiber RPC failed (parse_invoice)")
    return new HttpError(400, "Invalid Fiber invoice");
  return new HttpError(502, "Treasury or Fiber service unavailable");
}
export function createApp(service: SusdService, o: Options = {}) {
  return createServer(async (req, res) => {
    security(res);
    const json = (v: unknown, code = 200) =>
      send(
        req,
        res,
        JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)),
        "application/json; charset=utf-8",
        code,
      );
    try {
      policy(req, o);
      let path: string;
      try {
        path = decodeURIComponent((req.url ?? "/").split("?")[0]);
      } catch {
        throw new HttpError(400, "Malformed path");
      }
      if (
        !path.startsWith("/") ||
        path.includes("//") ||
        path.includes("\\") ||
        path.includes("\0") ||
        path.split("/").some((v) => v === ".." || v === ".")
      )
        throw new HttpError(400, "Invalid path");
      const ip = clientIp(req, !!o.trustProxy);
      if (req.method === "GET") {
        switch (path) {
          case "/api/health": {
            const [susdConfigured, hubReachable] = await Promise.all(
              [service.minter.susdTypeScript(), service.hub.status()].map((p) =>
                p.then(
                  () => true,
                  () => false,
                ),
              ),
            );
            return json(
              {
                ok: susdConfigured && hubReachable,
                mode: service.mode,
                network: "pudge-testnet",
                version: "0.1.0",
                susdConfigured,
                hubReachable,
              },
              susdConfigured && hubReachable ? 200 : 503,
            );
          }
          case "/api/token.json":
            return json(await service.tokenMetadata());
          case "/api/token/activity":
            return json(await service.tokenActivity());
          case "/api/config":
            return json(await service.publicConfig());
          case "/config/fiber-udt.yml":
            return send(
              req,
              res,
              renderFiberUdtWhitelistYaml(
                (await service.minter.susdTypeScript()).args,
              ),
              "text/yaml; charset=utf-8",
            );
          case "/api/faucet/recent":
            return json(service.recent());
          case "/api/channels":
            return json(await service.channels());
        }
        const hash = /^\/api\/fiber\/test-invoice\/(0x[a-f0-9]{64})$/.exec(
          path,
        )?.[1];
        if (hash) return json(await service.getTestInvoice(hash));
      }
      if (req.method === "POST" && path.startsWith("/api/")) {
        const b = await body(req);
        if (
          [
            "/api/faucet/drip",
            "/api/channels/request",
            "/api/fiber/pay-test",
          ].includes(path)
        )
          await authorize(req, b, service, ip, o.fetchVerify ?? fetch);
        switch (path) {
          case "/api/faucet/drip":
            return json(
              await service.drip({ address: field(b.address, "address"), ip }),
            );
          case "/api/channels/request":
            return json(
              await service.requestChannel({
                multiaddr: field(b.multiaddr, "multiaddr"),
                ip,
              }),
            );
          case "/api/fiber/test-invoice": {
            if (
              b.amountUnits !== undefined &&
              (typeof b.amountUnits !== "string" ||
                !/^\d{1,39}$/.test(b.amountUnits))
            )
              throw new HttpError(400, "Invalid amountUnits");
            return json(
              await service.createTestInvoice({
                amountUnits:
                  b.amountUnits === undefined
                    ? undefined
                    : BigInt(b.amountUnits),
                memo: b.memo === undefined ? undefined : field(b.memo, "memo"),
                ip,
              }),
            );
          }
          case "/api/fiber/pay-test":
            return json(
              await service.payTestInvoice({
                invoice: field(b.invoice, "invoice"),
                ip,
              }),
            );
        }
        const hash =
          /^\/api\/fiber\/test-invoice\/(0x[a-f0-9]{64})\/simulate-pay$/.exec(
            path,
          )?.[1];
        if (hash) return json(await service.simulatePayTestInvoice(hash));
      }
      if (path.startsWith("/api/") || path.startsWith("/config/"))
        throw new HttpError(404, "Unknown endpoint");
      if (path === "/challenge.html") {
        if (!service.settings.turnstileSiteKey)
          throw new HttpError(404, "Verification is disabled");
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; frame-ancestors 'self'; base-uri 'none'; object-src 'none'",
        );
      }
      await serveWeb(req, res, path, o.webDir ?? resolve("www/dist"));
    } catch (err) {
      const e = publicError(err);
      if (e.details) res.setHeader("Retry-After", e.details.retryAfterSec);
      json({ error: e.message, ...e.details }, e.status);
    }
  });
}
