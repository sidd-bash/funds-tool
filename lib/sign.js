// Shared signing + forwarding logic, used by BOTH the local helper (funds-server.mjs)
// and the Vercel serverless functions in /api. Single source of truth.

import { createPrivateKey, createPublicKey, sign as edSign, randomBytes } from "node:crypto";

const PKCS8_ED25519_PREFIX = "302e020100300506032b657004220420";

// wrap a raw 32-byte ed25519 seed into a usable private key (PKCS8 DER)
function seedToKey(seed32) {
  const der = Buffer.concat([Buffer.from(PKCS8_ED25519_PREFIX, "hex"), seed32]);
  return createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

// Accept a private key as PEM text, hex (64 or 128 chars, optional 0x), or base64
// of a 32-/64-byte key. Returns { key, pubHex }. Throws with a clear message.
export function parsePrivateKey(input) {
  const raw = String(input || "").trim();
  if (!raw) throw new Error("No master private key entered.");
  let key;
  const hex = raw.replace(/^0x/i, "").replace(/\s+/g, "");
  if (raw.includes("BEGIN")) {
    key = createPrivateKey(raw);
  } else if (/^[0-9a-fA-F]+$/.test(hex) && (hex.length === 64 || hex.length === 128)) {
    key = seedToKey(Buffer.from(hex.slice(0, 64), "hex"));
  } else {
    const buf = Buffer.from(raw, "base64");
    if (buf.length === 32 || buf.length === 64) key = seedToKey(buf.subarray(0, 32));
    else throw new Error("Key must be a PEM block, a 64/128-char hex value, or base64 of a 32/64-byte key.");
  }
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  return { key, pubHex: spki.subarray(spki.length - 32).toString("hex") };
}

export function signCanonical(canonical, key) {
  return edSign(null, Buffer.from(canonical), key).toString("base64");
}

export function randomHex(n) {
  return randomBytes(n).toString("hex");
}

// Restrict forwarding to trusted hosts so a public deployment can't be abused as
// an open proxy. Override with the ALLOWED_HOSTS env var (comma-separated).
export function allowedHosts() {
  return (process.env.ALLOWED_HOSTS || "proxy-uat.peepal.co")
    .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function assertAllowedHost(urlStr) {
  let u;
  try { u = new URL(urlStr); } catch { throw new Error("Invalid target URL."); }
  if (u.protocol !== "https:") throw new Error("Only https targets are allowed.");
  if (!allowedHosts().includes(u.hostname.toLowerCase())) {
    throw new Error("Target host not allowed: " + u.hostname);
  }
  return u;
}

// Detect a Cloudflare "you have been blocked" / challenge page. Happens when the
// request comes from a datacenter IP (e.g. a hosted Vercel function) that the
// API's firewall rejects — the response is an HTML block page, not JSON.
export function isCloudflareBlock(text, contentType) {
  const t = (text || "").toLowerCase();
  const htmlish = (contentType || "").toLowerCase().indexOf("text/html") !== -1
    || t.indexOf("<!doctype html") !== -1 || t.indexOf("<html") !== -1;
  if (!htmlish) return false;
  return t.indexOf("cloudflare") !== -1 || t.indexOf("cf-error") !== -1
    || t.indexOf("attention required") !== -1 || t.indexOf("you have been blocked") !== -1
    || t.indexOf("ray id") !== -1;
}
function extractRayId(text) {
  const m = /Ray ID:\s*<strong[^>]*>([a-z0-9]+)<\/strong>/i.exec(text || "")
    || /Ray ID:\s*([a-z0-9]{12,})/i.exec(text || "");
  return m ? m[1] : "";
}

export async function forward(url, headers, body) {
  const started = Date.now();
  const r = await fetch(url, { method: "POST", headers, body });
  const text = await r.text();
  const ct = r.headers.get("content-type") || "";
  if (isCloudflareBlock(text, ct)) {
    const ray = extractRayId(text);
    return {
      status: r.status, ok: false, blocked: true,
      body: "Blocked by Cloudflare — this request came from a datacenter IP (a hosted/cloud server) that the API firewall rejects. Run the tool locally instead: `node funds-server.mjs`, which sends from your own machine (like Postman)."
        + (ray ? "  [Cloudflare Ray ID: " + ray + "]" : ""),
      url, ms: Date.now() - started,
    };
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, ok: r.ok, body: parsed, url, ms: Date.now() - started };
}

// Read a JSON body from either a Vercel request (req.body pre-parsed) or a raw
// Node http stream (local helper).
export async function readJson(req) {
  if (req.body && typeof req.body === "object") return req.body;
  if (typeof req.body === "string" && req.body) { try { return JSON.parse(req.body); } catch {} }
  let b = "";
  for await (const c of req) b += c;
  return b ? JSON.parse(b) : {};
}
