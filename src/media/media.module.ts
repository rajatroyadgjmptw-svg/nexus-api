import { Module } from '@nestjs/common';
import { MediaService } from './media.service';
import { MediaValidationService } from './media-validation.service';
import { MediaController } from './media.controller';

@Module({
  controllers: [MediaController],
  providers: [MediaService, MediaValidationService],
  exports: [MediaService, MediaValidationService],
})
export class MediaModule {}
