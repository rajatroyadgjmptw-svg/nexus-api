import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { PostsService } from './posts.service';
import { ProfilePostsQueryDto } from './dto/cursor-query.dto';

@ApiTags('posts')
@Controller('users')
export class ProfilePostsController {
  constructor(private readonly posts: PostsService) {}

  @Get(':username/posts')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Profile posts, or your own drafts and saved posts' })
  profilePosts(
    @Param('username') username: string,
    @GetUser('id') viewerId: string | undefined,
    @Query() query: ProfilePostsQueryDto,
  ) {
    return this.posts.profilePosts(username, viewerId, query);
  }
}
