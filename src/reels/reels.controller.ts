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
import { ReelsService } from './reels.service';
import {
  CreateReelDto,
  RecordReelViewDto,
  ReelFeedQueryDto,
  ReelMineQueryDto,
  UpdateReelDto,
} from './dto/reel.dto';

@ApiTags('reels')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('reels')
export class ReelsController {
  constructor(private readonly reels: ReelsService) {}

  @Post()
  @ApiOperation({ summary: 'Create a reel, draft or publish it into the transcode queue' })
  create(@GetUser('id') userId: string, @Body() dto: CreateReelDto) {
    return this.reels.create(userId, dto);
  }

  @Get('feed')
  @ApiOperation({ summary: 'Vertical reel feed, newest first, filtered by visibility and blocks' })
  feed(@GetUser('id') userId: string, @Query() query: ReelFeedQueryDto) {
    return this.reels.feed(userId, query);
  }

  @Get('mine')
  @ApiOperation({ summary: 'Your reel drafts, processing jobs, ready reels or failures' })
  mine(@GetUser('id') userId: string, @Query() query: ReelMineQueryDto) {
    return this.reels.mine(userId, query);
  }

  @Get('music')
  @ApiOperation({ summary: 'Licensed music catalogue available for reel soundtracks' })
  music(@Query('q') q?: string) {
    return this.reels.music(q);
  }

  @Get('audio/:key')
  @ApiOperation({ summary: 'Audio page: reels using a licensed track or an original reel audio' })
  audio(@GetUser('id') userId: string, @Param('key') key: string) {
    return this.reels.audio(key, userId);
  }

  @Get('user/:username')
  @ApiOperation({ summary: 'A profile’s published reels, visibility aware' })
  profile(
    @GetUser('id') userId: string,
    @Param('username') username: string,
    @Query() query: ReelFeedQueryDto,
  ) {
    return this.reels.profileReels(username, userId, query);
  }

  @Get(':id/status')
  @ApiOperation({ summary: 'Transcode status for a reel you own' })
  status(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.reels.status(userId, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Reel detail with viewer state' })
  get(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.reels.get(id, userId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Edit a reel draft before publishing' })
  update(@GetUser('id') userId: string, @Param('id') id: string, @Body() dto: UpdateReelDto) {
    return this.reels.update(userId, id, dto);
  }

  @Post(':id/publish')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Publish a reel draft and enqueue transcoding' })
  publish(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.reels.publish(userId, id);
  }

  @Post(':id/view')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Record watch time and a 24-hour unique view' })
  view(
    @GetUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: RecordReelViewDto,
  ) {
    return this.reels.recordView(userId, id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete a reel you own' })
  remove(@GetUser('id') userId: string, @Param('id') id: string) {
    return this.reels.remove(userId, id);
  }
}
