-- Covering index for the candidate scan (search.ts): last_seen filter + emb_bits Hamming,
-- answered from the index alone. Hand-written: Drizzle cannot express INCLUDE.
CREATE INDEX "corpus_title_scan_idx" ON "corpus_title" ("last_seen") INCLUDE ("title_hash", "emb_bits");
