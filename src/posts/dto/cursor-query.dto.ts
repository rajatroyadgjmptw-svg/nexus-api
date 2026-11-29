import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CursorQueryDto {
  @ApiPropertyOptional({ default: 20, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;

  @ApiPropertyOptional({ description: 'Opaque keyset cursor from the previous page.' })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class ProfilePostsQueryDto extends CursorQueryDto {
  @ApiPropertyOptional({ enum: ['posts', 'drafts', 'saved'], default: 'posts' })
  @IsOptional()
  @IsIn(['posts', 'drafts', 'saved'])
  tab?: 'posts' | 'drafts' | 'saved' = 'posts';
}
