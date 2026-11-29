import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PostsService } from './posts.service';
import { CommentsService } from './comments.service';
import { PostAccessService } from './post-access.service';
import { PostsController } from './posts.controller';
import { CommentsController, PostCommentsController } from './comments.controller';
import { FeedController } from './feed.controller';
import { ProfilePostsController } from './profile-posts.controller';

@Module({
  imports: [MediaModule, NotificationsModule],
  controllers: [
    PostsController,
    PostCommentsController,
    CommentsController,
    FeedController,
    ProfilePostsController,
  ],
  providers: [PostsService, CommentsService, PostAccessService],
  exports: [PostsService, PostAccessService],
})
export class PostsModule {}
