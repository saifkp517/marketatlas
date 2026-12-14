import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { pool } from '../db/client';
import { buildRules } from '../pipeline/classify/classify';
import type { MarketsConfig, ZonesConfig } from '../pipeline/classify/classify';
import { buildMetadataRules } from '../pipeline/metadata/filter';
import type { MetadataConfig } from '../pipeline/metadata/filter';
import {
  FetchService,
  MAX_BACKFILL_DAYS,
} from '../pipeline/fetch/fetch.service';
import { ensureDomain, ensureMissingDomains } from './project-domain-step';

export function checkDays(d: unknown): number | undefined {
  if (d === undefined || d === null) return undefined;
  const n = Number(d);
  if (!Number.isInteger(n) || n < 1 || n > MAX_BACKFILL_DAYS)
    throw new BadRequestException({
      message: `backfillDays must be a whole number from 1 to ${MAX_BACKFILL_DAYS}.`,
    });
  return n;
}

/** Throws 400 if the classifier can't build rules from this config. */
export function validateConfig(b: {
  zones?: Record<string, unknown>;
  markets?: Record<string, unknown>;
  metadata?: Record<string, unknown> | null;
}) {
  if (b.metadata) {
    // Metadata project: zones/markets are unused, an empty pair keeps readers working.
    b.zones ??= { zone_groups: {}, zones: {} };
    b.markets ??= { buckets: {} };
    try {
      buildMetadataRules(b.metadata as unknown as MetadataConfig);
    } catch (e) {
      throw new BadRequestException({
        message: `Invalid metadata config: ${(e as Error).message}`,
      });
    }
  }
  if (!b.zones || !b.markets)
    throw new BadRequestException({
      message: 'zones and markets are required.',
    });
  try {
    buildRules(
      b.zones as unknown as ZonesConfig,
      b.markets as unknown as MarketsConfig,
    );
  } catch (e) {
    throw new BadRequestException({
      message: `Invalid config: ${(e as Error).message}`,
    });
  }
}

/** Project upkeep at startup. Creation is switched off until it is rebuilt on the corpus search. */
@Injectable()
export class ProjectsService implements OnModuleInit {
  /** Launched projects left without a domain (an older silent failure) get one now. */
  onModuleInit() {
    void ensureMissingDomains(pool);
  }
}

/** After launch: the tracked domain step (project-domain-step.ts); never throws. */
export function draftDomainLater(projectId: string) {
  void ensureDomain(pool, projectId);
}
