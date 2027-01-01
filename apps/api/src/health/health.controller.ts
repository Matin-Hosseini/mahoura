import { Controller, Get, Header, ServiceUnavailableException } from '@nestjs/common';
import { HttpMetrics } from './http-metrics';
import { DependenciesService, type Readiness } from './dependencies.service';

@Controller('health')
export class HealthController {
  constructor(
    private readonly dependencies: DependenciesService,
    private readonly httpMetrics: HttpMetrics,
  ) {}

  @Get(['', 'live'])
  live() {
    return { status: 'ok' };
  }

  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  metrics() {
    return this.httpMetrics.render();
  }

  @Get('ready')
  async ready(): Promise<Readiness> {
    const result = await this.dependencies.check();
    if (result.status !== 'ok') {
      throw new ServiceUnavailableException(result);
    }
    return result;
  }
}
