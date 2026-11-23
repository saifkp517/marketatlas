import { Module } from '@nestjs/common';
import { ClassifyService } from './classify.service';

@Module({ providers: [ClassifyService], exports: [ClassifyService] })
export class ClassifyModule {}
