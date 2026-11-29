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
import { PostsService } from './posts.service';
import { CreatePostDto } from './dto/create-post.dto';
import { UpdatePostDto } from './dto/update-post.dto';
import { SavePostDto } from './dto/save-post.dto';

@ApiTags('posts')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('posts')
export class PostsController {
  constructor(private readonly posts: PostsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a text, photo or video post; draft or schedule it' })
  create(@GetUser('id') userId: string, @Body() dto: CreatePostDto) {
    return this.posts.create(userId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Post detail with viewer state' })
  get(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.get(id, userId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a post you own' })
  update(@GetUser('id') userId: string, @Param('id') id: string, @Body() dto: UpdatePostDto) {
    return this.posts.update(userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a post you own' })
  remove(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.remove(userId, id);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish a draft or scheduled post immediately' })
  publish(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.publish(userId, id);
  }

  @Post(':id/repost')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Repost a public post (idempotent)' })
  repost(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.repost(userId, id);
  }

  @Delete(':id/repost')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove your repost' })
  unrepost(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.unrepost(userId, id);
  }

  @Post(':id/like')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Like a post (idempotent)' })
  like(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.like(userId, id);
  }

  @Delete(':id/like')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unlike a post (idempotent)' })
  unlike(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.unlike(userId, id);
  }

  @Post(':id/save')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Save a post, optionally into a collection' })
  save(
    @GetUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: SavePostDto,
  ) {
    return this.posts.save(userId, id, dto.collectionId);
  }

  @Delete(':id/save')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a saved post' })
  unsave(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.unsave(userId, id);
  }

  @Post(':id/share')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record a share and return the new count' })
  share(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.posts.share(userId, id);
  }
}
