import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PostsModule } from '../posts/posts.module';
import { StoriesService } from './stories.service';
import { StoriesController } from './stories.controller';
import { ProfileStoriesController } from './profile-stories.controller';

@Module({
  imports: [MediaModule, NotificationsModule, PostsModule],
  controllers: [StoriesController, ProfileStoriesController],
  providers: [StoriesService],
})
export class StoriesModule {}
