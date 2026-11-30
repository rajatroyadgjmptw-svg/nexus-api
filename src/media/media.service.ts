import {
  BadRequestException,
  Injectable,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { S3Client, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { del, put } from '@vercel/blob';
import * as sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';

const VIDEO_TYPES: Record<string, { ext: string; contentType: string }> = {
  'video/mp4': { ext: 'mp4', contentType: 'video/mp4' },
  'video/quicktime': { ext: 'mov', contentType: 'video/quicktime' },
  'video/x-msvideo': { ext: 'avi', contentType: 'video/x-msvideo' },
  'video/webm': { ext: 'webm', contentType: 'video/webm' },
};

const AUDIO_TYPES: Record<string, { ext: string; contentType: string }> = {
  'audio/webm': { ext: 'webm', contentType: 'audio/webm' },
  'audio/ogg': { ext: 'ogg', contentType: 'audio/ogg' },
  'audio/mp4': { ext: 'm4a', contentType: 'audio/mp4' },
  'audio/mpeg': { ext: 'mp3', contentType: 'audio/mpeg' },
};

@Injectable()
export class MediaService {
  private s3: S3Client;
  private bucket: string;
  private cdnBase: string;
  private blobToken?: string;
  private useBlob: boolean;

  constructor(private config: ConfigService) {
    this.s3 = new S3Client({
      region: config.get('S3_REGION', 'us-east-1'),
      endpoint: config.get('S3_ENDPOINT'),
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY', 'placeholder'),
        secretAccessKey: config.get('S3_SECRET_KEY', 'placeholder'),
      },
      forcePathStyle: true,
    });
    this.bucket = config.get('S3_BUCKET', 'nexus-media');
    this.blobToken = config.get<string>('BLOB_READ_WRITE_TOKEN');
    this.useBlob = Boolean(this.blobToken);
    this.cdnBase = config
      .get('CDN_BASE_URL', this.useBlob ? '' : 'http://localhost:3001/uploads')
      .replace(/\/+$/, '');
  }

  /**
   * Writes an object to Vercel Blob when BLOB_READ_WRITE_TOKEN is present
   * (production), otherwise to the S3-compatible store used locally.
   */
  private async storeObject(
    key: string,
    body: Buffer,
    contentType: string,
    cacheControl = 'public, max-age=31536000',
  ): Promise<string> {
    if (this.useBlob) {
      const result = await put(key, body, {
        access: 'public',
        token: this.blobToken,
        contentType,
        addRandomSuffix: false,
        allowOverwrite: true,
        cacheControlMaxAge: 31536000,
      });
      return result.url;
    }

    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        CacheControl: cacheControl,
      }),
    );
    return `${this.cdnBase}/${key}`;
  }

  async uploadImage(
    buffer: Buffer,
    folder: string,
    options: { width?: number; height?: number; quality?: number } = {},
  ): Promise<string> {
    const { width, height, quality = 85 } = options;

    let processedBuffer = sharp(buffer).jpeg({ quality });
    if (width || height) {
      processedBuffer = processedBuffer.resize(width, height, { fit: 'cover', withoutEnlargement: true });
    }
    let finalBuffer: Buffer;
    try {
      finalBuffer = await processedBuffer.toBuffer();
    } catch {
      throw new BadRequestException('This file could not be processed as an image.');
    }

    return this.storeObject(`${folder}/${uuidv4()}.jpg`, finalBuffer, 'image/jpeg');
  }

  async uploadVideo(buffer: Buffer, folder: string, originalMimeType: string): Promise<string> {
    const type = VIDEO_TYPES[originalMimeType] ?? VIDEO_TYPES['video/mp4'];
    return this.storeObject(`${folder}/${uuidv4()}.${type.ext}`, buffer, type.contentType);
  }

  async uploadAudio(
    buffer: Buffer,
    folder: string,
    originalMimeType = 'audio/webm',
  ): Promise<string> {
    const type = AUDIO_TYPES[originalMimeType] ?? AUDIO_TYPES['audio/webm'];
    return this.storeObject(`${folder}/${uuidv4()}.${type.ext}`, buffer, type.contentType);
  }

  /** Upload a server-rendered artefact (HLS segment, playlist, poster). */
  async uploadBuffer(
    buffer: Buffer,
    key: string,
    contentType: string,
    cacheControl = 'public, max-age=31536000, immutable',
  ): Promise<string> {
    return this.storeObject(key, buffer, contentType, cacheControl);
  }

  get publicPrefix(): string {
    return this.cdnBase;
  }

  async deleteFile(url: string) {
    try {
      if (this.useBlob) {
        await del(url, { token: this.blobToken });
        return;
      }
      const key = url.replace(`${this.cdnBase}/`, '');
      await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
    } catch {
      // Log but don't fail
    }
  }

  async getPresignedUploadUrl(folder: string, contentType: string, expiresIn = 300): Promise<{ uploadUrl: string; fileUrl: string }> {
    if (this.useBlob) {
      throw new BadRequestException(
        'Presigned uploads are not available with the current storage backend. Upload through the media endpoints instead.',
      );
    }
    const ext = contentType.split('/')[1] || 'bin';
    const key = `${folder}/${uuidv4()}.${ext}`;
    const uploadUrl = await getSignedUrl(
      this.s3,
      new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType }),
      { expiresIn },
    );
    return { uploadUrl, fileUrl: `${this.cdnBase}/${key}` };
  }

  validateImageFile(file: Express.Multer.File) {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowedTypes.includes(file.mimetype)) {
      throw new UnsupportedMediaTypeException('Invalid image type. Use JPEG, PNG, WebP, or GIF.');
    }
    if (file.size > 20 * 1024 * 1024) {
      throw new PayloadTooLargeException('Image too large. Maximum size is 20 MB.');
    }
  }

  validateVideoFile(file: Express.Multer.File) {
    const allowedTypes = ['video/mp4', 'video/quicktime', 'video/x-msvideo', 'video/webm'];
    if (!allowedTypes.includes(file.mimetype)) {
      throw new UnsupportedMediaTypeException('Invalid video type. Use MP4, MOV, AVI, or WebM.');
    }
    if (file.size > 1000 * 1024 * 1024) {
      throw new PayloadTooLargeException('Video too large. Maximum size is 1000 MB.');
    }
  }

  validateAudioFile(file: Express.Multer.File) {
    const allowedTypes = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'];
    if (!allowedTypes.includes(file.mimetype)) {
      throw new UnsupportedMediaTypeException('Invalid audio type.');
    }
    if (file.size > 50 * 1024 * 1024) {
      throw new PayloadTooLargeException('Audio file too large. Maximum 50 MB.');
    }
  }
}
