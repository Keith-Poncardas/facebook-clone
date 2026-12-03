# Production Deployment Runbook — SocialBook

This guide documents end-to-end production provisioning, configuration, deployment, verification, and rollback for **SocialBook** across its two runtime services and managed backing services.

## 1. Production Topology

| Component | Hosting Target | Responsibility |
|---|---|---|
| `apps/web` (`@repo/web`) | **Vercel** (Next.js App Router serverless) | SSR/SEO pages, Better Auth, authoritative mutation APIs, Cloudinary uploads, Redis Pub/Sub publishing |
| `apps/realtime` (`@repo/realtime`) | **Persistent Node / Docker Host** (Railway, Fly.io, Render, Dokploy, or VPS) | Persistent Socket.IO WebSocket connections, Redis Pub/Sub fan-out, presence heartbeats, typing indicators |
| PostgreSQL (`packages/db`) | **Neon PostgreSQL** | Primary relational database (15 tables, UUIDv7 PKs, `pg_trgm` trigram indexes) |
| Redis | **Managed TLS Redis** (Upstash / Redis Cloud / Railway Redis) | Better Auth session cache, rate limiting, unread badge/profile caches, Pub/Sub bridge, presence |
| Object Storage / CDN | **Cloudinary** | Signed server-only image uploads (post photos & avatars) and CDN delivery |

---

## 2. Backing Services Provisioning

### 2.1 Neon PostgreSQL
1. Create a Neon project and production database (`socialbook_prod`).
2. Copy **two** connection strings from the Neon console:
   - **Pooled URL** (`-pooler` hostname, `?sslmode=require`) → `DATABASE_URL` (used at runtime by `apps/web` and `apps/realtime`).
   - **Direct (unpooled) URL** (`?sslmode=require`) → `DATABASE_DIRECT_URL` (used for Drizzle schema migrations).
3. Run migrations against the direct URL before deploying new code:
   ```bash
   DATABASE_DIRECT_URL="postgresql://<user>:<pass>@<direct-host>/socialbook_prod?sslmode=require" pnpm db:migrate
   ```
   *(The initial migration enables `pg_trgm` and creates all 15 tables, constraints, and indexes.)*

### 2.2 Managed TLS Redis
1. Provision a Redis instance with TLS enabled (`rediss://`) and password authentication.
2. Set eviction policy to **`noeviction`** (recommended so rate-limit windows and session keys are never evicted prematurely under memory pressure).
3. Ensure the provider supports long-lived Pub/Sub connections (`SUBSCRIBE` / `PUBLISH`) for `apps/realtime` (`rt:events:*`, `rt:control:*`).
4. Copy the TLS URL (`rediss://default:<password>@<host>:<port>`) → `REDIS_URL`.

### 2.3 Cloudinary (Server-Only)
1. Create a Cloudinary account / production environment.
2. Copy `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.
3. **Never** prefix any Cloudinary credential with `NEXT_PUBLIC_`. All uploads flow through `apps/web` `POST /api/uploads` with server-side MIME + magic-byte validation before Cloudinary is contacted.

### 2.4 Google OAuth 2.0
1. In Google Cloud Console → APIs & Services → Credentials, create a Web OAuth 2.0 Client ID.
2. Configure:
   - **Authorized JavaScript origins:** `https://app.yourdomain.com`
   - **Authorized redirect URIs:** `https://app.yourdomain.com/api/auth/callback/google`
3. Copy `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` into Vercel (`apps/web`).

---

## 3. Environment Variable Matrix

Generate cryptographically strong secrets (`openssl rand -base64 48`) for `BETTER_AUTH_SECRET` and `REALTIME_TOKEN_SECRET` (minimum 32 characters each). `REALTIME_TOKEN_SECRET` **must match identically** between `apps/web` and `apps/realtime`.

| Variable | `apps/web` (Vercel) | `apps/realtime` (Container) | Production Example / Notes |
|---|---|---|---|
| `NODE_ENV` | `production` | `production` | Enables HSTS, Secure cookies, strict CSP |
| `NEXT_PUBLIC_APP_URL` | Required | — | `https://app.yourdomain.com` (no trailing slash) |
| `NEXT_PUBLIC_REALTIME_URL` | Required | — | `https://realtime.yourdomain.com` (baked into CSP `connect-src` at build time) |
| `BETTER_AUTH_URL` | Required | — | `https://app.yourdomain.com` |
| `BETTER_AUTH_SECRET` | Required | — | `>=32`-char random secret |
| `GOOGLE_CLIENT_ID` | Optional* | — | Required to enable Google OAuth button |
| `GOOGLE_CLIENT_SECRET` | Optional* | — | Required when `GOOGLE_CLIENT_ID` is set |
| `DATABASE_URL` | Required | Required | Neon **pooled** `postgresql://...?sslmode=require` |
| `DATABASE_DIRECT_URL` | Migrations | — | Neon **direct** `postgresql://...?sslmode=require` |
| `REDIS_URL` | Required | Required | TLS `rediss://default:<pass>@<host>:<port>` |
| `CLOUDINARY_CLOUD_NAME` | Required | — | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | Required | — | Server-only API key |
| `CLOUDINARY_API_SECRET` | Required | — | Server-only API secret |
| `REALTIME_TOKEN_SECRET` | Required | Required | Shared `>=32`-char HMAC secret |
| `REALTIME_PORT` (or `PORT`) | — | Required | `4000` (or platform-injected `PORT`) |
| `REALTIME_CORS_ORIGIN` | — | Required | `https://app.yourdomain.com` (exact origin; wildcards rejected) |

