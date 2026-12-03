# Verification Report: P5-S1 — Node.js + Socket.IO Realtime Service, Auth Tokens & Redis Pub/Sub Bridge

## 1. Acceptance Criteria Audit

- [x] **AC 1:** `POST /api/realtime/token` requires an authenticated Better Auth session and same-origin request (`401`/`403` otherwise), enforces `RATE_LIMIT_POLICIES.realtimeToken` (`429` with `Retry-After` on burst, fail-closed `503` if Redis errors), returns `Cache-Control: no-store`, and mints a 60-second HS256 signed token verified statelessly by `apps/realtime`.
  - *Evidence:*
    - `apps/web/src/lib/realtime-token-route.ts#L27-L74` (`assertSameOrigin`, `requireApiSession`, `checkRateLimit` with `RATE_LIMIT_POLICIES.realtimeToken`, `signRealtimeToken`, `Cache-Control: no-store`, `X-RateLimit-*` headers) wired at `apps/web/src/app/api/realtime/token/route.ts#L1-L5`.
    - `packages/shared/src/server/realtime-token.ts#L106-L240` (`signRealtimeToken` / `verifyRealtimeToken` with HS256 pinning, `timingSafeEqual`, 60s max TTL, `REALTIME_TOKEN_SECRET` min 32 chars).
    - Verified by `packages/shared/src/__tests__/realtime-token.test.ts` (6/6 tests passed) and `apps/web/src/lib/__tests__/realtime-token-route.test.ts` (5/5 tests passed covering `200`, `403` CSRF, `401` unauth, `429` + `Retry-After`, `503` fail-closed).

- [x] **AC 2:** `apps/realtime` enforces strict origin CORS from `REALTIME_CORS_ORIGIN` (rejecting disallowed origins and disallowing `*`), serves `GET /health` (`200 OK`, `Cache-Control: no-store`), and rejects Socket.IO connections with missing, malformed, tampered, wrong-secret, or expired tokens (`UNAUTHORIZED`).
  - *Evidence:*
    - `apps/realtime/src/env.ts#L5-L128` (`parseNormalizedOrigins` rejects `*` and non-http(s) URLs; validates `REALTIME_CORS_ORIGIN`, `REALTIME_TOKEN_SECRET`, `REDIS_URL`, `DATABASE_URL` without leaking raw values).
    - `apps/realtime/src/server.ts#L40-L157` (`createHealthServer` serves `GET /health` `200 OK` + `Cache-Control: no-store`, strict origin allowlist `cors` with `credentials: false`, `maxHttpBufferSize: 16384`, `io.use` handshake middleware rejecting invalid tokens with `UNAUTHORIZED`).
    - Verified by `apps/realtime/src/__tests__/env.test.ts` (9/9 passed), `apps/realtime/src/__tests__/server.test.ts` (2/2 passed), and `apps/realtime/src/__tests__/realtime-server.test.ts` (CORS + health + 4 invalid token cases passed).

- [x] **AC 3:** `apps/realtime` auto-joins authenticated sockets to `user:<userId>` and authorizes `conversation:join` against PostgreSQL `conversation_participants`, admitting valid participants to `conv:<conversationId>` and rejecting non-participants with `FORBIDDEN`.
  - *Evidence:*
    - `apps/realtime/src/membership.ts#L12-L26` (`createDbMembershipVerifier` read-only PK lookup on `conversation_participants`).
    - `apps/realtime/src/server.ts#L163-L216` (auto-join `SOCKET_ROOMS.user(userId)` on connect; `CONVERSATION_JOIN` Zod validation + `verifyConversationMembership` check returning `FORBIDDEN` for non-members).
    - Verified by `apps/realtime/src/__tests__/realtime-server.test.ts` (member join ok, outsider `FORBIDDEN`) and live PostgreSQL test `apps/realtime/src/__tests__/realtime.integration.test.ts` (real `conversation_participants` rows in `facebook_clone_test`, 1/1 passed).

- [x] **AC 4:** Publishing valid payloads to `rt:events:message` and `rt:events:notification` over Redis Pub/Sub fans out `message:new` (to `conv:<id>`), `message:unread` (to `user:<recipientId>` excluding sender), and `notification:new` (to `user:<recipientId>`) in real time while safely dropping malformed payloads.
  - *Evidence:*
    - `apps/realtime/src/pubsub-bridge.ts#L41-L78` (`subscribeRealtimeEvent` with Zod validation dropping malformed JSON / schema-invalid payloads, emitting `MESSAGE_NEW`, `MESSAGE_UNREAD` excluding `senderId`, and `NOTIFICATION_NEW`).
    - Verified by `apps/realtime/src/__tests__/realtime-server.test.ts` (including malformed JSON & schema-invalid payload drop tests) and live TLS Redis Pub/Sub test `apps/realtime/src/__tests__/realtime.integration.test.ts`.

- [x] **AC 5:** Publishing `rt:control:evict` immediately removes all target user sockets from `conv:<conversationId>`, emits `conversation:evicted`, clears active typing, and prevents subsequent messages in that room from reaching the evicted user.
  - *Evidence:*
    - `apps/realtime/src/pubsub-bridge.ts#L81-L106` (fetches sockets in `user:<userId>`, clears active typing with `TYPING_UPDATE { isTyping: false }`, calls `socket.leave(convRoom)`, deletes from `joinedConversations`, emits `CONVERSATION_EVICTED`).
    - Verified by `apps/realtime/src/__tests__/realtime-server.test.ts` (`immediately evicts target user sockets on rt:control:evict and blocks subsequent messages`) and live Redis test `apps/realtime/src/__tests__/realtime.integration.test.ts`.

