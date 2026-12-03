/**
 * Where the top stories happen, for the project map: the cities and landmarks that the headlines
 * of the top-ranked incident stories name (locations GDELT saved per article). Nothing is
 * computed here that the pipeline did not save: the ranking is rankedStories (ranked.ts).
 */
import type { Pool } from 'pg';
import { rankedStories } from './ranked';
import { STORY_ROOTS } from './roots';

type Q = Pick<Pool, 'query'>;

export const PLACES_CONFIG = {
  /** Top-ranked incident stories shown on the map. */
  stories: 20,
};

export interface Place {
  name: string;
  cc: string;
  lat: number;
  lon: number;
  /** headlines (originals and copies) of the story that mention the place */
  headlines: number;
  storyId: string;
  /** the story's headline */
  title: string;
  /** the story is SURGING in the ranking (the only momentum the map marks) */
  surging: boolean;
}

// Cities and landmarks only (GKG location types 3 and 4): country and region points are
// centroids, not where anything happened.
const PLACE_TYPES = [3, 4];

/** Places named by the top incident stories of the latest ranked day, one row per story and place. */
export async function storyPlaces(
  pool: Q,
  projectId: string,
  limit = PLACES_CONFIG.stories,
): Promise<Place[]> {
  const top = await rankedStories(pool, projectId, {
    limit,
    incidentsOnly: true,
  });
  if (!top.stories.length) return [];
  const byId = new Map(top.stories.map((s) => [s.id, s]));
  const { rows } = await pool.query(
    `WITH RECURSIVE ${STORY_ROOTS}
     SELECT loc->>'name' AS name, max(loc->>'cc') AS cc,
            avg((loc->>'lat')::float8) AS lat, avg((loc->>'lon')::float8) AS lon,
            count(DISTINCT a.gkg_record_id)::int AS headlines, r.root AS story_id
       FROM story_root r
       JOIN article a ON a.story_id = r.id AND a.project_id = $1
       CROSS JOIN LATERAL jsonb_array_elements(a.locations) loc
      WHERE r.root = ANY($2::uuid[]) AND (loc->>'type')::int = ANY($3::int[])
      GROUP BY loc->>'name', r.root
      ORDER BY headlines DESC`,
    [projectId, [...byId.keys()], PLACE_TYPES],
  );
  return rows.map((r) => {
    const s = byId.get(r.story_id)!;
    return {
      name: r.name,
      cc: r.cc,
      lat: Number(r.lat),
      lon: Number(r.lon),
      headlines: r.headlines,
      storyId: r.story_id,
      title: s.headline?.title ?? '',
      surging: s.labels.momentum === 'SURGING',
    };
  });
}
