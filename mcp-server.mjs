#!/usr/bin/env node
// MCP server for master-account funding & transfers — UAT ONLY.
//
// Exposes the funding/transfer tools over the Model Context Protocol (stdio,
// JSON-RPC 2.0) so an MCP client (Claude Code / Claude Desktop) can call them.
// Hand-rolled with zero dependencies (reuses ./lib/sign.js).
//
// PRODUCTION IS DELIBERATELY UNREACHABLE HERE. This server only ever talks to
// the UAT proxy — there is no prod base URL anywhere in this file — so no model
// mistake or prompt injection can move real funds through it. Prod stays
// human-only in the web tool (with its confirmation step).
//
// Config via env (never through the model's context):
//   FUNDS_MASTER_KEY      required for transfers — ed25519 private key
//                         (hex / base64 / PEM). Deposits don't need it.
//   FUNDS_MASTER_ACCOUNT  default master account id (transfers)      [optional]
//   FUNDS_MASTER_WALLET   default master deposit wallet (deposits)   [optional]
//   FUNDS_WEBHOOK_TOKEN   deposit webhook token (default "token")    [optional]
//
// Register (Claude Code):
//   claude mcp add funds-uat -e FUNDS_MASTER_KEY=<key> -e FUNDS_MASTER_ACCOUNT=100111 \
//     -e FUNDS_MASTER_WALLET=<wallet> -- node ~/Documents/funds-tool/mcp-server.mjs

import { createInterface } from "node:readline";
import { parsePrivateKey, signCanonical, forward, randomHex } from "./lib/sign.js";

// ---- fixed config (UAT only) ----
const UAT_BASE = "https://proxy-uat.peepal.co"; // the ONLY base URL in this file
const PREFIX = "/options-exchange-ums";
const CHAIN = "bsc", ASSET = "usdt";
const TOKEN = process.env.FUNDS_WEBHOOK_TOKEN || "token";
const DEF_ACCOUNT = (process.env.FUNDS_MASTER_ACCOUNT || "").trim();
const DEF_WALLET = (process.env.FUNDS_MASTER_WALLET || "").trim();

let KEY = null, PUBHEX = "", keyErr = "";
if (process.env.FUNDS_MASTER_KEY) {
  try { const p = parsePrivateKey(process.env.FUNDS_MASTER_KEY); KEY = p.key; PUBHEX = p.pubHex; }
  catch (e) { keyErr = "FUNDS_MASTER_KEY invalid: " + e.message; }
} else {
  keyErr = "FUNDS_MASTER_KEY not set (deposits work; transfers need it)";
}

// stderr only — stdout is the JSON-RPC channel and must not be polluted
function log() { console.error.apply(console, ["[funds-mcp]"].concat([].slice.call(arguments))); }

// ---- JSON-RPC plumbing ----
function send(msg) { process.stdout.write(JSON.stringify(msg) + "\n"); }
function reply(id, result) { send({ jsonrpc: "2.0", id: id, result: result }); }
function replyErr(id, code, message) { send({ jsonrpc: "2.0", id: id, error: { code: code, message: message } }); }
function ok(text) { return { content: [{ type: "text", text: text }] }; }
function fail(text) { return { content: [{ type: "text", text: text }], isError: true }; }

// ---- helpers ----
function digitsOnly(s) { return /^[0-9]+$/.test(String(s == null ? "" : s)); }
function amtStr(x) { return String(x == null ? "" : x).trim(); }
function splitEven(totalStr, n) {
  var t = BigInt(totalStr), N = BigInt(n), base = t / N, rem = t % N, out = [];
  for (var i = 0; i < n; i++) out.push((base + (BigInt(i) < rem ? 1n : 0n)).toString());
  return out;
}
// belt-and-suspenders: refuse if a caller tries to name any non-uat environment
function prodBlock(args) {
  var env = args && (args.env || args.environment);
  if (env && String(env).toLowerCase() !== "uat") {
    return "This MCP server is UAT-only by design — production is disabled. For a PROD transfer, use the web tool, which requires a human confirmation.";
  }
  return null;
}
function summarize(step, out) {
  var line = step + ": HTTP " + (out && out.status != null ? out.status : "ERR") + (out && out.ok ? " ✓" : " ✗");
  var body = out && out.body;
  var bodyStr = typeof body === "string" ? body : JSON.stringify(body);
  return line + (bodyStr ? "  " + bodyStr : "");
}

