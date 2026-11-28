#!/usr/bin/env python3
"""Embedding sidecar for the NestJS ingest worker. Local only, $0.

One endpoint:
    POST /embed  {"titles": ["...", ...]}  ->  {"vectors": [[...384 floats...], ...]}

Model: sentence-transformers/all-MiniLM-L6-v2 (384-dim), English headlines only.
Vectors are L2-normalized, so cosine similarity is a dot product. Same titles in,
same vectors out: nothing here is stateful.

Run (from this folder, with the sampler venv):
    venv/bin/uvicorn api:app --host 127.0.0.1 --port 8002
"""
from __future__ import annotations

import threading

from fastapi import FastAPI
from pydantic import BaseModel, Field

MODEL_NAME = "sentence-transformers/all-MiniLM-L6-v2"
MAX_TITLES = 256  # the worker sends ~64 at a time

app = FastAPI(title="marketatlas embedder", version="2.0")
_model = None
_lock = threading.Lock()


def get_model():
    """Load the model on first use; one encode at a time (torch on CPU)."""
    global _model
    with _lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer

            _model = SentenceTransformer(MODEL_NAME, device="cpu")
    return _model


class EmbedRequest(BaseModel):
    titles: list[str] = Field(max_length=MAX_TITLES)


class EmbedResponse(BaseModel):
    vectors: list[list[float]]


@app.post("/embed", response_model=EmbedResponse)
def embed(req: EmbedRequest) -> EmbedResponse:
    if not req.titles:
        return EmbedResponse(vectors=[])
    model = get_model()
    with _lock:
        vecs = model.encode(
            req.titles,
            batch_size=64,
            show_progress_bar=False,
            convert_to_numpy=True,
            normalize_embeddings=True,
        )
    return EmbedResponse(vectors=vecs.astype("float32").tolist())
