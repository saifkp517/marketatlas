"""Shared helpers: config loading and cluster coherence.

Coherence = how tightly a cluster's members agree, measured on the ORIGINAL
embeddings (UMAP distorts distances, so it is never used here):

    centroid  = dup_count-weighted mean of member embeddings
    coherence = dup_count-weighted mean cosine similarity of members to it

Used by step 4 (split check / drop) and step 6 (representatives), so both use
exactly the same definition.
"""
import tomllib
from pathlib import Path

import numpy as np

DEFAULT_CONFIG = Path(__file__).resolve().parent / "config.toml"


def load_config(path: Path | None = None) -> dict:
    with open(path or DEFAULT_CONFIG, "rb") as f:
        return tomllib.load(f)


def centroid(emb: np.ndarray, weights: np.ndarray) -> np.ndarray:
    c = (weights[:, None] * emb).sum(axis=0) / weights.sum()
    norm = np.linalg.norm(c)
    return c / norm if norm > 0 else c


def similarities(emb: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """Cosine similarity of each member to the weighted centroid.
    Embeddings are L2-normalized, so this is a dot product."""
    return emb @ centroid(emb, weights)


def coherence(emb: np.ndarray, weights: np.ndarray) -> float:
    if len(emb) == 1:
        return 1.0
    return float(np.average(similarities(emb, weights), weights=weights))


def cluster_keywords(texts_by_cluster: list[str], top_n: int = 5) -> list[str]:
    """Class-based TF-IDF: treat each cluster's text as one document."""
    from sklearn.feature_extraction.text import CountVectorizer, TfidfTransformer
    vec = CountVectorizer(stop_words="english", ngram_range=(1, 2), min_df=1)
    tfidf = TfidfTransformer().fit_transform(vec.fit_transform(texts_by_cluster)).toarray()
    vocab = np.array(vec.get_feature_names_out())
    return [", ".join(vocab[np.argsort(-row)[:top_n]]) for row in tfidf]
