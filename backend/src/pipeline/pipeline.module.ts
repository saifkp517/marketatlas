import { Module } from '@nestjs/common';
import { FetchService } from './fetch/fetch.service';

/** The core data flow: fetch GDELT -> classify per project -> store (later: sample, label). */
@Module({ providers: [FetchService], exports: [FetchService] })
export class PipelineModule {}
