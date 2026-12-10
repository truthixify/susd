import { gzipSync } from "node:zlib";
import { realpath, readFile } from "node:fs/promises";
import { join, extname, sep } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { HttpError } from "../service.js";
export function security(res: ServerResponse) {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(), microphone=(), camera=()",
  );
}
export function send(
  req: IncomingMessage,
  res: ServerResponse,
  data: string | Buffer,
  type: string,
  code = 200,
  cache = "no-store",
) {
  let bytes = Buffer.isBuffer(data) ? data : Buffer.from(data);
  res.statusCode = code;
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", cache);
  res.setHeader("Vary", "Accept-Encoding");
  if (
    /^(?:text\/|application\/(?:javascript|json)|image\/svg)/.test(type) &&
    req.headers["accept-encoding"]
      ?.split(",")
      .some((v) =>
        /^\s*gzip(?:\s*;\s*q=(?!0(?:\.0*)?\s*$)[\d.]+)?\s*$/i.test(v),
      )
  ) {
    bytes = gzipSync(bytes);
    res.setHeader("Content-Encoding", "gzip");
  }
  res.setHeader("Content-Length", bytes.length);
  res.end(req.method === "HEAD" ? undefined : bytes);
}
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};
export async function serveWeb(
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  root: string,
) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    throw new HttpError(405, "Method not allowed");
  }
  const file = ["/", "/hub", "/docs"].includes(path) ? "/index.html" : path;
  const type = mime[extname(file)];
  if (!type) throw new HttpError(404, "Page not found");
  let bytes: Buffer;
  try {
    const base = await realpath(root),
      target = await realpath(join(base, file));
    if (!target.startsWith(base + sep)) throw Error();
    bytes = await readFile(target);
  } catch {
    throw new HttpError(404, "File not found");
  }
  send(
    req,
    res,
    bytes,
    type,
    200,
    /^\/assets\/[^/]+-[\w-]{8,}\./.test(path)
      ? "public, max-age=31536000, immutable"
      : "no-cache",
  );
}
