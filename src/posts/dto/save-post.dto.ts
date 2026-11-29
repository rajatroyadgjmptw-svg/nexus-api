import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';

export class SavePostDto {
  @ApiPropertyOptional({ description: 'Optional bookmark collection owned by the viewer.' })
  @IsOptional()
  @IsUUID()
  collectionId?: string;
}
