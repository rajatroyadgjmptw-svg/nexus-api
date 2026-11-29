import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { PostsModule } from '../posts/posts.module';
import { ReelsController } from './reels.controller';
import { ReelsService } from './reels.service';
import { ReelRenderService } from './reel-render.service';
import { ReelsProcessor } from './reels.processor';

@Module({
  imports: [MediaModule, PostsModule],
  controllers: [ReelsController],
  providers: [ReelsService, ReelRenderService, ReelsProcessor],
  exports: [ReelsService],
})
export class ReelsModule {}
