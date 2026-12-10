import { BadRequestException, Injectable, OnModuleInit } from '@nestjs/common';
import { db, pool, schema } from '../db/client';
import { buildRules } from '../pipeline/classify/classify';
import type { MarketsConfig, ZonesConfig } from '../pipeline/classify/classify';
import { buildMetadataRules } from '../pipeline/metadata/filter';
import type { MetadataConfig } from '../pipeline/metadata/filter';
import {
  FetchService,
  MAX_BACKFILL_DAYS,
} from '../pipeline/fetch/fetch.service';
import { ensureDomain, ensureMissingDomains } from './project-domain-step';
import {
  createProjectFromSpec,
  draftSpec,
  getProjectSpec,
  intentToProject,
} from './semantic-create';
import { previewSpec } from './spec-preview';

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

export interface NewProject {
  name: string;
  description?: string;
  /** Days of GDELT history to fill in, 1-30. Default 7. */
  backfillDays?: number;
  zones: Record<string, unknown>;
  markets: Record<string, unknown>;
  /** Set = metadata project (pipeline/metadata/filter.ts). zones/markets may then be left out. */
  metadata?: Record<string, unknown> | null;
  /** Burst alerts go here. Null: the DISCORD_WEBHOOK_URL env fallback. */
  discordWebhookUrl?: string | null;
}

/** What POST /api/workspaces/:orgId/projects does. The seed script calls the same method. */
@Injectable()
export class ProjectsService implements OnModuleInit {
  constructor(private readonly fetcher: FetchService) {}

  /** Launched projects left without a domain (an older silent failure) get one now. */
  onModuleInit() {
    void ensureMissingDomains(pool);
  }

  /** Validate, save the project with config v1 already launched, and start the fetch loop. */
  async createAndLaunch(
    orgId: string,
    userId: string | null,
    body: NewProject,
  ) {
    if (!body.name?.trim())
      throw new BadRequestException({ message: 'name is required.' });
    validateConfig(body);
    const days = checkDays(body.backfillDays);
    const project = await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(schema.project)
        .values({
          organizationId: orgId,
          name: body.name.trim(),
          description: body.description ?? null,
          ...(days ? { backfillDays: days } : {}),
          discordWebhookUrl: body.discordWebhookUrl ?? null,
          launchedAt: new Date(),
          createdBy: userId,
        })
        .returning();
      await tx.insert(schema.projectConfig).values({
        projectId: p.id,
        version: 1,
        zones: body.zones,
        markets: body.markets,
        metadata: body.metadata ?? null,
        createdBy: userId,
      });
      return p;
    });
    this.fetcher.kick();
    draftDomainLater(project.id);
    return project;
  }

  /** Starts the fetch loop now (a new project's backfill) instead of on its next tick. */
  kick() {
    this.fetcher.kick();
  }

  /** A semantic project from a spec (the manual dialog or an outside agent). See ./semantic-create.ts. */
  createFromSpec(
    orgId: string,
    userId: string | null,
    spec: unknown,
    o: {
      allowSimilar?: boolean;
      projectId?: string;
      refetch?: boolean;
      source?: 'user' | 'web';
    } = {},
  ) {
    return createProjectFromSpec(orgId, userId, spec, {
      source: o.source ?? 'user',
      allowSimilar: o.allowSimilar,
      projectId: o.projectId,
      refetch: o.refetch,
      onCreated: () => this.kick(),
    });
  }

  /** A semantic project from one plain-English intent (see ./semantic-create.ts). */
  createFromIntent(
    orgId: string,
    userId: string | null,
    intent: string,
    backfillDays?: unknown,
  ) {
    return intentToProject(orgId, userId, intent, {
      backfillDays: checkDays(backfillDays),
      onCreated: () => this.fetcher.kick(),
    });
  }

  draftSpec(intent: string, backfillDays?: unknown) {
    return draftSpec(intent, checkDays(backfillDays));
  }

  preview(orgId: string, spec: unknown, projectId?: string) {
    return previewSpec(orgId, spec, { skipProjectId: projectId });
  }

  getSpec(orgId: string, projectId: string) {
    return getProjectSpec(orgId, projectId);
  }
}

/** After launch: the tracked domain step (project-domain-step.ts); never throws. */
export function draftDomainLater(projectId: string) {
  void ensureDomain(pool, projectId);
}