// ---- UAT calls ----
async function doDeposit(wallet, amount) {
  var url = UAT_BASE + PREFIX + "/webhooks/v1/deposits";
  var body = JSON.stringify({ externalTxnId: "0x" + randomHex(8), walletAddress: wallet, chain: CHAIN, asset: ASSET, amount: String(amount) });
  return forward(url, { "Content-Type": "application/json", "X-Webhook-Token": TOKEN }, body);
}
async function doTransfer(fromAccountId, toAccountId, amount) {
  var reqPath = PREFIX + "/v1/transfers/internal", url = UAT_BASE + reqPath;
  var body = JSON.stringify({
    fromAccountType: "master", fromAccountId: Number(fromAccountId),
    toAccountType: "sub_account", toAccountId: Number(toAccountId),
    asset: ASSET, amount: String(amount),
  });
  var ts = Math.floor(Date.now() / 1000).toString();
  var sig = signCanonical(ts + "\nPOST\n" + reqPath + "\n" + body, KEY);
  return forward(url, {
    "Content-Type": "application/json",
    "X-Public-Key": PUBHEX, "X-Signature": sig, "X-Timestamp": ts,
    "X-Request-Id": "mcp-" + ts + "-" + randomHex(3),
  }, body);
}

// ---- tool definitions ----
var TOOLS = [
  {
    name: "get_status",
    description: "Report readiness of the UAT funding tool: whether a signing key is loaded, the derived master public key, and which defaults (account id, wallet) are configured. Read-only; moves no funds.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "deposit_to_master",
    description: "Deposit funds into the master account on UAT (test funds). Calls the deposit webhook. Amount is in smallest units as a digit string.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "string", description: "Amount in smallest units, digits only (e.g. \"1000000000\")." },
        walletAddress: { type: "string", description: "Master deposit wallet address. Defaults to FUNDS_MASTER_WALLET if omitted." },
      },
      required: ["amount"], additionalProperties: false,
    },
  },
  {
    name: "transfer_to_subaccount",
    description: "Sign (ed25519) and send a single master → sub-account transfer on UAT (test funds). Amount is in smallest units as a digit string.",
    inputSchema: {
      type: "object",
      properties: {
        toAccountId: { type: "string", description: "Destination sub-account id (numeric)." },
        amount: { type: "string", description: "Amount in smallest units, digits only." },
        masterAccountId: { type: "string", description: "Source master account id. Defaults to FUNDS_MASTER_ACCOUNT if omitted." },
      },
      required: ["toAccountId", "amount"], additionalProperties: false,
    },
  },
  {
    name: "fund_and_split",
    description: "Deposit an amount into the master on UAT, then split it evenly across the given sub-accounts (one signed transfer each). Test funds only.",
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "string", description: "Total amount to deposit, smallest units, digits only." },
        subAccountIds: { type: "array", items: { type: "string" }, description: "Sub-account ids to split evenly across." },
        walletAddress: { type: "string", description: "Master deposit wallet. Defaults to FUNDS_MASTER_WALLET." },
        masterAccountId: { type: "string", description: "Master account id. Defaults to FUNDS_MASTER_ACCOUNT." },
        settleWaitSeconds: { type: "number", description: "Seconds to wait after the deposit before transferring (default 1)." },
      },
      required: ["amount", "subAccountIds"], additionalProperties: false,
    },
  },
];

