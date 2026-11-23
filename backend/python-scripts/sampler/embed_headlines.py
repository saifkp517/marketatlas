#!/usr/bin/env python3
"""Embed headlines locally with a small open-source model (all-MiniLM-L6-v2).

Similar-meaning headlines end up close together in vector space.

Install:
    pip install sentence-transformers pandas numpy

Usage:
    python embed_headlines.py headlines.csv --column headline
    python embed_headlines.py headlines.txt            # one headline per line
    python embed_headlines.py headlines.jsonl --column title

Output:
    embeddings.npy    float32 array, shape (n_headlines, 384), L2-normalized
    headlines.csv     the headlines in the same row order as the embeddings
"""
import argparse
import time
from pathlib import Path

import numpy as np
import pandas as pd
from sentence_transformers import SentenceTransformer


def load_headlines(path: Path, column: str) -> pd.DataFrame:
    suffix = path.suffix.lower()
    if suffix == ".csv":
        df = pd.read_csv(path)
    elif suffix in (".jsonl", ".ndjson"):
        df = pd.read_json(path, lines=True)
    elif suffix == ".json":
        df = pd.read_json(path)
    elif suffix == ".parquet":
        df = pd.read_parquet(path)
    else:  # plain text, one headline per line
        lines = path.read_text(encoding="utf-8").splitlines()
        df = pd.DataFrame({column: lines})

    if column not in df.columns:
        raise SystemExit(f"Column '{column}' not found. Available: {list(df.columns)}")

    df[column] = df[column].astype(str).str.strip()
    df = df[df[column].ne("") & df[column].ne("nan")]
    return df.reset_index(drop=True)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("input", type=Path, help="CSV / JSON / JSONL / Parquet / TXT file of headlines")
    p.add_argument("--column", default="headline", help="column holding the headline text")
    p.add_argument("--model", default="sentence-transformers/all-MiniLM-L6-v2")
    p.add_argument("--batch-size", type=int, default=64)
    p.add_argument("--out-dir", type=Path, default=Path("."))
    p.add_argument("--dedupe", action="store_true", help="drop exact duplicate headlines first")
    args = p.parse_args()

    df = load_headlines(args.input, args.column)
    if args.dedupe:
        df = df.drop_duplicates(subset=args.column).reset_index(drop=True)
    print(f"Loaded {len(df):,} headlines from {args.input}")

    model = SentenceTransformer(args.model, device="cpu")
    start = time.perf_counter()
    embeddings = model.encode(
        df[args.column].tolist(),
        batch_size=args.batch_size,
        show_progress_bar=True,
        convert_to_numpy=True,
        normalize_embeddings=True,  # cosine similarity == dot product
    ).astype(np.float32)
    print(f"Embedded {len(df):,} headlines -> {embeddings.shape} in {time.perf_counter() - start:.1f}s")

    args.out_dir.mkdir(parents=True, exist_ok=True)
    np.save(args.out_dir / "embeddings.npy", embeddings)
    df.to_csv(args.out_dir / "headlines.csv", index=False)
    print(f"Saved {args.out_dir / 'embeddings.npy'} and {args.out_dir / 'headlines.csv'}")


if __name__ == "__main__":
    main()
