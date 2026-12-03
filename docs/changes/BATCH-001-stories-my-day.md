---
artifact: batch
status: approved
version: 2
updated_at: '2026-12-03T17:46:26Z'
upstream_hashes:
  project_context: 52024b1cd273917ef4f6a556a2cabe365bdc678a1dce8a2c2b7200d8687f8cc2
  database: 067735b846533ed00cf04f0803c02689b3db14a44e7fc8d15fca941f8c9f01b4
---

# Batch Change Intake: BATCH-001 — Facebook-Like Stories (My Day)

## 1. Verbatim Raw Request

> # Implement Facebook-Like Stories (My Day) Feature
>
> Implement a fully functional **Stories / My Day** feature inspired by Facebook Stories. I have attached a reference image that you should use as the primary visual reference for the implementation. Follow its layout and design direction while adapting it to the existing application's UI and design system.
>
> This must be a complete, working feature, not just a UI mockup. Make sure the frontend, backend, database interactions, permissions, notifications, and chat integration work together.
>
> ## 1. Story Visibility and Privacy
>
> Implement two visibility options for stories:
>
> - **Public** – Other users can see the user's stories, including users who are not friends.
> - **Private** – Only the user's friends can see the stories.
>
> Important:
> - A user's story must never be visible to someone who does not meet its visibility requirements.
> - Even if two users are friends, they must not be able to view each other's stories when the story is private.
> - Enforce these restrictions on the backend, not just by hiding stories in the UI.
> - Respect the privacy setting when displaying story indicators across the application.
>
> ## 2. Creating Stories
>
> Users should be able to create stories with the following content types:
>
> - **Image Stories** – Image-only uploads. Do not allow captions or text overlays on uploaded image stories.
> - **Text Stories** – Text-based stories with decorative backgrounds.
>
> For text stories:
> - Provide exactly three background style options.
> - Allow users to select their preferred background before publishing.
> - Display the text prominently and make sure it remains readable against the selected background.
>
> Additional requirements:
> - A user can have a maximum of **3 active stories** at a time.
> - If a user has three active stories, prevent them from creating another one until an existing story expires.
> - Stories should expire automatically after 24 hours.
> - Expired stories must no longer appear in active story feeds or story indicators.
>
> ## 3. Story Viewer
>
> Implement a Facebook-like story viewing experience.
>
> Requirements:
> - Display a progress/timer indicator at the top of the viewer.
> - Automatically advance to the next story when the current story finishes.
> - If a user has multiple stories, display them in a slideshow sequence.
> - Support navigating between stories and users.
> - Allow users to pause or resume story playback where appropriate.
> - Display the author's avatar and name.
> - Make the viewer responsive on desktop and mobile.
>
> When a user has three active stories, they should appear as a single story group with a slideshow experience rather than three separate entries in the story feed.
>
> ## 4. Story Reactions and Replies
>
> Each story must have its own independent reactions and replies.
>
> **Heart Reactions**
> - Users can react to a story using a heart.
> - Users should be able to toggle their heart reaction on and off.
> - The story author must receive a notification whenever someone reacts to their story.
> - Prevent duplicate reactions from the same user on the same story.
>
> **Story Replies**
> - Users should be able to reply directly to a story.
> - A story reply must automatically create and send a message through the existing chat system.
> - Do not create a separate messaging system for story replies.
> - The resulting chat message should include a subtle story snapshot or preview referencing the original story.
> - The recipient should be able to click that snapshot to open and view the original story, provided it is still accessible under the story's visibility rules.
>
> ## 5. Story Integration With Chat
>
> Integrate stories into the existing chat interface.
>
> Requirements:
> - Display a subtle story snapshot or preview inside the chat message whenever someone replies to a story.
> - The story author should also be able to view the snapshot in the conversation.
> - Clicking the snapshot should redirect the user to the corresponding story in the story viewer.
> - If the original story has expired or is no longer accessible, display an appropriate expired or unavailable state instead of a broken preview.
>
> The story preview should feel like a native part of the Messenger-like chat experience, not an unrelated attachment.
>
> ## 6. Blue Ring / Story Indicators
>
> Implement Facebook-like blue or primary-colored rings around user avatars to indicate story availability.
>
> These indicators must be consistent throughout the application.
>
> Consider the following locations:
>
> - Chat conversation list and chat panel.
> - User avatars throughout the application.
> - User profile pages.
> - Story feed and story selection area.
> - Other appropriate locations where user avatars are displayed.
>
> Behavior:
> - Display the blue/primary ring when the user has at least one active story that the current viewer is allowed to access.
> - Do not display the ring when the user has no active stories.
> - Do not display the ring for private stories that the current viewer cannot access.
> - Make sure story indicators reflect the actual visibility permissions rather than simply checking whether a user has uploaded a story.
>
> The ring should be visually subtle, consistent, and integrated with the existing avatar component.
>
> ## 7. Notifications
>
> Integrate story interactions with the existing notification system.
>
> Generate notifications for:
> - Someone reacting to your story.
> - Someone replying to your story.
>
> Notifications should:
> - Identify the user who performed the action.
> - Reference the corresponding story.
> - Redirect to the appropriate story or conversation when clicked.
> - Avoid duplicate notifications caused by repeated requests or retries.
>
> ## 8. UI/UX and Design Requirements
>
> Use the attached reference image as your primary design reference.
>
> The implementation should:
> - Follow Facebook's familiar Stories interaction patterns.
> - Maintain the application's existing design system and component conventions.
> - Be modern, minimal, and visually polished.
> - Support both desktop and mobile layouts.
> - Provide smooth story transitions and slideshow interactions.
> - Include proper loading, empty, error, and expired states.
> - Avoid unnecessary visual clutter.
> - Use consistent spacing, typography, colors, and avatar treatments.
>
> Do not blindly copy Facebook's entire interface. Reproduce the relevant behavior and interaction patterns while keeping the implementation consistent with the existing application.
>
> ## 9. Technical and Implementation Requirements
>
> Before implementing:
> 1. Inspect the existing project architecture.
> 2. Review the current user, friendship, chat, message, notification, and avatar implementations.
> 3. Identify reusable components, services, hooks, and existing backend logic.
> 4. Understand the current database schema and authorization patterns.
> 5. Follow the established coding conventions instead of introducing an unrelated architecture.
>
> Implementation requirements:
> - Build the feature end-to-end.
> - Reuse the existing chat and notification systems.
> - Implement proper backend authorization and validation.
> - Prevent users from bypassing story visibility restrictions through direct API requests.
> - Handle concurrent story creation to enforce the three-active-story limit reliably.
> - Optimize story feed queries and avoid unnecessary database requests.
> - Ensure expired stories are excluded even if scheduled cleanup has not run.
> - Use appropriate database indexes and constraints.
> - Avoid unnecessary polling and redundant API calls.
> - Keep the implementation modular and maintainable.
>
> ## 10. Testing and Acceptance Criteria
>
> Verify the following scenarios:
>
> 1. A user can successfully create an image-only story.
> 2. A user can successfully create a text story using any of the three background options.
> 3. A user cannot create more than three active stories.
> 4. Stories automatically become unavailable after 24 hours.
> 5. Multiple stories from the same user play sequentially in one viewer.
> 6. Friends can view public stories.
> 7. Non-friends can view public stories.
> 8. Private stories remain inaccessible to unauthorized viewers, including friends.
> 9. The blue ring only appears when the current viewer has permission to view an active story.
> 10. Heart reactions can be added and removed.
> 11. Story authors receive notifications for reactions.
> 12. Story replies automatically create messages in the existing chat system.
> 13. Chat messages display the correct story snapshot.
> 14. Both participants can open the story snapshot when the original story remains accessible.
> 15. Expired or inaccessible stories display an appropriate fallback state.
> 16. All interactions work correctly on desktop and mobile.
>
> **Important:** Do not stop after creating the UI. Implement the actual backend logic, database integration, authorization, notifications, and chat functionality. Test the complete flow and fix any issues introduced by the implementation before considering the feature complete.

