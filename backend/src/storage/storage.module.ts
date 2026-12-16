import { Module } from '@nestjs/common';
import { CorpusService } from './corpus.service';

/**
 * Storage: the shared 15-day GDELT headline corpus the chat and the MCP
 * search. It has its own tables (schema.ts), its own migrations (drizzle/, applied with
 * drizzle.config.ts here) and its own job, every 15 minutes.
 */
@Module({ providers: [CorpusService] })
export class StorageModule {}
