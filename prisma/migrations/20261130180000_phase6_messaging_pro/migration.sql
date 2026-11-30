-- Phase 6: production direct messaging.
-- Adds attachment metadata, idempotency keys, per-member inbox state and
-- backfills unread counts from the existing message history.

ALTER TABLE "conversation_members" ADD COLUMN "unreadCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "conversation_members" ADD COLUMN "isMuted" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "conversation_members" ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "conversation_members_userId_isArchived_idx" ON "conversation_members"("userId", "isArchived");

ALTER TABLE "messages" ADD COLUMN "mediaType" VARCHAR(100);
ALTER TABLE "messages" ADD COLUMN "fileName" VARCHAR(255);
ALTER TABLE "messages" ADD COLUMN "fileSize" INTEGER;
ALTER TABLE "messages" ADD COLUMN "durationSeconds" INTEGER;
ALTER TABLE "messages" ADD COLUMN "clientKey" VARCHAR(64);
CREATE UNIQUE INDEX "messages_conversationId_senderId_clientKey_key"
  ON "messages"("conversationId", "senderId", "clientKey");
CREATE INDEX "messages_senderId_idx" ON "messages"("senderId");

UPDATE "conversation_members" cm
SET "unreadCount" = COALESCE((
  SELECT COUNT(*)::int
  FROM "messages" m
  WHERE m."conversationId" = cm."conversationId"
    AND m."senderId" <> cm."userId"
    AND m."isDeleted" = false
    AND (cm."lastReadAt" IS NULL OR m."createdAt" > cm."lastReadAt")
), 0);
