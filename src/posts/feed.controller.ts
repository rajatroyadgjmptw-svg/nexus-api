import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { PostsService } from './posts.service';
import { CursorQueryDto } from './dto/cursor-query.dto';

@ApiTags('feed')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('feed')
export class FeedController {
  constructor(private readonly posts: PostsService) {}

  @Get('home')
  @ApiOperation({ summary: 'Posts from people you follow plus your own, newest first' })
  home(@GetUser('id') userId: string, @Query() query: CursorQueryDto) {
    return this.posts.homeFeed(userId, query);
  }

  @Get('explore')
  @ApiOperation({ summary: 'Public posts ranked by recency' })
  explore(@GetUser('id') userId: string, @Query() query: CursorQueryDto) {
    return this.posts.exploreFeed(userId, query);
  }
}
