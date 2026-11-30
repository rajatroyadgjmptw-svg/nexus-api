import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Sse,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { MessagesService } from './messages.service';
import {
  ConversationListQueryDto,
  ConversationMessagesQueryDto,
  ConversationSettingsDto,
  CreateConversationDto,
  EditDirectMessageDto,
  MessageReactionDto,
  SendDirectMessageDto,
  TypingDto,
} from './dto/messages.dto';

@ApiTags('messages')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('conversations')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  // Static routes must be declared before `:id` for reliable matching.
  @Get('unread-count')
  @ApiOperation({ summary: 'Total unread direct messages for the badge' })
  unreadCount(@GetUser('id') userId: string) {
    return this.messages.unreadCount(userId);
  }

  @Sse('stream')
  @ApiOperation({
    summary:
      'Authenticated server-sent events for messages, receipts, typing and unread totals',
  })
  stream(@GetUser('id') userId: string): Observable<MessageEvent> {
    return this.messages.stream(userId);
  }

  @Get()
  @ApiOperation({ summary: 'List the current user’s direct conversations' })
  list(@GetUser('id') userId: string, @Query() query: ConversationListQueryDto) {
    return this.messages.list(userId, query);
  }

  @Post()
  @Throttle({ default: { ttl: 60000, limit: 30 } })
  @ApiOperation({ summary: 'Start or reopen a direct conversation' })
  start(@GetUser('id') userId: string, @Body() dto: CreateConversationDto) {
    return this.messages.start(userId, dto);
  }

  @Get(':id/messages')
  @ApiOperation({
    summary: 'Read direct messages, newest page or newer than a cursor',
  })
  listMessages(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ConversationMessagesQueryDto,
  ) {
    return this.messages.messages(userId, id, query);
  }

  @Post(':id/messages')
  @Throttle({ default: { ttl: 60000, limit: 40 } })
  @ApiOperation({ summary: 'Send a direct message' })
  send(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendDirectMessageDto,
  ) {
    return this.messages.send(userId, id, dto);
  }

  @Patch(':id/messages/:messageId')
  @Throttle({ default: { ttl: 60000, limit: 40 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Edit one of your text messages' })
  edit(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: EditDirectMessageDto,
  ) {
    return this.messages.edit(userId, id, messageId, dto);
  }

  @Delete(':id/messages/:messageId')
  @Throttle({ default: { ttl: 60000, limit: 40 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Soft-delete one of your messages' })
  remove(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ) {
    return this.messages.remove(userId, id, messageId);
  }

  @Post(':id/messages/:messageId/reactions')
  @Throttle({ default: { ttl: 60000, limit: 90 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle an emoji reaction on a message' })
  react(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
    @Body() dto: MessageReactionDto,
  ) {
    return this.messages.react(userId, id, messageId, dto);
  }

  @Post(':id/typing')
  @Throttle({ default: { ttl: 60000, limit: 120 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Broadcast a typing indicator to the other member' })
  typing(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TypingDto,
  ) {
    return this.messages.typing(userId, id, dto);
  }

  @Patch(':id/settings')
  @Throttle({ default: { ttl: 60000, limit: 30 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mute or archive a conversation for yourself' })
  settings(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConversationSettingsDto,
  ) {
    return this.messages.updateSettings(userId, id, dto);
  }

  @Post(':id/read')
  @Throttle({ default: { ttl: 60000, limit: 120 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark a direct conversation as read' })
  read(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.messages.read(userId, id);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Direct conversation detail' })
  get(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.messages.get(userId, id);
  }
}
