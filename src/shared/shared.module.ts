import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';

import { HttpClientBase } from './services/http-client-base/http-client-base.service';
import { EnvService } from './services/env/env.service';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createUploadAuditRedis, UPLOAD_AUDIT_REDIS, UploadAuditService } from './upload-audit/upload-audit.service';

@Module({
  imports: [HttpModule, ConfigModule],
  providers: [
    HttpClientBase,
    EnvService,
    { provide: UPLOAD_AUDIT_REDIS, inject: [ConfigService], useFactory: createUploadAuditRedis },
    UploadAuditService,
  ],
  exports: [HttpClientBase, EnvService, UploadAuditService],
})
export class SharedModule {}
