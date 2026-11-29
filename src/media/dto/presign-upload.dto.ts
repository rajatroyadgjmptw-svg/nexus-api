import { IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class PresignUploadDto {
  @ApiProperty({ example: 'posts' })
  @IsString()
  @Matches(/^[a-zA-Z0-9_-]{1,40}$/, { message: 'Folder may only contain letters, numbers, dashes and underscores.' })
  folder: string;

  @ApiProperty({ example: 'image/jpeg' })
  @IsString()
  @MaxLength(100)
  @Matches(/^(image|video|audio)\/[a-zA-Z0-9.+-]+$/, { message: 'Unsupported content type.' })
  contentType: string;
}
