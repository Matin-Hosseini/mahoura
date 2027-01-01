import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { HttpMetrics } from './health/http-metrics';
import { PartyLimits } from './party/party-limits';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.use(app.get(HttpMetrics).middleware);
  app.use(new PartyLimits().middleware);
  const port = Number(process.env.PORT ?? 3001);
  const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535');
  }

  app.enableCors({ origin: origins });
  app.enableShutdownHooks();
  await app.listen(port, process.env.HOST ?? '127.0.0.1');
}

void bootstrap();
