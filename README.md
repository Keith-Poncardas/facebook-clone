# SocialBook (`facebook-clone`)

A production-ready, Facebook-inspired social networking platform built with **Next.js App Router**, **React**, **Tailwind CSS + shadcn/ui**, **Drizzle ORM (PostgreSQL / Neon)**, **Better Auth**, **Redis**, **Cloudinary**, and a dedicated **Node.js + Socket.IO** realtime service inside a pure `pnpm` workspace monorepo.

## Core Capabilities
- **Authentication & Sessions:** Email + Password and Google OAuth via Better Auth (PostgreSQL + Redis session cache, `HttpOnly`/`SameSite=Lax` cookies, brute-force rate limiting).
- **Responsive Shell & Theme:** Purpose-built mobile-first and desktop 3-column Facebook-inspired layouts with flash-free Light/Dark/System theme persistence.
- **User Profiles & Account Settings:** SEO-friendly `/u/[username]` profiles, avatar uploads (`<=2 MB`), 30-day username cooldown, password management, and re-authenticated Hybrid Delete + Anonymize account deletion.
- **Strictly Separate Friends & Following:** Mutual friendships (canonical pair uniqueness + atomic reciprocal auto-accept) completely independent from one-way following.
- **Posts, Newsfeed, Likes & Shares:** Per-post visibility (`PUBLIC`, `FRIENDS`, `ONLY_ME`), up to 4 server-validated Cloudinary photos per post (`<=4 MB`), reverse-chronological cursor-paginated feed, likes, and in-app quote-share/repost with `"Post unavailable"` fallbacks.
- **3-Level Nested Comments & Subtree Reply-Locking:** Nested threads up to 3 levels, comment likes, leaf hard-delete vs parent `"[Comment deleted]"` soft-delete, deep-link comment highlighting, and frontend + backend subtree `repliesDisabled` locking.
- **Real-Time Messaging & Notifications:** Text-only 1-on-1 and group chats (up to 50 members, admin management, auto-transfer, live kick eviction, presence dots, typing indicators) and an 8-event real-time in-app notification system with toggle-spam deduplication and notification sounds.
- **Search, Discovery & SEO:** PostgreSQL `pg_trgm` user & `PUBLIC` post search, Discover People, dynamic Open Graph / Twitter metadata, canonical URLs, `/robots.txt`, and indexed `/sitemap.xml`.

## Monorepo Structure
```text
apps/
  web/        # Next.js 16 App Router app & authoritative mutation APIs (Vercel)
  realtime/   # Standalone Node.js + Socket.IO realtime fan-out service (Docker / Node)
packages/
  db/         # Drizzle ORM schema (15 tables), migrations, seed, pg/Neon client factory
  shared/     # Shared Zod schemas, domain limits, realtime contracts, Redis rate limiter
docs/
  architecture/overview.md
  deployment/production-runbook.md
  security/security-verification-checklist.md
```

## Quick Start (Local Development)

### Prerequisites
- Node.js `>= 22.0.0` and `pnpm` (`12.25.1` via Corepack)
- Local PostgreSQL (with a dev database + isolated `*_test` database for integration tests)
- Local Redis server

### Setup
```bash
pnpm install
cp .env.example .env
# Edit .env with your local DATABASE_URL, TEST_DATABASE_URL, REDIS_URL,
# BETTER_AUTH_SECRET, REALTIME_TOKEN_SECRET, and Cloudinary credentials

pnpm db:migrate
pnpm db:seed
pnpm dev
```
- Web app: `http://localhost:3000`
- Realtime service: `http://localhost:4000` (`GET /health`)

## Testing & Verification Commands
```bash
pnpm test                       # Unit & component tests across all 4 packages
pnpm lint                       # ESLint across all packages
pnpm typecheck                  # TypeScript --noEmit across all packages
pnpm build                      # Production builds for shared, db, realtime, and web

pnpm db:test:integration        # PostgreSQL schema & constraint integration tests
pnpm redis:test:integration     # Redis client, Pub/Sub & Lua rate-limiter integration tests
pnpm realtime:test:integration  # Live Socket.IO + Redis Pub/Sub integration tests
pnpm web:test:integration       # Full web domain & API PostgreSQL/Redis integration tests
pnpm test:e2e                   # Multi-viewport Playwright E2E suite (desktop + mobile)
```

## Documentation
- [System Architecture Overview](docs/architecture/overview.md)
- [Production Deployment Runbook](docs/deployment/production-runbook.md)
- [Security Verification Checklist](docs/security/security-verification-checklist.md)
- [Database Architecture & ERD](docs/database/architecture.md)