---

## 2. Context Impact Scan

- **Classification:** **Tier 3 — Multi-Subsystem Epic (`BATCH-001`)**. Introduces new core database entities, extends media uploads, messaging payloads, notification types, realtime fan-out, shared avatar UI primitives, and multi-view interactive UI (Story Tray, Story Creator, Slideshow Viewer, Chat Snapshots, Global Story Rings).
- **Project Context Alignment:**
  - Extends `docs/context/project-context.md` beyond the v1.0.0 baseline (`PHASE-1`–`PHASE-6`, all 17 specs `IMPLEMENTED`).
  - **Architectural Conflicts Requiring Explicit Upstream Deltas:**
    1. **Section 4.7 (Messaging System):** Currently restricts messages to *"strictly text-only messaging"* with no attachments. Story replies require attaching an optional **story snapshot reference** (`story_id`) to DM messages while keeping general user file/media attachments in chat disallowed.
    2. **Section 4.8 (Notifications):** Currently enumerates 8 social triggers (`POST_LIKE`..`NEW_FOLLOWER`) and excludes chat messages from bell notifications. Stories add reaction and reply notification types (`STORY_HEART` / `STORY_REPLY`) referencing a story (and/or conversation).
    3. **Section 4.10 (Image Uploads):** Currently restricts Cloudinary uploads to *"two areas only: Post images and User profile pictures"*. Image Stories add a **third upload surface** (`STORY_IMAGE`) through the existing single-file `/api/uploads` + `media_assets` ownership pipeline (preserving ADR-006 Vercel ≤4.5 MB safety).
  - Follows ADR-005 (unified write path in `apps/web` + thin `apps/realtime` fan-out via Redis Pub/Sub), ADR-002 (Drizzle ORM + Better Auth + Zod), ADR-003 (Hybrid Account Deletion), and ADR-007 (`media_assets` ownership & notification `dedup_key`).
