-- Phase 5: direct conversations.
-- `directKey` is a sorted "userId:userId" pair so a DM can only exist once.
ALTER TABLE "conversations" ADD COLUMN "directKey" TEXT;
ALTER TABLE "conversations" ADD COLUMN "lastMessageAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "conversations_directKey_key" ON "conversations"("directKey");
CREATE INDEX "conversations_lastMessageAt_idx" ON "conversations"("lastMessageAt");
