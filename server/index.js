import { createReadStream } from "node:fs";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, extname, join, resolve, sep } from "node:path";
import { CrawlDataStore } from "./data-store.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const PROJECT_ROOT = resolve(__dirname, "..");
const WEB_ROOT = join(PROJECT_ROOT, "web");

const PORT = Number(process.env.PORT || 8080);
const DATA_FILE = process.env.CRAWL_DATA_FILE || "./data/pages.ndjson";
const POLL_INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 1500);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8"
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(body);
}

function sendSseEvent(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function notFound(res) {
  sendJson(res, 404, { message: "Not found" });
}

function resolvePublicPath(urlPathname) {
  let decodedPathname;
  try {
    decodedPathname = decodeURIComponent(urlPathname);
  } catch {
    return null;
  }

  const clean = decodedPathname === "/" ? "/index.html" : decodedPathname;
  const fullPath = resolve(WEB_ROOT, `.${clean}`);
  const protectedRoot = WEB_ROOT.endsWith(sep) ? WEB_ROOT : `${WEB_ROOT}${sep}`;
  if (fullPath !== WEB_ROOT && !fullPath.startsWith(protectedRoot)) {
    return null;
  }
  return fullPath;
}

async function serveStaticFile(res, urlPathname) {
  const fullPath = resolvePublicPath(urlPathname);
  if (!fullPath) {
    notFound(res);
    return;
  }

  try {
    await access(fullPath, constants.R_OK);
  } catch {
    notFound(res);
    return;
  }

  const ext = extname(fullPath).toLowerCase();
  res.writeHead(200, {
    "content-type": MIME_TYPES[ext] || "application/octet-stream",
    "cache-control": "no-store"
  });
  createReadStream(fullPath).pipe(res);
}

async function main() {
  const store = new CrawlDataStore({
    dataFile: DATA_FILE,
    pollIntervalMs: POLL_INTERVAL_MS
  });
  await store.init();

  const sseClients = new Set();
  const unsubscribe = store.subscribe((update) => {
    for (const client of sseClients) {
      sendSseEvent(client, "pages_updated", update);
    }
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;

    if (req.method === "GET" && pathname === "/api/health") {
      sendJson(res, 200, {
        ok: true,
        now: new Date().toISOString()
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/pages") {
      sendJson(res, 200, store.getSnapshot());
      return;
    }

    if (req.method === "GET" && pathname === "/api/stream") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive"
      });

      sseClients.add(res);
      sendSseEvent(res, "connected", {
        revision: store.getSnapshot().revision,
        now: new Date().toISOString()
      });

      const heartbeat = setInterval(() => {
        res.write(": heartbeat\n\n");
      }, 20_000);

      req.on("close", () => {
        clearInterval(heartbeat);
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === "GET") {
      await serveStaticFile(res, pathname);
      return;
    }

    sendJson(res, 405, { message: "Method not allowed" });
  });

  server.listen(PORT, () => {
    console.log(`[INFO] Web server listening on http://localhost:${PORT}`);
    console.log(`[INFO] Reading crawl data from ${store.dataFile}`);
    console.log(`[INFO] SSE endpoint: /api/stream`);
  });

  const shutdown = () => {
    unsubscribe();
    store.stop();
    for (const client of sseClients) {
      client.end();
    }
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("[ERROR] failed to start web server", error);
  process.exit(1);
});
