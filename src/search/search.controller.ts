import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { SearchService } from './search.service';
import { SearchQueryDto, TagFeedQueryDto } from './dto/search-query.dto';

@ApiTags('search')
@Controller('search')
@UseGuards(OptionalJwtAuthGuard)
export class SearchController {
  constructor(private readonly search: SearchService) {}

  @Get()
  @ApiOperation({ summary: 'Unified search across people, posts, hashtags and groups' })
  query(@GetUser('id') viewerId: string | undefined, @Query() dto: SearchQueryDto) {
    return this.search.search(viewerId, dto);
  }

  @Get('suggestions')
  @ApiOperation({ summary: 'Typeahead suggestions and recent searches' })
  suggestions(@GetUser('id') viewerId: string | undefined, @Query('q') q?: string) {
    return this.search.suggestions(viewerId, q);
  }

  @Get('trending')
  @ApiOperation({ summary: 'Trending hashtags, searches and the viewer’s recent queries' })
  trending(@GetUser('id') viewerId: string | undefined) {
    return this.search.trending(viewerId);
  }
}

@ApiTags('search')
@Controller('tags')
@UseGuards(OptionalJwtAuthGuard)
export class TagsController {
  constructor(private readonly search: SearchService) {}

  @Get(':tag')
  @ApiOperation({ summary: 'Public posts carrying a hashtag' })
  tag(
    @Param('tag') tag: string,
    @GetUser('id') viewerId: string | undefined,
    @Query() query: TagFeedQueryDto,
  ) {
    return this.search.tagFeed(tag, viewerId, query);
  }
}