---

## 4. Deploying `apps/realtime` (Persistent Node / Docker)

1. Build and deploy using `apps/realtime/Dockerfile` with **monorepo root** as the Docker build context:
   ```bash
   docker build -f apps/realtime/Dockerfile -t socialbook-realtime:latest .
   ```
2. Configure the container platform (Railway, Fly.io, Render, Dokploy, or VPS + reverse proxy):
   - **Dockerfile Path:** `apps/realtime/Dockerfile`
   - **Build Context:** `.` (repository root)
   - **Health Check Endpoint:** `GET /health` (expects HTTP `200`, `{ "status": "ok", "service": "realtime" }`)
   - **TLS Termination:** Terminate HTTPS/WSS at the platform edge or reverse proxy (e.g., Traefik/Caddy/Nginx with WebSocket `Upgrade` / `Connection` headers enabled).
   - **Graceful Shutdown:** The service handles `SIGINT`/`SIGTERM`, closes Socket.IO, disconnects Redis, and closes the PostgreSQL pool cleanly.
3. Verify `curl -fsS https://realtime.yourdomain.com/health` returns `{"status":"ok",...}` before deploying `apps/web`.

---

## 5. Deploying `apps/web` (Vercel)

1. Connect the repository to Vercel:
   - **Framework Preset:** Next.js
   - **Root Directory:** `apps/web`
   - **Install Command:** `pnpm install --frozen-lockfile`
   - **Build Command:** `pnpm --filter @repo/shared --filter @repo/db build && pnpm --filter @repo/web build` *(or run from repo root with `pnpm --filter @repo/web... build`)*
   - **Node.js Version:** `22.x`
2. Set all required `apps/web` environment variables from Section 3 **before** triggering the production build (important: `NEXT_PUBLIC_REALTIME_URL` is compiled into Next.js CSP `connect-src` headers in `next.config.ts`).
3. Deploy and verify Vercel's custom domain matches `NEXT_PUBLIC_APP_URL`, `BETTER_AUTH_URL`, and `apps/realtime`'s `REALTIME_CORS_ORIGIN`.

---

## 6. Post-Deploy Smoke Verification Checklist

Run these checks immediately after each production deployment:

1. **Health & Security Headers:**
   - `GET https://app.yourdomain.com/api/health` → HTTP `200`, `Cache-Control: no-store`, `Strict-Transport-Security`, `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and **no** `X-Powered-By`.
   - `GET https://realtime.yourdomain.com/health` → HTTP `200`.
2. **SEO & Crawler Boundaries:**
   - `GET https://app.yourdomain.com/robots.txt` → disallows `/feed`, `/friends`, `/messages`, `/notifications`, `/search`, `/settings`, `/api`, `/auth` and references `https://app.yourdomain.com/sitemap.xml`.
   - `GET https://app.yourdomain.com/sitemap.xml` → HTTP `200` valid XML listing `/` and public content only.
3. **Auth & Core Social Flow:**
   - Sign up / sign in with Email + Password (and Google OAuth if enabled), verify session persists on reload.
   - Upload a test photo (`<=4 MB`), publish a `PUBLIC` post, verify it renders on `/u/<username>` and `/posts/<id>` with Open Graph tags.
   - Open two browsers logged into two accounts and verify live 1-on-1 message delivery, typing indicator, presence dot, and live notification bell badge.
4. **Account Deletion Cleanup:**
   - Delete the smoke-test account via `/settings`, verifying immediate sign-out, socket disconnect, and `404` on `/u/<username>`.

---

## 7. Rollback & Git Release Workflow

- **Git Promotion Policy:** Never commit directly to `development` or `main`. Promote via explicit developer-approved PR/merge: `feature/*` → `development` → `main`.
- **Web Rollback (Vercel):** Use Vercel Instant Rollback to promote the previous known-good deployment immediately.
- **Realtime Rollback:** Redeploy the previous container image tag on the persistent Node host.
- **Database Migrations:** Drizzle migrations in `packages/db/drizzle/` are additive and forward-only; test every migration against a Neon branch before applying to production.
