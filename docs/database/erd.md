---
artifact: database-erd
status: approved
version: 3
updated_at: '2026-12-03T17:46:52Z'
upstream_hashes:
  project_context: b2e73bb03c5a32a9ce9b942ce946cfa56ae848606157c6e5e8a221a885ccf253
---

# Database Entity Relationship Diagram (ERD)

> Primary relational model for PostgreSQL (local PostgreSQL + pgAdmin in development; Neon PostgreSQL in production), complemented by Redis for ephemeral presence, rate limiting, hot caches, and Pub/Sub fan-out (see [architecture.md](architecture.md)).

```mermaid
erDiagram
    USERS ||--o{ SESSIONS : "holds"
    USERS ||--o{ ACCOUNTS : "links_auth"
    USERS ||--o{ MEDIA_ASSETS : "uploads"
    USERS ||--o| MEDIA_ASSETS : "uses_as_avatar"
    USERS ||--o{ POSTS : "authors"
    USERS ||--o{ POST_LIKES : "likes"
    USERS ||--o{ STORIES : "authors"
    USERS ||--o{ STORY_REACTIONS : "hearts"
    USERS ||--o{ STORY_VIEWS : "views"
    USERS ||--o{ COMMENTS : "authors"
    USERS ||--o{ COMMENT_LIKES : "likes"
    USERS ||--o{ FRIENDSHIPS : "low_user"
    USERS ||--o{ FRIENDSHIPS : "high_user"
    USERS ||--o{ FRIENDSHIPS : "requests"
    USERS ||--o{ FOLLOWS : "follows"
    USERS ||--o{ FOLLOWS : "followed_by"
    USERS ||--o{ CONVERSATIONS : "creates"
    USERS ||--o{ CONVERSATION_PARTICIPANTS : "joins"
    USERS ||--o{ MESSAGES : "sends"
    USERS ||--o{ NOTIFICATIONS : "receives"
    USERS ||--o{ NOTIFICATIONS : "triggers"

    POSTS ||--o{ POSTS : "shared_by"
    POSTS ||--o{ MEDIA_ASSETS : "attaches"
    POSTS ||--o{ POST_LIKES : "receives"
    POSTS ||--o{ COMMENTS : "has"
    POSTS ||--o{ NOTIFICATIONS : "referenced_in"

    STORIES ||--o| MEDIA_ASSETS : "attaches"
    STORIES ||--o{ STORY_REACTIONS : "receives"
    STORIES ||--o{ STORY_VIEWS : "tracked_by"
    STORIES ||--o{ MESSAGES : "replied_in"
    STORIES ||--o{ NOTIFICATIONS : "referenced_in"

    COMMENTS ||--o{ COMMENTS : "parent_of"
    COMMENTS ||--o{ COMMENTS : "root_of"
    COMMENTS ||--o{ COMMENT_LIKES : "receives"
    COMMENTS ||--o{ NOTIFICATIONS : "referenced_in"

    CONVERSATIONS ||--o{ CONVERSATION_PARTICIPANTS : "includes"
    CONVERSATIONS ||--o{ MESSAGES : "contains"
    CONVERSATIONS ||--o{ NOTIFICATIONS : "linked_in"

    USERS {
        uuid id PK
        varchar name
        varchar email UK
        boolean email_verified
        varchar username UK
        timestamptz username_changed_at
        text image
        uuid avatar_asset_id FK
        varchar bio
        enum theme_preference
        timestamptz created_at
        timestamptz updated_at
    }

    SESSIONS {
        uuid id PK
        uuid user_id FK
        varchar token UK
        timestamptz expires_at
        varchar ip_address
        text user_agent
        timestamptz created_at
        timestamptz updated_at
    }

    ACCOUNTS {
        uuid id PK
        uuid user_id FK
        varchar account_id
        varchar provider_id
        text access_token
        text refresh_token
        text id_token
        timestamptz access_token_expires_at
        timestamptz refresh_token_expires_at
        text scope
        text password
        timestamptz created_at
        timestamptz updated_at
    }

    VERIFICATIONS {
        uuid id PK
        varchar identifier
        text value
        timestamptz expires_at
        timestamptz created_at
        timestamptz updated_at
    }

    MEDIA_ASSETS {
        uuid id PK
        uuid owner_id FK
        enum purpose
        uuid attached_post_id FK
        uuid attached_story_id FK
        smallint display_order
        varchar cloudinary_public_id UK
        text secure_url
        varchar mime_type
        integer byte_size
        integer width
        integer height
        timestamptz created_at
    }

    STORIES {
        uuid id PK
        uuid author_id FK
        enum type
        enum visibility
        uuid media_asset_id FK
        varchar text_content
        enum background_style
        timestamptz expires_at
        timestamptz created_at
    }

    STORY_REACTIONS {
        uuid story_id PK,FK
        uuid user_id PK,FK
        timestamptz created_at
    }

    STORY_VIEWS {
        uuid story_id PK,FK
        uuid viewer_id PK,FK
        timestamptz viewed_at
    }

    POSTS {
        uuid id PK
        uuid author_id FK
        text content
        enum visibility
        boolean is_share
        uuid shared_post_id FK
        timestamptz edited_at
        timestamptz created_at
        timestamptz updated_at
    }

    POST_LIKES {
        uuid post_id PK,FK
        uuid user_id PK,FK
        timestamptz created_at
    }

    COMMENTS {
        uuid id PK
        uuid post_id FK
        uuid author_id FK
        uuid parent_comment_id FK
        uuid root_comment_id FK
        smallint depth
        text content
        boolean replies_disabled
        timestamptz edited_at
        timestamptz deleted_at
        timestamptz created_at
        timestamptz updated_at
    }

    COMMENT_LIKES {
        uuid comment_id PK,FK
        uuid user_id PK,FK
        timestamptz created_at
    }

    FRIENDSHIPS {
        uuid id PK
        uuid user_low_id FK
        uuid user_high_id FK
        uuid requester_id FK
        enum status
        timestamptz created_at
        timestamptz accepted_at
        timestamptz updated_at
    }

    FOLLOWS {
        uuid follower_id PK,FK
        uuid following_id PK,FK
        timestamptz created_at
    }

    CONVERSATIONS {
        uuid id PK
        enum type
        varchar direct_pair_key UK
        varchar name
        uuid created_by_id FK
        timestamptz last_message_at
        timestamptz created_at
        timestamptz updated_at
    }

    CONVERSATION_PARTICIPANTS {
        uuid conversation_id PK,FK
        uuid user_id PK,FK
        enum role
        timestamptz last_read_at
        timestamptz joined_at
    }

    MESSAGES {
        uuid id PK
        uuid conversation_id FK
        uuid sender_id FK
        text body
        boolean has_story_snapshot
        uuid story_id FK
        timestamptz created_at
    }

    NOTIFICATIONS {
        uuid id PK
        uuid recipient_id FK
        uuid actor_id FK
        enum type
        uuid post_id FK
        uuid comment_id FK
        uuid story_id FK
        uuid conversation_id FK
        varchar dedup_key
        boolean is_read
        timestamptz read_at
        timestamptz created_at
    }
```
