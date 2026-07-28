import { forward, readJson, randomHex, assertAllowedHost } from "../lib/sign.js";

export default async function handler(req, res) {
  try {
    const p = await readJson(req);
    const token = (p.token && String(p.token)) || "token";
    const base = String(p.baseUrl || "").replace(/\/+$/, "");
    const url = base + p.prefix + "/webhooks/v1/deposits";
    assertAllowedHost(url);
    const bodyObj = {
      externalTxnId: "0x" + randomHex(8), // fresh per deposit for idempotency
      walletAddress: p.wallet,
      chain: p.chain,
      asset: p.asset,
      amount: String(p.amount),
    };
    const out = await forward(url, { "Content-Type": "application/json", "X-Webhook-Token": token }, JSON.stringify(bodyObj));
    res.status(200).json({ ...out, sent: bodyObj });
  } catch (e) {
    res.status(400).json({ error: String((e && e.message) || e) });
  }
}