- [x] **AC 6:** Publishing `rt:control:disconnect` immediately emits `realtime:disconnected` and terminates all matching active sockets for the deleted or logged-out user (`sessionId`-scoped when provided, or all user sockets when omitted), and `POST /api/auth/sign-out` publishes `session_revoked` best-effort.
  - *Evidence:*
    - `apps/realtime/src/pubsub-bridge.ts#L109-L128` (optional `sessionId` filter, emits `REALTIME_DISCONNECTED`, calls `socket.disconnect(true)`).
    - `apps/web/src/lib/auth-route-handler.ts#L109-L143` (reads active session before sign-out, publishes `rt:control:disconnect` with `sessionId` and `reason: 'session_revoked'` best-effort after 2xx sign-out); `apps/web/src/lib/account-deletion.ts#L291-L298` publishes `account_deleted` user-wide.
    - Verified by `apps/realtime/src/__tests__/realtime-server.test.ts` (session-scoped + user-wide disconnect), `apps/realtime/src/__tests__/realtime.integration.test.ts`, and `apps/web/src/lib/__tests__/auth-route-handler.test.ts` (2/2 passed).

- [x] **AC 7:** Online presence (`presence:user:<userId>` Redis Set with 60s TTL, heartbeats, multi-tab transitions, `presence:query`/`presence:subscribe`) and in-room typing indicators (`typing:start`/`typing:stop` → `typing:update`, auto-cleared on leave/evict/disconnect) propagate in real time with **zero PostgreSQL reads or writes**.
  - *Evidence:*
    - `apps/realtime/src/presence.ts#L1-L137` (pipelined Redis `SADD` + `EXPIRE 60` + `SCARD`, `SREM` + `SCARD` + conditional `DEL`, batched `presence:query`; zero `@repo/db` imports).
    - `apps/realtime/src/server.ts#L236-L420` (in-room `typing:start`/`typing:stop` checked against `socket.rooms`, auto-cleared on leave/disconnect; `presence:heartbeat`, `presence:query`, `presence:subscribe`/`unsubscribe` capped at 200 watched users; zero DB access).
    - Verified by `apps/realtime/src/__tests__/realtime-server.test.ts` (explicitly asserts DB verifier mock was called `0` times across presence & typing operations) and `apps/realtime/src/__tests__/realtime.integration.test.ts` (asserts real Redis `TTL` is `1..60s`).

- [x] **AC 8:** Client `RealtimeProvider` / `useRealtime` in `apps/web` fetches fresh tokens via `POST /api/realtime/token` on connect and reconnect, sends periodic presence heartbeats, halts reconnect on `401` or `realtime:disconnected`, and degrades cleanly without errors when the realtime server is unavailable.
  - *Evidence:*
    - `apps/web/src/components/realtime/realtime-provider.tsx#L1-L654` mounted in `apps/web/src/components/layout/app-shell.tsx#L143-L577`.
    - Verified by `apps/web/src/components/realtime/__tests__/realtime-provider.test.tsx` (4/4 passed: idle degradation when URL unset, fresh token fetch on connect & reconnect, 25s heartbeat, room re-join & eviction removal, clean halt on `401` and `realtime:disconnected`) and `apps/web/src/__tests__/app-shell.test.tsx` (2/2 passed).

- [x] **AC 9:** Unit tests (`packages/shared`, `apps/web`, `apps/realtime`), live Redis + PostgreSQL realtime integration tests, lint, typecheck, and production builds (`@repo/shared`, `@repo/db`, `@repo/realtime`, `@repo/web`) all pass cleanly.
  - *Evidence:* Fresh `atool verify P5-S1 --json` (`exit_code: 0`) and `pnpm realtime:test:integration` (`exit_code: 0`) recorded below.

## 2. Design Compliance Audit
- `N/A — non-UI spec` (`workflow.design.enabled: false`; `P5-S1` introduces no visible UI elements—only the headless `RealtimeProvider` mounted inside `AppShell`, with zero visual changes).

## 3. Automated Check Results (`atool verify P5-S1`)

| Check | Command | Status | Notes |
|---|---|---|---|
| Test | `pnpm test` | PASSED | 56 test files / 219 tests passed (`@repo/shared`: 11/44, `@repo/db`: 5/13, `@repo/realtime`: 3/17, `@repo/web`: 37/145) in 19.7s |
| Lint | `pnpm lint` | PASSED | 0 errors, 0 warnings across all 4 packages in 9.7s |
| Typecheck | `pnpm typecheck` | PASSED | Clean `tsc --noEmit` across all 4 packages in 10.2s |
| Build | `pnpm build` | PASSED | Built `@repo/shared`, `@repo/db`, `@repo/realtime`, and Next.js `@repo/web` (with `/api/realtime/token`) in 17.2s |
| Realtime Live Integration | `pnpm realtime:test:integration` | PASSED | 1 test file / 1 live Redis Pub/Sub + Redis presence TTL + PostgreSQL membership test passed in 1.94s |

## 4. Remaining Risks & Follow-Ups
- **Environment configuration for production & local dev:** Ensure `REALTIME_TOKEN_SECRET` (32+ chars, identical in `apps/web` and `apps/realtime`) is set in both deployments before enabling live messaging (`P5-S2`) and notifications (`P5-S3`).
- **E2E Multi-Browser Realtime Tests:** Two-browser live Socket.IO Playwright tests (messaging + group kick eviction + notifications) will be exercised in `P5-S2`, `P5-S3`, and `P6-S2` once user-facing Messenger & Notification UIs are built on top of `RealtimeProvider`.

## 5. Developer Sign-Off
- **Confirmed by Developer:** Yes
- **Date:** 2026-12-02