// ---- tool dispatch ----
async function callTool(name, args) {
  args = args || {};
  var blocked = prodBlock(args);
  if (blocked) return fail(blocked);

  if (name === "get_status") {
    return ok(JSON.stringify({
      environment: "UAT only (production disabled)",
      baseUrl: UAT_BASE,
      signingKeyLoaded: !!KEY,
      keyError: KEY ? null : keyErr,
      masterPublicKey: PUBHEX || null,
      defaultMasterAccount: DEF_ACCOUNT || null,
      defaultMasterWallet: DEF_WALLET || null,
      webhookTokenConfigured: !!TOKEN,
    }, null, 2));
  }

  if (name === "deposit_to_master") {
    var wallet = amtStr(args.walletAddress) || DEF_WALLET;
    var amount = amtStr(args.amount);
    if (!wallet) return fail("No wallet address — pass walletAddress or set FUNDS_MASTER_WALLET.");
    if (!digitsOnly(amount)) return fail("amount must be a digit string in smallest units.");
    var out = await doDeposit(wallet, amount);
    return out.ok ? ok(summarize("deposit", out)) : fail(summarize("deposit", out));
  }

  if (name === "transfer_to_subaccount") {
    if (!KEY) return fail(keyErr);
    var from = amtStr(args.masterAccountId) || DEF_ACCOUNT;
    var to = amtStr(args.toAccountId);
    var amt = amtStr(args.amount);
    if (!digitsOnly(from)) return fail("No/invalid master account id — pass masterAccountId or set FUNDS_MASTER_ACCOUNT.");
    if (!digitsOnly(to)) return fail("toAccountId must be numeric.");
    if (!digitsOnly(amt)) return fail("amount must be a digit string in smallest units.");
    var tout = await doTransfer(from, to, amt);
    return tout.ok ? ok(summarize("transfer→" + to, tout)) : fail(summarize("transfer→" + to, tout));
  }

  if (name === "fund_and_split") {
    if (!KEY) return fail(keyErr);
    var w = amtStr(args.walletAddress) || DEF_WALLET;
    var acct = amtStr(args.masterAccountId) || DEF_ACCOUNT;
    var total = amtStr(args.amount);
    var subs = (Array.isArray(args.subAccountIds) ? args.subAccountIds : []).map(amtStr).filter(Boolean);
    var wait = Number.isFinite(args.settleWaitSeconds) ? Math.max(0, args.settleWaitSeconds) : 1;
    if (!w) return fail("No wallet address — pass walletAddress or set FUNDS_MASTER_WALLET.");
    if (!digitsOnly(acct)) return fail("No/invalid master account id — pass masterAccountId or set FUNDS_MASTER_ACCOUNT.");
    if (!digitsOnly(total)) return fail("amount must be a digit string in smallest units.");
    if (!subs.length || !subs.every(digitsOnly)) return fail("subAccountIds must be a non-empty array of numeric ids.");

    var parts = splitEven(total, subs.length);
    var lines = [];
    var dep = await doDeposit(w, total);
    lines.push(summarize("deposit", dep));
    if (!dep.ok) return fail(lines.join("\n") + "\n(aborted — deposit failed, no transfers sent)");
    if (wait > 0) await new Promise(function (r) { setTimeout(r, wait * 1000); });
    var anyFail = false;
    for (var i = 0; i < subs.length; i++) {
      var t = await doTransfer(acct, subs[i], parts[i]);
      lines.push(summarize("transfer→" + subs[i] + " (" + parts[i] + ")", t));
      if (!t.ok) anyFail = true;
    }
    var text = lines.join("\n");
    return anyFail ? fail(text) : ok(text);
  }

  return fail("Unknown tool: " + name);
}

// ---- stdio JSON-RPC loop (newline-delimited messages) ----
var rl = createInterface({ input: process.stdin });
rl.on("line", async function (line) {
  line = line.trim();
  if (!line) return;
  var msg;
  try { msg = JSON.parse(line); } catch (e) { return; }
  var id = msg.id, method = msg.method, params = msg.params;
  try {
    if (method === "initialize") {
      reply(id, {
        protocolVersion: (params && params.protocolVersion) || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "funds-tool-uat", version: "1.0.0" },
      });
      return;
    }
    if (method === "notifications/initialized" || method === "initialized") return; // notification, no reply
    if (method === "ping") { reply(id, {}); return; }
    if (method === "tools/list") { reply(id, { tools: TOOLS }); return; }
    if (method === "tools/call") { reply(id, await callTool(params && params.name, params && params.arguments)); return; }
    if (id !== undefined && id !== null) replyErr(id, -32601, "Method not found: " + method);
  } catch (e) {
    if (id !== undefined && id !== null) replyErr(id, -32603, String((e && e.message) || e));
  }
});

log("started (UAT only). signing key:", KEY ? "loaded ✓ pub " + PUBHEX.slice(0, 12) + "…" : "NOT loaded (" + keyErr + ")");