- **Database Impact:** **Surgical delta needed in `docs/database/architecture.md` and `docs/database/erd.md`** plus Drizzle migrations in `packages/db`:
  - New enums/extensions: extend `media_purpose_enum` (`'STORY_IMAGE'`), extend `notification_type_enum` (`'STORY_HEART'`, `'STORY_REPLY'`), add `story_type_enum` (`'IMAGE'`, `'TEXT'`), `story_visibility_enum` (`'PUBLIC'`, `'PRIVATE'`), and `story_background_enum` (`'OCEAN_BLUE'`, `'SUNSET_CORAL'`, `'MIDNIGHT_SLATE'`).
  - New tables:
    - `stories`: UUIDv7 PK, `author_id` FK → `users.id` (`ON DELETE CASCADE`), `type` (`IMAGE` | `TEXT`), `visibility` (`PUBLIC` | `PRIVATE`), `media_asset_id` nullable UK FK → `media_assets.id` (`ON DELETE RESTRICT` / cleanup on delete), `text_content` nullable (`<= 280` chars), `background_style` nullable (`OCEAN_BLUE` | `SUNSET_CORAL` | `MIDNIGHT_SLATE`), `expires_at` (`created_at + 24 hours`), `created_at`.
    - `story_reactions`: composite PK `(story_id, user_id)`, FKs `ON DELETE CASCADE`, `created_at`.
    - `story_views`: composite PK `(story_id, viewer_id)`, FKs `ON DELETE CASCADE`, `viewed_at`.
  - Existing table updates:
    - `media_assets`: support `purpose = 'STORY_IMAGE'` (`byte_size <= 4_194_304`, MIME `image/jpeg`, `image/png`, `image/webp` — no GIF) + nullable `attached_story_id` FK → `stories.id` (`ON DELETE CASCADE`).
    - `messages`: nullable `story_id` FK → `stories.id` (`ON DELETE SET NULL`) + `has_story_snapshot` boolean (`DEFAULT false`) so deleted stories deterministically render `"Story unavailable"` while expired rows (`expires_at <= now()`) render `"Story expired"`.
    - `notifications`: nullable `story_id` FK → `stories.id` (`ON DELETE CASCADE`) + nullable `conversation_id` FK → `conversations.id` (`ON DELETE CASCADE`) for deep-linking `STORY_HEART` (`/stories/[storyId]`) and `STORY_REPLY` (`/messages?c=[conversationId]`), plus `dedup_key` for `STORY_HEART` and retry-safe idempotency for `STORY_REPLY`.
  - Concurrency & Indexing: row-level locking (`SELECT id FROM users WHERE id = :authorId FOR UPDATE` inside a transaction) before counting active non-expired stories (`expires_at > now()`) to strictly enforce the max-3-active-stories cap under concurrent requests; composite indexes on `stories(author_id, expires_at DESC, created_at ASC)` and `stories(expires_at DESC, visibility)`.
