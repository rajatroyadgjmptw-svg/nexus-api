-- Likes are polymorphic: targetId points at a post, story or comment depending
-- on targetType. The original schema put two foreign keys on targetId (posts
-- and comments), which made every like fail one of them. Drop both; cascade
-- cleanup is handled transactionally by the posts/comments services.
ALTER TABLE "likes" DROP CONSTRAINT "like_post_fk";
ALTER TABLE "likes" DROP CONSTRAINT "like_comment_fk";
