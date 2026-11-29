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
import { CreatePostDto } from '../posts/dto/create-post.dto';
import { CursorQueryDto } from '../posts/dto/cursor-query.dto';
import { GroupsService } from './groups.service';
import {
  CreateGroupDto,
  CreateGroupEventDto,
  GroupListQueryDto,
  GroupMessagesQueryDto,
  ResolveJoinRequestDto,
  RsvpDto,
  SendGroupMessageDto,
  UpdateGroupDto,
  UpdateMemberRoleDto,
} from './dto/groups.dto';

@ApiTags('groups')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @ApiOperation({ summary: 'Discover, join or manage communities' })
  list(@GetUser('id') userId: string, @Query() query: GroupListQueryDto) {
    return this.groups.list(userId, query);
  }

  @Post()
  @ApiOperation({ summary: 'Create a community and its group chat' })
  create(@GetUser('id') userId: string, @Body() dto: CreateGroupDto) {
    return this.groups.create(userId, dto);
  }

  @Get(':slug')
  @ApiOperation({ summary: 'Community detail with the viewer’s membership state' })
  get(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.get(slug, userId);
  }

  @Patch(':slug')
  @ApiOperation({ summary: 'Update community settings' })
  update(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Body() dto: UpdateGroupDto,
  ) {
    return this.groups.update(userId, slug, dto);
  }

  @Delete(':slug')
  @ApiOperation({ summary: 'Delete a community (owner only)' })
  remove(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.remove(userId, slug);
  }

  @Post(':slug/join')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Join a public group or request access to a private one' })
  join(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.join(userId, slug);
  }

  @Delete(':slug/leave')
  @ApiOperation({ summary: 'Leave a community' })
  leave(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.leave(userId, slug);
  }

  @Get(':slug/members')
  @ApiOperation({ summary: 'Member directory (members only)' })
  members(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.groups.members(userId, slug, Number(limit) || 50, Number(offset) || 0);
  }

  @Get(':slug/requests')
  @ApiOperation({ summary: 'Pending join requests (moderators and above)' })
  requests(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.requests(userId, slug);
  }

  @Patch(':slug/requests/:requestId')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve or reject a join request' })
  resolveRequest(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Param('requestId') requestId: string,
    @Body() dto: ResolveJoinRequestDto,
  ) {
    return this.groups.resolveRequest(userId, slug, requestId, dto);
  }

  @Patch(':slug/members/:memberId')
  @ApiOperation({ summary: 'Promote or demote a member' })
  updateRole(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Param('memberId') memberId: string,
    @Body() dto: UpdateMemberRoleDto,
  ) {
    return this.groups.updateMemberRole(userId, slug, memberId, dto);
  }

  @Delete(':slug/members/:memberId')
  @ApiOperation({ summary: 'Remove a member' })
  kick(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Param('memberId') memberId: string,
  ) {
    return this.groups.kick(userId, slug, memberId);
  }

  @Get(':slug/posts')
  @ApiOperation({ summary: 'Community feed (members only)' })
  posts(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Query() query: CursorQueryDto,
  ) {
    return this.groups.posts(userId, slug, query);
  }

  @Post(':slug/posts')
  @ApiOperation({ summary: 'Post inside a community (members only)' })
  createPost(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Body() dto: CreatePostDto,
  ) {
    return this.groups.createPost(userId, slug, dto);
  }

  @Get(':slug/messages')
  @ApiOperation({ summary: 'Poll group chat messages' })
  messages(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Query() query: GroupMessagesQueryDto,
  ) {
    return this.groups.messages(userId, slug, query);
  }

  @Post(':slug/messages')
  @ApiOperation({ summary: 'Send a group chat message' })
  sendMessage(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Body() dto: SendGroupMessageDto,
  ) {
    return this.groups.sendMessage(userId, slug, dto);
  }

  @Get(':slug/events')
  @ApiOperation({ summary: 'Upcoming and past community events' })
  events(@GetUser('id') userId: string, @Param('slug') slug: string) {
    return this.groups.events(userId, slug);
  }

  @Post(':slug/events')
  @ApiOperation({ summary: 'Create a community event (moderators and above)' })
  createEvent(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Body() dto: CreateGroupEventDto,
  ) {
    return this.groups.createEvent(userId, slug, dto);
  }

  @Patch(':slug/events/:eventId/rsvp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'RSVP to a community event' })
  rsvp(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Param('eventId') eventId: string,
    @Body() dto: RsvpDto,
  ) {
    return this.groups.rsvp(userId, slug, eventId, dto);
  }

  @Delete(':slug/events/:eventId')
  @ApiOperation({ summary: 'Delete a community event' })
  deleteEvent(
    @GetUser('id') userId: string,
    @Param('slug') slug: string,
    @Param('eventId') eventId: string,
  ) {
    return this.groups.deleteEvent(userId, slug, eventId);
  }
}
