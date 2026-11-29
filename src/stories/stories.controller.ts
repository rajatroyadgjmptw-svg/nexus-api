import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { StoriesService } from './stories.service';
import { CreateStoryDto } from './dto/create-story.dto';
import { CreateHighlightDto, UpdateHighlightDto } from './dto/highlight.dto';

@ApiTags('stories')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('stories')
export class StoriesController {
  constructor(private readonly stories: StoriesService) {}

  @Post()
  @ApiOperation({ summary: 'Create a story that expires in 24 hours' })
  create(@GetUser('id') userId: string, @Body() dto: CreateStoryDto) {
    return this.stories.create(userId, dto);
  }

  @Get('rail')
  @ApiOperation({ summary: 'Story rail for followed accounts and yourself' })
  rail(@GetUser('id') userId: string) {
    return this.stories.rail(userId);
  }

  @Post('highlights')
  @ApiOperation({ summary: 'Create a highlight from your own stories' })
  createHighlight(@GetUser('id') userId: string, @Body() dto: CreateHighlightDto) {
    return this.stories.createHighlight(userId, dto);
  }

  @Patch('highlights/:id')
  @ApiOperation({ summary: 'Edit a highlight you own' })
  updateHighlight(
    @GetUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateHighlightDto,
  ) {
    return this.stories.updateHighlight(userId, id, dto);
  }

  @Delete('highlights/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a highlight you own' })
  deleteHighlight(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.stories.deleteHighlight(userId, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Story detail with viewer state' })
  get(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.stories.get(id, userId);
  }

  @Post(':id/view')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a story as viewed' })
  view(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.stories.recordView(userId, id);
  }

  @Post(':id/react')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'React to a story (idempotent)' })
  react(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.stories.react(userId, id);
  }

  @Delete(':id/react')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove your story reaction' })
  unreact(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.stories.unreact(userId, id);
  }
}
