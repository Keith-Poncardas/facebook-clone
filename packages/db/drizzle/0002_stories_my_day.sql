CREATE TYPE "public"."story_type_enum" AS ENUM('IMAGE', 'TEXT');--> statement-breakpoint
CREATE TYPE "public"."story_visibility_enum" AS ENUM('PUBLIC', 'PRIVATE');--> statement-breakpoint
CREATE TYPE "public"."story_background_enum" AS ENUM('OCEAN_BLUE', 'SUNSET_CORAL', 'MIDNIGHT_SLATE');--> statement-breakpoint
ALTER TYPE "public"."notification_type_enum" ADD VALUE IF NOT EXISTS 'STORY_HEART';--> statement-breakpoint
ALTER TYPE "public"."notification_type_enum" ADD VALUE IF NOT EXISTS 'STORY_REPLY';--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "media_assets_byte_size_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT IF EXISTS "media_assets_attachment_check";--> statement-breakpoint
ALTER TYPE "public"."media_purpose_enum" RENAME TO "media_purpose_enum_old";--> statement-breakpoint
CREATE TYPE "public"."media_purpose_enum" AS ENUM('POST_IMAGE', 'AVATAR', 'STORY_IMAGE');--> statement-breakpoint
ALTER TABLE "media_assets" ALTER COLUMN "purpose" TYPE "public"."media_purpose_enum" USING "purpose"::text::"public"."media_purpose_enum";--> statement-breakpoint
DROP TYPE "public"."media_purpose_enum_old";--> statement-breakpoint
CREATE TABLE "stories" (
	"id" uuid PRIMARY KEY NOT NULL,
	"author_id" uuid NOT NULL,
	"type" "story_type_enum" NOT NULL,
	"visibility" "story_visibility_enum" DEFAULT 'PUBLIC' NOT NULL,
	"media_asset_id" uuid,
	"text_content" varchar(280),
	"background_style" "story_background_enum",
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stories_type_fields_check" CHECK (("stories"."type" = 'IMAGE' AND "stories"."media_asset_id" IS NOT NULL AND "stories"."text_content" IS NULL AND "stories"."background_style" IS NULL) OR ("stories"."type" = 'TEXT' AND "stories"."media_asset_id" IS NULL AND "stories"."text_content" IS NOT NULL AND char_length(btrim("stories"."text_content")) BETWEEN 1 AND 280 AND "stories"."background_style" IS NOT NULL)),
	CONSTRAINT "stories_expires_after_created_check" CHECK ("stories"."expires_at" > "stories"."created_at")
);
--> statement-breakpoint
CREATE TABLE "story_reactions" (
	"story_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_reactions_story_id_user_id_pk" PRIMARY KEY("story_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "story_views" (
	"story_id" uuid NOT NULL,
	"viewer_id" uuid NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_views_story_id_viewer_id_pk" PRIMARY KEY("story_id","viewer_id")
);
--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "attached_story_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "has_story_snapshot" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "story_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "story_id" uuid;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_reactions" ADD CONSTRAINT "story_reactions_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_reactions" ADD CONSTRAINT "story_reactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_views" ADD CONSTRAINT "story_views_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_views" ADD CONSTRAINT "story_views_viewer_id_users_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_attached_story_id_stories_id_fk" FOREIGN KEY ("attached_story_id") REFERENCES "public"."stories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_byte_size_check" CHECK ("media_assets"."byte_size" > 0 AND (("media_assets"."purpose" IN ('POST_IMAGE', 'STORY_IMAGE') AND "media_assets"."byte_size" <= 4194304) OR ("media_assets"."purpose" = 'AVATAR' AND "media_assets"."byte_size" <= 2097152)));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_single_owner_attach_check" CHECK (NOT ("media_assets"."attached_post_id" IS NOT NULL AND "media_assets"."attached_story_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_attachment_check" CHECK ((("media_assets"."attached_post_id" IS NULL AND "media_assets"."display_order" IS NULL) OR ("media_assets"."attached_post_id" IS NOT NULL AND "media_assets"."purpose" = 'POST_IMAGE' AND "media_assets"."display_order" BETWEEN 0 AND 3)) AND ("media_assets"."attached_story_id" IS NULL OR "media_assets"."purpose" = 'STORY_IMAGE'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_story_snapshot_check" CHECK ("messages"."story_id" IS NULL OR "messages"."has_story_snapshot" = true);--> statement-breakpoint
CREATE UNIQUE INDEX "stories_media_asset_uidx" ON "stories" USING btree ("media_asset_id") WHERE "stories"."media_asset_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "stories_author_expires_created_idx" ON "stories" USING btree ("author_id","expires_at" DESC,"created_at");--> statement-breakpoint
CREATE INDEX "stories_expires_vis_author_idx" ON "stories" USING btree ("expires_at" DESC,"visibility","author_id");--> statement-breakpoint
CREATE INDEX "story_reactions_user_created_idx" ON "story_reactions" USING btree ("user_id","created_at" DESC);--> statement-breakpoint
CREATE INDEX "story_views_viewer_story_idx" ON "story_views" USING btree ("viewer_id","story_id");--> statement-breakpoint
CREATE UNIQUE INDEX "media_assets_story_uidx" ON "media_assets" USING btree ("attached_story_id") WHERE "media_assets"."attached_story_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "messages_story_id_idx" ON "messages" USING btree ("story_id") WHERE "messages"."story_id" IS NOT NULL;
