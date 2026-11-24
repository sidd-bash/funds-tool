#!/usr/bin/env node
// Local helper for master-account funding & transfers.
// Serves the UI on localhost and does ed25519 signing + request forwarding
// SERVER-SIDE, so there is no browser CORS / sandbox problem — click Send and
// the request actually goes out (Postman-style), and you see the response inline.
//
// The master keys and webhook token are entered in the tool itself (and remembered
// in the browser) — no key file, no flags needed. Just start it and open the page.
//
// Usage:
//   node funds-server.mjs            # then it opens http://localhost:8787 for you
//   node funds-server.mjs --port 8787
//
// Only listens on 127.0.0.1. Nothing here is exposed to the network.
// (The same logic is deployed to Vercel via the /api functions — see README.md.)

import { createServer } from "node:http";
import { readFileSync, watch } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { parsePrivateKey, signCanonical, forward, readJson, randomHex } from "./lib/sign.js";

const __dir = dirname(fileURLToPath(import.meta.url));

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}
const PORT = parseInt(arg("port", "8787"), 10);

// --- live reload (local helper only; the Vercel build serves index.html as-is) ---
// The page holds an SSE connection to /__reload. Editing index.html pushes a
// "reload" event; editing the server under `node --watch` kills the process, the
// connection drops, and the client reloads as soon as the port answers again.
const reloadClients = new Set();
const RELOAD_SNIPPET = `<script>
(function () {
  var es;
  function connect() {
    es = new EventSource("/__reload");
    es.onmessage = function () { location.reload(); };
    es.onerror = function () { es.close(); setTimeout(retry, 300); };
  }
  function retry() {
    fetch("/api/info", { cache: "no-store" })
      .then(function () { location.reload(); })
      .catch(function () { setTimeout(retry, 300); });
  }
  connect();
})();
</script>
</body>`;

function sendJson(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(s) });
  res.end(s);
}

const server = createServer(async (req, res) => {
  try {
    if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
      const html = readFileSync(join(__dir, "index.html"), "utf8").replace("</body>", RELOAD_SNIPPET);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(html);
    }

    if (req.method === "GET" && req.url === "/__reload") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      });
      res.write("retry: 300\n\n");
      reloadClients.add(res);
      req.on("close", () => reloadClients.delete(res));
      return;
    }

    // Static sound files. basename() strips any path, so "../" can't escape assets/.
    if (req.method === "GET" && req.url.startsWith("/assets/")) {
      const name = basename(req.url.split("?")[0]);
      if (!/^[A-Za-z0-9._-]+\.mp3$/.test(name)) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("not found");
      }
      try {
        const buf = readFileSync(join(__dir, "assets", name));
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": buf.length });
        return res.end(buf);
      } catch {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("not found");
      }
    }

    if (req.method === "GET" && req.url === "/api/info") {
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === "POST" && req.url === "/api/derive") {
      const p = await readJson(req);
      try {
        const { pubHex } = parsePrivateKey(p.privateKey);
        return sendJson(res, 200, { ok: true, publicKeyHex: pubHex });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e.message });
      }
    }

    if (req.method === "POST" && req.url === "/api/deposit") {
      const p = await readJson(req);
      const token = (p.token && String(p.token)) || "token";
      const base = String(p.baseUrl || "").replace(/\/+$/, "");
      const url = base + p.prefix + "/webhooks/v1/deposits";
      const bodyObj = {
        externalTxnId: "0x" + randomHex(8), // fresh per deposit for idempotency
        walletAddress: p.wallet,
        chain: p.chain,
        asset: p.asset,
        amount: String(p.amount),
      };
      const out = await forward(url, { "Content-Type": "application/json", "X-Webhook-Token": token }, JSON.stringify(bodyObj));
      return sendJson(res, 200, { ...out, sent: bodyObj });
    }

    if (req.method === "POST" && req.url === "/api/transfer") {
      const p = await readJson(req);
      let key, pubHex;
      try { ({ key, pubHex } = parsePrivateKey(p.privateKey)); }
      catch (e) { return sendJson(res, 400, { error: e.message }); }

      const base = String(p.baseUrl || "").replace(/\/+$/, "");
      const reqPath = p.prefix + "/v1/transfers/internal";
      const url = base + reqPath;
      const ts = Math.floor(Date.now() / 1000).toString();
      const reqId = "transfer-" + ts + "-" + randomHex(3);
      const bodyObj = {
        fromAccountType: "master",
        fromAccountId: Number(p.masterAccountId),
        toAccountType: "sub_account",
        toAccountId: Number(p.toAccountId),
        asset: p.asset,
        amount: String(p.amount),
        // UMS rejects internal transfers without one; reuse a caller key so a retry dedups.
        idempotencyKey: String(p.idempotencyKey || reqId),
      };
      const bodyStr = JSON.stringify(bodyObj);
      const sig = signCanonical(`${ts}\nPOST\n${reqPath}\n${bodyStr}`, key);
      const out = await forward(url, {
        "Content-Type": "application/json",
        "X-Public-Key": pubHex,
        "X-Signature": sig,
        "X-Timestamp": ts,
        "X-Request-Id": reqId,
      }, bodyStr);
      return sendJson(res, 200, { ...out, sent: bodyObj, requestId: reqId, publicKeyHex: pubHex });
    }

    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  } catch (e) {
    sendJson(res, 500, { error: String((e && e.message) || e) });
  }
});

let reloadTimer = null;
watch(join(__dir, "index.html"), () => {
  clearTimeout(reloadTimer); // editors write in bursts — collapse them
  reloadTimer = setTimeout(() => {
    for (const c of reloadClients) c.write("data: reload\n\n");
  }, 60);
});

server.listen(PORT, "127.0.0.1", () => {
  const url = "http://localhost:" + PORT;
  const line = "=".repeat(58);
  console.log("\n" + line);
  console.log("  Master funding & transfers  →  " + url);
  console.log(line);
  console.log("  Opening your browser… (if it doesn't, open the URL above)");
  console.log("  Keep this window open while you use the tool.\n");
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try { spawn(opener, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).unref(); } catch {}
});