- **Design / UI Impact:** `workflow.design.enabled` is currently `false` (`docs/design/design-system.md` does not exist); UI must match the existing Tailwind CSS v4 + `shadcn/ui` Light/Dark theme (`apps/web/src/components/ui/*`, `AppShell`, `Avatar`, `NewsfeedView`, `MessengerView`, `NotificationsView`) and follow the developer-supplied visual reference archived at **`docs/design/references/stories-my-day-reference.jpg`** (placed directly below the `"What's on your mind"` post composer card on `/feed`, horizontal 9:16 portrait rounded cards with `"Create story"` card + overlapping blue `+` button, `"Your story"` card when active, other users' story cards with top-left blue/primary avatar rings, desktop scroll chevron, and story rings on feed/profile/chat avatars).
- **Related Specs & Code:**
  - `packages/shared/src/constants.ts`, `packages/shared/src/realtime.ts` (limits, enums, realtime event payloads)
  - `packages/db/src/schema/{enums,posts,messaging,notifications,relations,index}.ts` + new `stories.ts`
  - `apps/web/src/lib/upload-route-handler.ts`, `apps/web/src/lib/cloudinary.ts`, `apps/web/src/lib/account-deletion.ts` (if stories/media need cleanup on account delete)
  - `apps/web/src/lib/social-relationships.ts` (reusable accepted-friendship checks)
  - `apps/web/src/lib/messaging.ts`, `apps/web/src/lib/messaging-types.ts`, `apps/web/src/components/messaging/{messenger-view,conversation-list,chat-thread}.tsx`
  - `apps/web/src/lib/notifications.ts`, `apps/web/src/lib/notification-types.ts`, `apps/web/src/components/notifications/notifications-view.tsx`
  - `apps/web/src/components/ui/avatar.tsx` + avatar consumers across `apps/web/src/components/{posts,comments,social,search,layout,messaging}/*` and `apps/web/src/app/{feed,u/[username],posts/[id],messages,friends,search}/*`
  - `apps/realtime/src/pubsub-bridge.ts` (existing `rt:events:message` and `rt:events:notification` fan-out)

---

## 3. Proposed Breakdown & Ordering

- **Target Phase:** Custom cohesive epic phase: `--phase PHASE-7 --phase-title "Stories (My Day), Chat Snapshots & Story Indicators"`

| Order | Kind | Proposed Title | Depends On | Objective & Key Criteria |
|---:|---|---|---|---|
| 1 | `feature` | Stories Data Model, Cloudinary Upload Surface & Core Stories API | None | Add `stories`, `story_reactions`, and `story_views` schema/migrations, `STORY_IMAGE` upload support (`<=4 MB`, JPEG/PNG/WebP, no GIF) in `/api/uploads`, transactional concurrency-safe creation enforcing max 3 active stories & 24h auto-expiry, strict `PUBLIC` vs author-only `PRIVATE` backend visibility enforcement, grouped Newsfeed-aligned active story feed & view-recording APIs, early manual story deletion (with Cloudinary cleanup), and Hybrid Account Deletion cleanup. |
| 2 | `feature` | Story Tray, Creator (Image & 3-Style Text) & Slideshow Viewer UI | `#1` | Build the Newsfeed Story Tray directly below the post composer matching `docs/design/references/stories-my-day-reference.jpg` (`Create story` card → `Your story` → unseen groups newest-first → seen groups), Image-only (no captions/overlays) & 3-gradient Text Story creator (`<=280` chars: `OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`), and responsive desktop/mobile Slideshow Story Viewer (5s auto-advance, top progress bars, pause/resume, story/user navigation, viewer count/list for authors, manual delete, `/stories/[id]` deep-link route with `noindex, nofollow`, loading/empty/error/expired states). |
| 3 | `feature` | Story Heart Reactions, Messenger Reply Snapshots & Notifications | `#1`, `#2` | Implement per-story Heart toggle API/UI (non-self, no duplicates), deduplicated `STORY_HEART` & retry-safe `STORY_REPLY` real-time notifications via `rt:events:notification`, Story Reply flow sending into (or auto-creating) the existing 1-on-1 DM conversation (`messages.story_id` + `has_story_snapshot`) via `rt:events:message`, subtle clickable Messenger story snapshots opening accessible stories in the viewer, and deterministic `"Story expired"` vs `"Story unavailable"` fallback states. |
| 4 | `feature` | Visibility-Aware Story Ring Avatar Indicators & Stories E2E Suite | `#1`, `#2`, `#3` | Integrate reusable visibility-aware Story Ring treatment into `Avatar` (blue/primary ring for `>=1` accessible unseen active story, subtle muted/gray ring when all accessible active stories are viewed, no ring when none accessible or unauthenticated) and roll out consistently across Story Tray, Messenger list & panel, Profiles, Newsfeed/Posts/Comments, and Search/Discover using batched queries (zero N+1), plus full desktop & mobile Playwright E2E regression tests covering all 16 acceptance scenarios. |

---

## 4. Surgical Upstream Doc Deltas

*(To be applied only after `/agentic-grill BATCH-001` resolves all open questions and the developer approves `BATCH-001`, followed by `atool approve project-context`, `atool approve database`, and `atool roadmap sync-hashes`.)*

1. **`docs/context/project-context.md`:**
   - Add **Section 4.13 — Stories (My Day)** documenting visibility rules, image-only vs 3-background text stories, 3-active-story cap, 24h expiration, slideshow viewer, heart reactions, chat-integrated story replies, and visibility-aware story avatar rings.
   - Amend **Section 4.7 (Messaging System)** to permit optional native **story reply snapshot references** (`story_id`) on DM messages while retaining the ban on general file/media attachments in chat.
   - Amend **Section 4.8 (Notifications)** to include the new story reaction and story reply notification triggers (and their deduplication/deep-link rules).
   - Amend **Section 4.9 (Account Management & Data Retention)** to state how authored stories, story reactions, and `STORY_IMAGE` Cloudinary assets are cleaned up on Hybrid Account Deletion.
   - Amend **Section 4.10 (Image Uploads)** to expand from two upload surfaces to three (`POST_IMAGE`, `AVATAR`, `STORY_IMAGE`).
2. **`docs/database/architecture.md` & `docs/database/erd.md`:**
   - Add `stories`, `story_reactions` (and `story_views` if confirmed), `media_assets` `STORY_IMAGE` updates, `messages.story_id` nullable FK, `notifications.story_id` nullable FK + new enum values, transactional concurrency-safe 3-story-cap locking pattern, and required indexes/constraints.

---

## 4b. Resolved Decisions (Grilling Log)
- **Visual Reference Archived:** Saved developer's Facebook Stories reference image to `docs/design/references/stories-my-day-reference.jpg`.
- **Visibility Model (2 Options):** `PUBLIC` (visible to all authenticated users — both friends and non-friends) and `PRIVATE` (strictly author-only; inaccessible to all other users including accepted friends, enforced server-side on all APIs and avatar ring queries).
- **Auth & SEO Boundary:** Stories and Story Rings are strictly for authenticated signed-in users (`noindex, nofollow` on all story routes; unauthenticated visitors on `/u/[username]` do not see stories or story rings).
- **Newsfeed Story Tray Scope & Ordering:** Matches Newsfeed social graph (own active stories + accepted friends + followed users' accessible `PUBLIC` stories), ordered: `Create story` card → `Your story` (when active) → unseen user groups (newest first) → seen user groups (newest first).
- **View Tracking (`story_views`) & Ring States:** Persist per-viewer views in `story_views` (`PK (story_id, viewer_id)`). Authors can see viewer count & viewers list; avatars show the **blue/primary ring** when the target user has `>= 1` accessible active **unseen** story and transition to a subtle muted/gray ring when all accessible active stories have been viewed (and no ring when no accessible active story exists).
- **Lifecycle (Delete vs Edit):** Authors can manually delete any active story before 24h expiry (immediately freeing 1 of their 3 active story slots and triggering best-effort Cloudinary cleanup). Published stories are immutable (no post-publish editing of content or visibility).
- **Text Story Cap & 3 Background Styles:** Max **280 characters** with 3 curated high-contrast gradient presets (`OCEAN_BLUE`, `SUNSET_CORAL`, `MIDNIGHT_SLATE`) rendering prominent white typography readable across both Light and Dark modes.
- **Image Story Upload Rules (`POST /api/uploads`):** Reuse existing single-file `/api/uploads` with new `purpose: 'STORY_IMAGE'`, capped at **4 MB** (`4,194,304` bytes), strictly allowing `image/jpeg`, `image/png`, and `image/webp` only (no GIF, no captions or text overlays).
- **Viewer Playback & Deep-Linking:** Auto-advance every **5 seconds** per story (with pause/resume & prev/next controls) and a dedicated authenticated deep-link route `/stories/[id]` (`noindex, nofollow`) alongside seamless full-screen overlay opening from Story Tray, Profiles, Chat Snapshots, and Notifications.
- **Story Replies, Heart Reactions & Notifications:**
  - Replying to another user's story creates/reuses their 1-on-1 `DIRECT` conversation (`direct_pair_key`), persists a message referencing `story_id` + `has_story_snapshot = true`, pushes over `rt:events:message` with subtle snapshot preview, and triggers BOTH the Messages unread badge AND a retry-safe `STORY_REPLY` bell notification (redirecting to `/messages?c=<conversationId>`).
  - Authors cannot reply to or heart-react to their own stories.
  - Heart reactions toggle cleanly (PK `(story_id, user_id)` prevents duplicates) and generate deduplicated `STORY_HEART` bell notifications (redirecting to `/stories/<storyId>`).
- **Expired Story Retention, Account Deletion & Realtime Scope:**
  - Expired stories remain in PostgreSQL (`expires_at <= now()`) strictly excluded from all active story feeds, viewer access, and story indicators so linked chat messages can deterministically display `"Story expired"` vs `"Story unavailable"` (deleted or inaccessible).
  - Hybrid Account Deletion hard-deletes all authored stories, story reactions, story views, and `STORY_IMAGE` Cloudinary assets (turning linked chat snapshots into `"Story unavailable"` via `ON DELETE SET NULL` + `has_story_snapshot = true`).
  - Realtime reuses existing `rt:events:message` and `rt:events:notification` Redis Pub/Sub channels; story trays and avatar rings rely on fresh SSR (`staleTimes.dynamic = 0`, `prefetch: false`) + client revalidation without extra socket broadcast chatter.

## 5. Open Questions & Ambiguities
None — all ambiguities resolved.
