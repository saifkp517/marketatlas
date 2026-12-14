-- pgvector provides halfvec and the bit Hamming operator (<~>) the corpus relies on (>= 0.7.0).
-- Added for the standalone project: in the app database the extension was installed separately.
CREATE EXTENSION IF NOT EXISTS vector;
