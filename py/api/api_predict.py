"""Inference API /predict allineata a contracts/feature_schema.json con Model Registry e hot-swap."""

from __future__ import annotations

import hashlib
import json
import math
import os
import threading
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO_ROOT / "contracts" / "feature_schema.json"
FALLBACK_MODEL_PATH = REPO_ROOT / "models" / "pipeline.joblib"
REGISTRY_DIR = Path(os.environ.get("MODEL_REGISTRY_DIR", str(REPO_ROOT / "model_registry")))

with SCHEMA_PATH.open(encoding="utf-8") as f:
    SCHEMA = json.load(f)

FEATURE_NAMES: list[str] = SCHEMA["feature_names"]
LABEL_MAP: dict[str, int] = SCHEMA["label_map"]  # {"H": 0, "PD": 1}
ID_TO_LABEL = {v: k for k, v in LABEL_MAP.items()}

_MODEL_LOCK = threading.Lock()
BUNDLE: dict[str, Any] | None = None
MODEL_VERSION: str | None = None
MODEL_FILE: str | None = None


def _resolve_model_path() -> Path | None:
    active_file = REGISTRY_DIR / "active.json"
    if active_file.exists():
        meta = json.loads(active_file.read_text(encoding="utf-8"))
        model_file = meta.get("model_file")
        if model_file:
            candidate = (REGISTRY_DIR / model_file).resolve()
            registry_root = REGISTRY_DIR.resolve()
            if candidate.parent == registry_root and candidate.exists():
                return candidate
    if FALLBACK_MODEL_PATH.exists():
        return FALLBACK_MODEL_PATH
    return None


def _load_active_model() -> tuple[dict[str, Any] | None, str | None, str | None]:
    path = _resolve_model_path()
    if path is None:
        return None, None, None
    bundle = joblib.load(path)
    if bundle.get("feature_names") != FEATURE_NAMES:
        raise RuntimeError("Model features differ from the versioned feature contract")
    version = f"{bundle.get('model_name', 'model')}_{hashlib.sha256(path.read_bytes()).hexdigest()[:16]}"
    return bundle, version, path.name


def reload_model() -> tuple[dict[str, Any] | None, str | None, str | None]:
    global BUNDLE, MODEL_VERSION, MODEL_FILE
    bundle, version, filename = _load_active_model()
    with _MODEL_LOCK:
        BUNDLE = bundle
        MODEL_VERSION = version
        MODEL_FILE = filename
    return bundle, version, filename


reload_model()

app = FastAPI(title="Parkinson Predict API", version="1.1")


class PredictRequest(BaseModel):
    subject_id: int | None = None
    features: dict[str, float | None] = Field(default_factory=dict)


class PredictResponse(BaseModel):
    subject_id: int | None = None
    prediction: int
    label: str
    model_version: str


def _vectorize(features: dict[str, float | None]) -> pd.DataFrame:
    unknown = set(features) - set(FEATURE_NAMES)
    if unknown:
        raise HTTPException(
            status_code=400,
            detail=f"Feature sconosciute: {sorted(unknown)}",
        )
    if set(features) != set(FEATURE_NAMES):
        raise HTTPException(status_code=400, detail="Tutte le 63 chiavi feature sono richieste (numero o null).")
    if not any(value is not None for value in features.values()):
        raise HTTPException(status_code=400, detail="Almeno una feature numerica è richiesta.")
    if any(value is not None and not math.isfinite(value) for value in features.values()):
        raise HTTPException(status_code=400, detail="Le feature devono essere finite.")
    if any(name.endswith("_pct") and value is not None and not 0 <= value <= 1 for name, value in features.items()):
        raise HTTPException(status_code=400, detail="Le frazioni _pct devono essere comprese tra 0 e 1.")
    row = {name: np.nan if features[name] is None else features[name] for name in FEATURE_NAMES}
    return pd.DataFrame([row], columns=FEATURE_NAMES)


@app.get("/health")
def health() -> dict[str, Any]:
    with _MODEL_LOCK:
        loaded = BUNDLE is not None
        version = MODEL_VERSION
        model_file = MODEL_FILE
    return {
        "status": "ok",
        "model_loaded": loaded,
        "model_version": version,
        "model_file": model_file,
        "n_features": len(FEATURE_NAMES),
    }


@app.post("/reload")
def reload_endpoint() -> dict[str, Any]:
    try:
        bundle, version, model_file = reload_model()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Hot-swap modello fallito: {exc}") from exc
    if bundle is None:
        raise HTTPException(status_code=503, detail="Nessun bundle disponibile nel Model Registry.")
    return {
        "reloaded": True,
        "model_version": version,
        "model_file": model_file,
    }


@app.post("/predict", response_model=PredictResponse)
def predict(body: PredictRequest) -> PredictResponse:
    X = _vectorize(body.features)

    with _MODEL_LOCK:
        bundle = BUNDLE
        version = MODEL_VERSION

    if bundle is not None and version is not None:
        pipeline = bundle["pipeline"]
        pred = int(pipeline.predict(X)[0])
        model_version = version
    else:
        raise HTTPException(status_code=503, detail="Modello non disponibile: nessuna predizione simulata.")

    return PredictResponse(
        subject_id=body.subject_id,
        prediction=pred,
        label=ID_TO_LABEL[pred],
        model_version=model_version,
    )
