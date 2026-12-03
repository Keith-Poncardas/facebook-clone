# System Architecture Overview — SocialBook

> High-level runtime architecture complementing [project-context.md](../context/project-context.md) and [database/architecture.md](../database/architecture.md).

## 1. Monorepo Workspace Layout (`pnpm` Workspaces)

| Package | Path | Role |
|---|---|---|
| `@repo/web` | `apps/web` | Next.js 16 App Router full-stack web app, SSR/SEO pages, Better Auth, authoritative REST/mutation APIs, Cloudinary uploads |
| `@repo/realtime` | `apps/realtime` | Standalone Node.js + Socket.IO server for live room fan-out, online presence heartbeats, and typing indicators |
| `@repo/db` | `packages/db` | Drizzle ORM 15-table PostgreSQL schema, UUIDv7 generator, `PUBLIC_USER_COLUMNS`, migrations, and `pg` / Neon pooled client factory |
| `@repo/shared` | `packages/shared` | Browser-safe Zod schemas, domain caps, Redis keyspace builders, realtime contracts (`@repo/shared`), plus Node/Redis utilities (`@repo/shared/server`) |

## 2. Unified Write Path & Realtime Bridge

All persistent mutations flow through a single security boundary in `apps/web`:

```text
Browser (Next.js UI + Socket.IO Client)
  │
  ├── HTTPS REST / SSR ───────────────────────► apps/web (Vercel Serverless)
  │                                               ├── Better Auth (PG + Redis session cache)
  │                                               ├── Zod validation + CSRF origin checks
  │                                               ├── Redis sliding-window rate limiter
  │                                               ├── Drizzle ORM → PostgreSQL (local / Neon)
  │                                               ├── Cloudinary signed upload/delete API
  │                                               └── Redis PUBLISH (rt:events:*, rt:control:*)
  │                                                                      │
  └── WSS Socket.IO (60s signed token) ───────► apps/realtime (Node) ◄───┘ Redis SUBSCRIBE
                                                  ├── Stateless HMAC token verification
                                                  ├── DB conversation membership check
                                                  ├── Redis presence heartbeats (60s TTL)
                                                  └── Room fan-out (conv:<id>, user:<id>)
```

## 3. Core Architectural Invariants
- **Strict Client/Server Boundary:** `@repo/shared` root export is browser-safe; Redis (`ioredis`), rate limiting, and structured logging live under `@repo/shared/server`. Server secrets never enter `'use client'` modules.
- **Strictly Separate Social Graphs:** Mutual friendships (`friendships` with canonical `user_low_id < user_high_id` + atomic reciprocal auto-accept) and one-way follows (`follows`) are completely independent.
- **Per-Post Visibility & SEO Boundary:** `PUBLIC` posts and public profiles (`/u/[username]`, `/posts/[id]`) are server-rendered with Open Graph, canonical URLs, and indexed in `/sitemap.xml`. `FRIENDS`/`ONLY_ME` posts and all authenticated/auth routes emit `noindex, nofollow` and are excluded from search and sitemaps.
- **3-Level Nested Comments & Subtree Locking:** Denormalized `root_comment_id` and `depth (1..3)` enable O(1) subtree `replies_disabled` enforcement on both UI and backend without recursive CTEs.
- **Hybrid Delete + Anonymize Account Deletion:** Re-authenticated account deletion immediately revokes sessions, force-disconnects sockets (`rt:control:disconnect`), deletes personal data/posts/leaf comments/Cloudinary assets, and anonymizes sent messages (`"Deleted User"`) and parent comments with replies (`"[Comment deleted]"`).

## 4. Related Documentation
- [Production Deployment Runbook](../deployment/production-runbook.md)
- [Security Verification Checklist](../security/security-verification-checklist.md)
- [Database Architecture & ERD](../database/architecture.md)
- [Development Roadmap](../roadmap/ROADMAP.md)
