-- Phase 2: posts, feeds, stories, notifications
-- AlterTable
ALTER TABLE "comments" ADD COLUMN     "deletedAt" TIMESTAMP(3),
ADD COLUMN     "editedAt" TIMESTAMP(3),
ADD COLUMN     "isDeleted" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "editedAt" TIMESTAMP(3),
ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "repostCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "repostOfId" TEXT;

-- Existing rows predate publishedAt; treat them as published at creation time.
UPDATE "posts"
SET "publishedAt" = "createdAt"
WHERE "publishedAt" IS NULL
  AND "isDraft" = false
  AND "isScheduled" = false;

-- CreateIndex
CREATE INDEX "notifications_userId_createdAt_idx" ON "notifications"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "posts_publishedAt_idx" ON "posts"("publishedAt");

-- CreateIndex
CREATE INDEX "posts_visibility_isDraft_publishedAt_idx" ON "posts"("visibility", "isDraft", "publishedAt");

-- CreateIndex
CREATE INDEX "posts_authorId_isDraft_publishedAt_idx" ON "posts"("authorId", "isDraft", "publishedAt");

-- CreateIndex
CREATE INDEX "posts_authorId_isStory_storyExpiresAt_idx" ON "posts"("authorId", "isStory", "storyExpiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "posts_authorId_repostOfId_key" ON "posts"("authorId", "repostOfId");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_repostOfId_fkey" FOREIGN KEY ("repostOfId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
