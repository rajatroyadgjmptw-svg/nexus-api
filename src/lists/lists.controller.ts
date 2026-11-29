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
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { ListsService } from './lists.service';
import {
  AddListMemberDto,
  CreateListDto,
  ReplaceListMembersDto,
  UpdateListDto,
} from './dto/lists.dto';

@ApiTags('lists')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('lists')
export class ListsController {
  constructor(private readonly lists: ListsService) {}

  @Get()
  @ApiOperation({ summary: 'List the current user’s custom and close-friends lists' })
  mine(@GetUser('id') userId: string) {
    return this.lists.listMine(userId);
  }

  @Get('close-friends')
  @ApiOperation({ summary: 'The current user’s close friends list' })
  closeFriends(@GetUser('id') userId: string) {
    return this.lists.getCloseFriends(userId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a custom list or the close friends list' })
  create(@GetUser('id') userId: string, @Body() dto: CreateListDto) {
    return this.lists.create(userId, dto);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One list with every member' })
  get(@GetUser('id') userId: string, @Param('id') listId: string) {
    return this.lists.get(userId, listId);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Rename, describe or flag a list as close friends' })
  update(
    @GetUser('id') userId: string,
    @Param('id') listId: string,
    @Body() dto: UpdateListDto,
  ) {
    return this.lists.update(userId, listId, dto);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a list' })
  remove(@GetUser('id') userId: string, @Param('id') listId: string) {
    return this.lists.remove(userId, listId);
  }

  @Post(':id/members')
  @ApiOperation({ summary: 'Add one person to a list' })
  addMember(
    @GetUser('id') userId: string,
    @Param('id') listId: string,
    @Body() dto: AddListMemberDto,
  ) {
    return this.lists.addMember(userId, listId, dto);
  }

  @Put(':id/members')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Replace every member of a list' })
  replaceMembers(
    @GetUser('id') userId: string,
    @Param('id') listId: string,
    @Body() dto: ReplaceListMembersDto,
  ) {
    return this.lists.replaceMembers(userId, listId, dto);
  }

  @Delete(':id/members/:memberId')
  @ApiOperation({ summary: 'Remove one person from a list' })
  removeMember(
    @GetUser('id') userId: string,
    @Param('id') listId: string,
    @Param('memberId') memberId: string,
  ) {
    return this.lists.removeMember(userId, listId, memberId);
  }
}
