import {
  BadRequestException,
  Body,
  Controller,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { memoryStorage } from 'multer';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MediaService } from './media.service';
import { PresignUploadDto } from './dto/presign-upload.dto';

const storage = memoryStorage();

const upload = (maxBytes: number) =>
  FileInterceptor('file', {
    storage,
    limits: { fileSize: maxBytes, files: 1 },
  });

function safeFolder(folder: string | undefined, fallback: string): string {
  if (!folder) return fallback;
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(folder)) {
    throw new BadRequestException('Invalid upload folder.');
  }
  return folder;
}

@ApiTags('media')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('media')
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @Post('image')
  @ApiOperation({ summary: 'Upload and optimize an image (max 20 MB)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload(20 * 1024 * 1024))
  async uploadImage(
    @UploadedFile() file: Express.Multer.File,
    @Query('folder') folder?: string,
  ) {
    if (!file) throw new BadRequestException('No file uploaded.');
    this.media.validateImageFile(file);
    const url = await this.media.uploadImage(file.buffer, safeFolder(folder, 'images'));
    return { url };
  }

  @Post('video')
  @ApiOperation({ summary: 'Upload a video (max 1000 MB)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload(1000 * 1024 * 1024))
  async uploadVideo(
    @UploadedFile() file: Express.Multer.File,
    @Query('folder') folder?: string,
  ) {
    if (!file) throw new BadRequestException('No file uploaded.');
    this.media.validateVideoFile(file);
    const url = await this.media.uploadVideo(file.buffer, safeFolder(folder, 'videos'), file.mimetype);
    return { url };
  }

  @Post('audio')
  @ApiOperation({ summary: 'Upload audio or a voice note (max 50 MB)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(upload(50 * 1024 * 1024))
  async uploadAudio(
    @UploadedFile() file: Express.Multer.File,
    @Query('folder') folder?: string,
  ) {
    if (!file) throw new BadRequestException('No file uploaded.');
    this.media.validateAudioFile(file);
    const url = await this.media.uploadAudio(
      file.buffer,
      safeFolder(folder, 'audio'),
      file.mimetype,
    );
    return { url };
  }

  @Post('presign')
  @ApiOperation({ summary: 'Get a short-lived presigned upload URL for large media' })
  async presign(@Body() dto: PresignUploadDto) {
    return this.media.getPresignedUploadUrl(dto.folder, dto.contentType);
  }
}
