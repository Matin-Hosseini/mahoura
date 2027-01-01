import { Module } from '@nestjs/common';
import { DependenciesService } from './dependencies.service';
import { HttpMetrics } from './http-metrics';
import { HealthController } from './health.controller';

@Module({
  controllers: [HealthController],
  providers: [DependenciesService, HttpMetrics],
})
export class HealthModule {}
