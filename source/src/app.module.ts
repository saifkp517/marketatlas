import { Module } from '@nestjs/common';
import { ClassifyModule } from './classify/classify.module';
import { HealthController } from './health.controller';

@Module({ imports: [ClassifyModule], controllers: [HealthController] })
export class AppModule {}
