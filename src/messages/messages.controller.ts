import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { MessagesService } from './messages.service';
import {
  ConversationMessagesQueryDto,
  CreateConversationDto,
  SendDirectMessageDto,
} from './dto/messages.dto';

@ApiTags('messages')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('conversations')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get()
  @ApiOperation({ summary: 'List the current user’s direct conversations' })
  list(@GetUser('id') userId: string) {
    return this.messages.list(userId);
  }

  @Post()
  @ApiOperation({ summary: 'Start or reopen a direct conversation' })
  start(@GetUser('id') userId: string, @Body() dto: CreateConversationDto) {
    return this.messages.start(userId, dto);
  }

  @Get(':id/messages')
  @ApiOperation({ summary: 'Read direct messages, newest page or newer than a cursor' })
  listMessages(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ConversationMessagesQueryDto,
  ) {
    return this.messages.messages(userId, id, query);
  }

  @Post(':id/messages')
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  @ApiOperation({ summary: 'Send a direct message' })
  send(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendDirectMessageDto,
  ) {
    return this.messages.send(userId, id, dto);
  }

  @Post(':id/read')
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
