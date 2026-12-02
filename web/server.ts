/**
 * Web container: serves the bundled React app and forwards /api/* to the api container,
 * so the browser only ever talks to one origin.
 */
import type { Server } from "bun";
import index from "./src/index.html";

const port = Number(process.env.PORT ?? 3000);
const apiUrl = (process.env.API_URL ?? "http://localhost:3001").replace(/\/$/, "");
const dev = process.env.NODE_ENV !== "production";

async function proxy(req: Request, srv: Server<undefined>) {
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  headers.delete("host");
  // The api uses these for its cross-site check, Secure cookies and sign-in rate limiting.
  // Values set by a reverse proxy in front of us (Caddy, Traefik...) are kept.
  if (!headers.has("x-forwarded-host")) headers.set("x-forwarded-host", url.host);
  if (!headers.has("x-forwarded-proto")) headers.set("x-forwarded-proto", url.protocol.replace(":", ""));
  const ip = srv.requestIP(req)?.address;
  if (ip) headers.set("x-forwarded-for", [headers.get("x-forwarded-for"), ip].filter(Boolean).join(", "));
  try {
    const res = await fetch(apiUrl + url.pathname + url.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
      // @ts-expect-error Bun streams request bodies with duplex "half"
      duplex: "half",
      redirect: "manual",
      decompress: false,
    });
    return new Response(res.body, { status: res.status, headers: res.headers });
  } catch {
    return Response.json({ error: "The api container isn't reachable. Check that it's running." }, { status: 502 });
  }
}

const server = Bun.serve({
  port,
  maxRequestBodySize: 8 * 1024 ** 3,
  idleTimeout: 255,
  development: dev ? { hmr: true, console: true } : false,
  routes: {
    "/api/*": proxy,
    "/*": index,
  },
});

console.log(`shoebox web on :${server.port} -> api ${apiUrl}${dev ? " (dev, hot reload)" : ""}`);
