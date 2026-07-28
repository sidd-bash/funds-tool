import { parsePrivateKey, readJson } from "../lib/sign.js";

export default async function handler(req, res) {
  const p = await readJson(req);
  try {
    const { pubHex } = parsePrivateKey(p.privateKey);
    res.status(200).json({ ok: true, publicKeyHex: pubHex });
  } catch (e) {
    res.status(200).json({ ok: false, error: e.message });
  }
}
