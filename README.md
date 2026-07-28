# Master Account Funding & Transfers

A small tool for depositing into a master account and transferring to sub-accounts
on UAT. Enter account IDs and amounts, click Send — the request is signed
(ed25519) and forwarded for you, and you see the live response inline.

Because a browser can't call the UMS API directly (CORS + no preflight), a tiny
server component does the signing and forwarding. You can run that component two
ways: **locally** (for yourself) or **hosted on Vercel** (to share with the team).

## Run it locally

Requires Node 18+.

```bash
# from this directory
node funds-server.mjs
# double-click start.command on macOS does the same and opens the browser
```

It listens on `http://localhost:8787` and opens your browser. Nothing is exposed
to the network.

## Deploy to Vercel (share with colleagues)

The `/api/*` functions are the same logic as the local helper, packaged as Vercel
serverless functions; `index.html` is served as a static page.

```bash
npm i -g vercel      # once
cd local-setup/funds-tool
vercel               # first run: links/creates the project, deploys a preview
vercel --prod        # promote to the production URL
```

Since this lives in a monorepo subdirectory, run `vercel` **from this directory**
(or set the project's *Root Directory* to `local-setup/funds-tool` if you connect
it to Git instead).

Share the resulting URL. Each colleague pastes their own master key into the tool
(Settings) — it's kept in their browser and sent only to sign requests. No key is
stored on the server.

### Environments

Pick the target from the **Environment** dropdown in the tool:

| Env | Base URL |
|-----|----------|
| UAT | `https://proxy-uat.peepal.co` |
| Production | `https://proxy-prod.options-ex.peepal.co` |

Selecting **Production** turns the header badge red, shows a warning bar, and asks
for a confirmation before every action — it moves **real funds**.

### Security notes (read before deploying)

- **The deployment is publicly reachable.** Transfers require the master private
  key, so no one can move funds without it. But anyone with the URL can trigger a
  **deposit** (the webhook token defaults to `token`) against the selected
  environment. Consider gating the deployment (see below) before sharing widely.
- Forwarding is **locked to an allowlist of hosts** (`proxy-uat.peepal.co` and
  `proxy-prod.options-ex.peepal.co` by default) so the deployment can't be abused
  as an open proxy. Override with the `ALLOWED_HOSTS` env var (comma-separated) in
  Vercel project settings.
- Everything is server-to-server over HTTPS on Vercel, so keys never cross the
  network in the clear.

## Files

| File | Purpose |
|------|---------|
| `index.html` | The UI (static; talks to `/api/*`) |
| `lib/sign.js` | Shared key parsing, ed25519 signing, forwarding, host allowlist |
| `funds-server.mjs` | Local helper (long-running Node server) |
| `start.command` | macOS double-click launcher for the local helper |
| `api/info.js` `api/derive.js` `api/deposit.js` `api/transfer.js` | Vercel serverless functions |
| `vercel.json` / `package.json` | Vercel + Node config |
