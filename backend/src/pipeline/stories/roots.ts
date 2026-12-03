/**
 * story_root(id, root): every story of project $1 mapped to the story it was (transitively)
 * merged into, itself if not merged. Use as `WITH RECURSIVE ${STORY_ROOTS} ...`.
 */
export const STORY_ROOTS = `story_root(id, root) AS (
  SELECT id, id FROM stories WHERE project_id = $1 AND merged_into IS NULL
  UNION ALL
  SELECT s.id, r.root FROM stories s JOIN story_root r ON s.merged_into = r.id
)`;
