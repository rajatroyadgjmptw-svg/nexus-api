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
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { CommentsService } from './comments.service';
import { CreateCommentDto, UpdateCommentDto } from './dto/comment.dto';
import { CursorQueryDto } from './dto/cursor-query.dto';

@ApiTags('posts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('posts')
export class PostCommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get(':id/comments')
  @ApiOperation({ summary: 'List comment threads, oldest first' })
  list(
    @GetUser('id') userId: string,
    @Param('id') id: string,
    @Query() query: CursorQueryDto,
  ) {
    return this.comments.list(id, userId, query);
  }

  @Post(':id/comments')
  @ApiOperation({ summary: 'Comment on a post, or reply to a top-level comment' })
  create(
    @GetUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: CreateCommentDto,
  ) {
    return this.comments.create(userId, id, dto);
  }
}

@ApiTags('posts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Patch(':id')
  @ApiOperation({ summary: 'Edit your comment within 15 minutes' })
  update(@GetUser('id') userId: string, @Param('id') id: string, @Body() dto: UpdateCommentDto) {
    return this.comments.update(userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete your comment, or any comment on your post' })
  remove(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.comments.remove(userId, id);
  }

  @Post(':id/like')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Like a comment (idempotent)' })
  like(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.comments.like(userId, id);
  }

  @Delete(':id/like')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unlike a comment (idempotent)' })
  unlike(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.comments.unlike(userId, id);
  }
}
