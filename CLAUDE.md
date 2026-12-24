# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

RevsGaming is a **static marketing + account-management website** for a Windows retro game launcher. No build step — it's pure HTML/CSS/JS deployed to Vercel with serverless Node.js functions in `/api/`.

## Development

**Run locally:** Use any static server. VS Code Live Server on port 5500 is preferred — `localhost:5500` and `127.0.0.1:5500` are CORS-whitelisted in Vercel config.

```bash
# npm-only task (no build/test/lint scripts exist)
npm install   # installs node-fetch and @supabase/supabase-js for the api/ functions
```

**Deploy:** Push to `origin/master` → Vercel auto-deploys. No build command needed.

There are no tests, no linter, and no build pipeline.

## Architecture

**Three tiers:**
1. **Static frontend** (`*.html`, `js/`, `css/`) — served from Vercel CDN
2. **Serverless functions** (`api/*.js`) — Node.js ES modules, each file = one endpoint
3. **Supabase** — PostgreSQL database + auth (hosted, not local)

**Page routing:** Vercel rewrites `/register` → `/register.html`, etc. (see `vercel.json`).

**Auth flow:** Supabase JS SDK on the client manages JWTs. `js/auth-nav.js` runs on every page to update the navbar login state. Protected pages call `supabase.auth.getSession()` and redirect to `/register` if unauthenticated.

**Key user data tables:**
- `profiles` — `full_name`, `username` (populated on registration via trigger)
- `subscriptions` — user subscription status/expiry (currently all users are free)
- `pending_payments` — holds PayPal payments made before account creation; a DB trigger auto-activates the subscription when the matching user registers

**Payment is currently disabled** (free app as of the most recent commit). The PayPal integration code exists in `api/payment.js` and `register.html`/`success.html` but subscription checks are bypassed.

## Environment Variables

Required in Vercel project settings (never in repo):

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_KEY` | Service role key (bypasses RLS — server-side only) |
| `PAYPAL_CLIENT_ID` | PayPal app client ID |
| `PAYPAL_SECRET` | PayPal app secret |
| `PAYPAL_MODE` | `"sandbox"` or `"live"` |

The Supabase **anon** key is hardcoded in `js/auth-nav.js` — this is intentional (public, read-only).

## Serverless Functions (`api/`)

Each file is a standalone Vercel function. All use ES module syntax (`import`/`export default`). In-memory rate limiting resets on each cold start (5 req/min per IP).

| File | Endpoint | Purpose |
|---|---|---|
| `payment.js` | `POST /api/payment` | PayPal create-order / capture-order |
| `activate-trial.js` | `POST /api/activate-trial` | Free 2-month trial activation |
| `config.js` | `GET /api/config` | Exposes safe config to frontend |
| `releases.js` | `GET /api/releases` | Proxies GitHub releases for changelog |
| `archive-games.js` | `GET /api/archive-games` | Proxies Archive.org game ROM collections |
| `reclamacion.js` | `POST /api/reclamacion` | Peru legal complaint submission |

## Database

SQL setup files in repo root: `supabase_culqi_setup.sql` and `reclamaciones_setup.sql`. Run these in the Supabase SQL editor when setting up a new project. The trigger `on_auth_user_created_activate_payment` auto-activates pending subscriptions on user sign-up.
