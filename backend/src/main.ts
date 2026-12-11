import './env';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'net';
// WSL has no IPv6 route: Node's 250ms dual-stack race times out IPv4 too (GDELT, OAuth). Give IPv4 time.
setDefaultAutoSelectFamilyAttemptTimeout(3000);
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { toNodeHandler } from 'better-auth/node';
import { json, urlencoded } from 'express';
import { AppModule } from './app.module';
import { allowedOrigins, auth } from './auth/auth';
import { assertLlmKeys } from './llm/backend';
import { shareReadMiddleware } from './shares/share-read';

async function bootstrap() {
  assertLlmKeys();
  // Body parser off: Better Auth reads the raw request itself.
  const app = await NestFactory.create(AppModule, { bodyParser: false });

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
  });
  app.use('/api/auth', toNodeHandler(auth));
  app.use(json(), urlencoded({ extended: true }));
  app.use(shareReadMiddleware);

  const config = new DocumentBuilder()
    .setTitle('marketatlas source')
    .setDescription('GDELT chokepoint monitor API')
    .setVersion('1.0')
    .build();
  SwaggerModule.setup('docs', app, () =>
    SwaggerModule.createDocument(app, config),
  );

  await app.listen(process.env.PORT ?? 4000);
}
bootstrap();
