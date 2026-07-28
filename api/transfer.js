import { parsePrivateKey, signCanonical, forward, readJson, randomHex, assertAllowedHost } from "../lib/sign.js";

export default async function handler(req, res) {
  try {
    const p = await readJson(req);
    let key, pubHex;
    try { ({ key, pubHex } = parsePrivateKey(p.privateKey)); }
    catch (e) { return res.status(400).json({ error: e.message }); }

    const base = String(p.baseUrl || "").replace(/\/+$/, "");
    const reqPath = p.prefix + "/v1/transfers/internal";
    const url = base + reqPath;
    assertAllowedHost(url);

    const bodyObj = {
      fromAccountType: "master",
      fromAccountId: Number(p.masterAccountId),
      toAccountType: "sub_account",
      toAccountId: Number(p.toAccountId),
      asset: p.asset,
      amount: String(p.amount),
    };
    const bodyStr = JSON.stringify(bodyObj);
    const ts = Math.floor(Date.now() / 1000).toString();
    const sig = signCanonical(`${ts}\nPOST\n${reqPath}\n${bodyStr}`, key);
    const reqId = "transfer-" + ts + "-" + randomHex(3);
    const out = await forward(url, {
      "Content-Type": "application/json",
      "X-Public-Key": pubHex,
      "X-Signature": sig,
      "X-Timestamp": ts,
      "X-Request-Id": reqId,
    }, bodyStr);
    res.status(200).json({ ...out, sent: bodyObj, requestId: reqId, publicKeyHex: pubHex });
  } catch (e) {
    res.status(400).json({ error: String((e && e.message) || e) });
  }
}
