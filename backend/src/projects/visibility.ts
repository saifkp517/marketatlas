import { ForbiddenException } from '@nestjs/common';
import { eq, isNull, or, type SQL } from 'drizzle-orm';
import { schema } from '../db/client';

/**
 * A supply chain is a project with no organization: shared platform content that every
 * signed-in user can read and nobody can pause, edit or delete. News projects belong to one org.
 */
export const visibleTo = (orgId: string): SQL =>
  or(
    eq(schema.project.organizationId, orgId),
    isNull(schema.project.organizationId),
  )!;

/** Same rule for raw SQL: `${VISIBLE_SQL('p', '$2')}`. */
export const VISIBLE_SQL = (alias: string, param: string) =>
  `(${alias}.organization_id = ${param} OR ${alias}.organization_id IS NULL)`;

export const isSupplyChain = (p: { organizationId: string | null }) =>
  p.organizationId === null;

/** Throws on a supply chain: they always run and have no editable settings. */
export function assertEditable(p: { organizationId: string | null }) {
  if (isSupplyChain(p))
    throw new ForbiddenException({
      message:
        'Supply chains are maintained by MarketAtlas and can’t be changed.',
    });
}
