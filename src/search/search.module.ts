import { Module } from '@nestjs/common';
import { PostsModule } from '../posts/posts.module';
import { UsersModule } from '../users/users.module';
import { SearchController, TagsController } from './search.controller';
import { SearchService } from './search.service';

@Module({
  imports: [PostsModule, UsersModule],
  controllers: [SearchController, TagsController],
  providers: [SearchService],
  exports: [SearchService],
})
export class SearchModule {}
