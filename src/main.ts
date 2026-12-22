import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { json } from 'express';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { AllExceptionsFilter } from '@shared/filters/all-exceptions.filter';
import { RailwayLogger } from '@shared/logger/railway-logger';

async function bootstrap() {
  // JSON logs on Railway (filterable with @field:value); readable logs locally. LOG_JSON=true forces JSON.
  const jsonLogs = Boolean(process.env.RAILWAY_ENVIRONMENT_NAME) || process.env.LOG_JSON === 'true';

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: new RailwayLogger({ json: jsonLogs }),
  });

  app.useGlobalFilters(new AllExceptionsFilter(app.get(HttpAdapterHost)));

  // Railway sits behind a proxy: trust its hop so req.ip is the client's IP (X-Forwarded-For), not the proxy's.
  // TRUST_PROXY sets the number of proxy hops (default 1).
  const trustProxy = Number(process.env.TRUST_PROXY ?? 1);
  app.set('trust proxy', Number.isInteger(trustProxy) && trustProxy >= 0 ? trustProxy : 1);

  app.setGlobalPrefix('api');

  app.use(json({ limit: '50mb' }));

  const configService = app.get(ConfigService);
  const nodeEnv = configService.get<string>('NODE_ENV');
  const allowedOrigins = configService.get<string>('ALLOWED_ORIGINS');

  app.enableCors({
    origin: nodeEnv === 'production' && allowedOrigins ? allowedOrigins.split(',') : true,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: false,
    }),
  );

  await app.listen(process.env.PORT ?? 3000);
}

bootstrap();
