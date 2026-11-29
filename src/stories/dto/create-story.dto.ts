import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { MediaItemDto } from '../../posts/dto/create-post.dto';

export class CreateStoryDto {
  @ApiProperty({ type: [MediaItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1)
  @ValidateNested({ each: true })
  @Type(() => MediaItemDto)
  media!: MediaItemDto[];

  @ApiPropertyOptional({ example: 'First snow in Kreuzberg.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  caption?: string;

  @ApiPropertyOptional({ enum: ['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'] })
  @IsOptional()
  @IsIn(['PUBLIC', 'FOLLOWERS', 'FRIENDS', 'PRIVATE'])
  visibility?: 'PUBLIC' | 'FOLLOWERS' | 'FRIENDS' | 'PRIVATE';

  @ApiPropertyOptional({ example: 'Berlin, Germany' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  location?: string;
}
