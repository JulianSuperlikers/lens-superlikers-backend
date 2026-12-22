import { Module } from '@nestjs/common';
import { DocumentProcessingService } from './services/document-processing/document-processing.service';
import { DocumentProcessingController } from './controllers/document-processing/document-processing.controller';
import { SuperlikersModule } from '@superlikers/superlikers.module';
import { VeryfiModule } from '@veryfi/veryfi.module';
import { SharedModule } from '@shared/shared.module';

@Module({
  imports: [SuperlikersModule, VeryfiModule, SharedModule],
  providers: [DocumentProcessingService],
  controllers: [DocumentProcessingController],
})
export class CoreModule {}
