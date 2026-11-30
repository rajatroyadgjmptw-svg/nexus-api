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
import { OptionalJwtAuthGuard } from '../auth/guards/optional-jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { DeleteAccountDto } from './dto/delete-account.dto';
import { PaginationDto } from './dto/pagination.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { CreateReportDto } from './dto/create-report.dto';

@ApiTags('users')
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  // ── Discovery ─────────────────────────────────────────────────────────────

  @Get('search')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Search people by username or display name' })
  search(@GetUser('id') viewerId: string | undefined, @Query() query: SearchUsersDto) {
    return this.users.searchUsers(query.q, viewerId, query.limit);
  }

  // ── Own account ───────────────────────────────────────────────────────────

  @Get('suggested')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'People to follow, excluding self, blocks and existing follows' })
  suggested(@GetUser('id') viewerId: string | undefined, @Query('limit') limit?: string) {
    return this.users.suggestedUsers(viewerId, limit);
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Full private view of the current account' })
  me(@GetUser('id') userId: string) {
    return this.users.getMe(userId);
  }

  @Get('me/blocks')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List accounts blocked by the current user' })
  listBlocked(@GetUser('id') userId: string) {
    return this.users.listBlocked(userId);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update own profile' })
  updateProfile(@GetUser('id') userId: string, @Body() dto: UpdateProfileDto) {
    return this.users.updateProfile(userId, dto);
  }

  @Patch('me/settings')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update profile mode, language, theme and privacy' })
  updateSettings(@GetUser('id') userId: string, @Body() dto: UpdateSettingsDto) {
    return this.users.updateSettings(userId, dto);
  }

  @Get('me/export')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export account data as JSON' })
  exportAccount(@GetUser('id') userId: string) {
    return this.users.exportAccount(userId);
  }

  @Get('me/sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List active devices' })
  listSessions(@GetUser('id') userId: string) {
    return this.users.listSessions(userId);
  }

  @Delete('me/sessions/:id')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke one device session' })
  revokeSession(@GetUser('id') userId: string, @Param('id') sessionId: string) {
    return this.users.revokeSession(userId, sessionId);
  }

  @Get('me/friend-requests')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Incoming and outgoing friend requests' })
  friendRequests(@GetUser('id') userId: string) {
    return this.users.getFriendRequests(userId);
  }

  @Delete('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Permanently delete own account' })
  deleteAccount(@GetUser('id') userId: string, @Body() dto: DeleteAccountDto) {
    return this.users.deleteAccount(userId, dto);
  }

  // ── Friend requests ───────────────────────────────────────────────────────

  @Patch('friend-requests/:id/accept')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept an incoming friend request' })
  acceptRequest(@GetUser('id') userId: string, @Param('id') requestId: string) {
    return this.users.acceptFriendRequest(userId, requestId);
  }

  @Patch('friend-requests/:id/reject')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject an incoming friend request' })
  rejectRequest(@GetUser('id') userId: string, @Param('id') requestId: string) {
    return this.users.rejectFriendRequest(userId, requestId);
  }

  // ── Public profiles ───────────────────────────────────────────────────────

  @Get(':username')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Privacy-aware public profile' })
  profile(@Param('username') username: string, @GetUser('id') viewerId: string | undefined) {
    return this.users.getProfile(username, viewerId);
  }

  @Get(':username/followers')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Followers list' })
  followers(
    @Param('username') username: string,
    @GetUser('id') viewerId: string | undefined,
    @Query() pagination: PaginationDto,
  ) {
    return this.users.listFollowers(username, viewerId, pagination);
  }

  @Get(':username/following')
  @UseGuards(OptionalJwtAuthGuard)
  @ApiOperation({ summary: 'Following list' })
  following(
    @Param('username') username: string,
    @GetUser('id') viewerId: string | undefined,
    @Query() pagination: PaginationDto,
  ) {
    return this.users.listFollowing(username, viewerId, pagination);
  }

  // ── Graph mutations ───────────────────────────────────────────────────────

  @Post(':username/follow')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Follow a user, or request approval for a private profile' })
  follow(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.follow(userId, username);
  }

  @Delete(':username/follow')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unfollow a user' })
  unfollow(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.unfollow(userId, username);
  }

  @Post(':username/friend-request')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Send a friend request' })
  sendFriendRequest(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.sendFriendRequest(userId, username);
  }

  @Delete(':username/friend')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a friend (mutual follow)' })
  removeFriend(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.removeFriend(userId, username);
  }

  @Post(':username/block')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Block a user and sever all graph edges' })
  block(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.blockUser(userId, username);
  }

  @Delete(':username/block')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Unblock a user' })
  unblock(@GetUser('id') userId: string, @Param('username') username: string) {
    return this.users.unblockUser(userId, username);
  }

  @Post(':username/report')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Report an account to the moderation team' })
  report(
    @GetUser('id') userId: string,
    @Param('username') username: string,
    @Body() dto: CreateReportDto,
  ) {
    return this.users.reportUser(userId, username, dto);
  }
}
