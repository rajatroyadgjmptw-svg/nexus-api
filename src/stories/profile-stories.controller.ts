import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { StoriesService } from './stories.service';

@ApiTags('stories')
@Controller('users')
export class ProfileStoriesController {
  constructor(private readonly stories: StoriesService) {}

  @Get(':username/stories')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Active stories for a profile' })
  listStories(@Param('username') username: string, @GetUser('id') viewerId: string | undefined) {
    return this.stories.userStories(username, viewerId);
  }

  @Get(':username/highlights')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Public story highlights for a profile' })
  highlights(@Param('username') username: string, @GetUser('id') viewerId: string | undefined) {
    return this.stories.listHighlights(username, viewerId);
  }
}
