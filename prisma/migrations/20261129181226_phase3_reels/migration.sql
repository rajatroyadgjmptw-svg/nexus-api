-- CreateEnum
CREATE TYPE "MediaProcessingStatus" AS ENUM ('NONE', 'QUEUED', 'PROCESSING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "MediaJobStatus" AS ENUM ('QUEUED', 'PROCESSING', 'DONE', 'FAILED');

-- AlterTable
ALTER TABLE "posts" ADD COLUMN     "audioArtist" VARCHAR(255),
ADD COLUMN     "audioTitle" VARCHAR(255),
ADD COLUMN     "editSpec" JSONB,
ADD COLUMN     "hlsUrl" TEXT,
ADD COLUMN     "processingError" TEXT,
ADD COLUMN     "processingStatus" "MediaProcessingStatus" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "remixOfId" TEXT,
ADD COLUMN     "watchTimeMs" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "reel_views" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "userId" TEXT,
    "watchMs" INTEGER NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reel_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_jobs" (
    "id" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "kind" VARCHAR(40) NOT NULL DEFAULT 'REEL_RENDER',
    "status" "MediaJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "error" TEXT,
    "runAfter" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "media_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "reel_views_postId_createdAt_idx" ON "reel_views"("postId", "createdAt");

-- CreateIndex
CREATE INDEX "reel_views_userId_createdAt_idx" ON "reel_views"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "media_jobs_status_runAfter_idx" ON "media_jobs"("status", "runAfter");

-- CreateIndex
CREATE INDEX "media_jobs_postId_idx" ON "media_jobs"("postId");

-- CreateIndex
CREATE INDEX "posts_type_processingStatus_publishedAt_idx" ON "posts"("type", "processingStatus", "publishedAt");

-- CreateIndex
CREATE INDEX "posts_musicId_idx" ON "posts"("musicId");

-- CreateIndex
CREATE INDEX "posts_remixOfId_idx" ON "posts"("remixOfId");

-- AddForeignKey
ALTER TABLE "posts" ADD CONSTRAINT "posts_remixOfId_fkey" FOREIGN KEY ("remixOfId") REFERENCES "posts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reel_views" ADD CONSTRAINT "reel_views_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reel_views" ADD CONSTRAINT "reel_views_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_jobs" ADD CONSTRAINT "media_jobs_postId_fkey" FOREIGN KEY ("postId") REFERENCES "posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
