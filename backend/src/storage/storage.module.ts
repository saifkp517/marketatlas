import { Module } from '@nestjs/common';
import { CorpusService } from './corpus.service';

/**
 * Storage: the shared 15-day GDELT headline corpus every project can backfill from. Kept apart
 * from the project pipeline: its own tables (schema.ts), its own migrations (drizzle/, applied
 * with drizzle.config.ts here), and its own hourly job. It only reads the pipeline's GDELT
 * streamer and line parser.
 */
@Module({ providers: [CorpusService] })
export class StorageModule {}
