"""Asynchronous Retraining Worker (RF-17, SD-03) with Champion-Challenger Promotion Gate.

Runs in an isolated batch container (Resource Pooling), polls PostgreSQL for
PENDING RetrainingJob entries, reads all training cases directly from the encrypted
PostgreSQL database (TRAIN split + validated manual cases; strictly excludes TEST
split; zero CSV datasets baked into the container image), evaluates Champion vs
Challenger via identical Stratified K-Fold CV (F1-macro + PD recall guard), and
publishes/hot-swaps to the Model Registry only when the Challenger beats the Champion.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import signal
import time
import urllib.request
from datetime import datetime, timezone
from functools import partial
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
import psycopg
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sklearn.base import clone
from sklearn.ensemble import RandomForestClassifier
from sklearn.feature_selection import SelectKBest, mutual_info_classif
from sklearn.impute import SimpleImputer
from sklearn.model_selection import StratifiedKFold, cross_validate
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler
from sklearn.svm import LinearSVC

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_PATH = REPO_ROOT / "contracts" / "feature_schema.json"
FALLBACK_MODEL_PATH = REPO_ROOT / "models" / "pipeline.joblib"
REGISTRY_DIR = Path(os.environ.get("MODEL_REGISTRY_DIR", "/app/model_registry"))
ML_RELOAD_URL = os.environ.get("ML_RELOAD_URL", "http://ml:8000/reload")
POLL_SECONDS = float(os.environ.get("RETRAIN_POLL_SECONDS", "5"))

# Champion-Challenger promotion thresholds
MIN_F1_IMPROVEMENT = float(os.environ.get("RETRAIN_MIN_F1_DELTA", "0.01"))
MAX_RECALL_PD_DROP = float(os.environ.get("RETRAIN_MAX_RECALL_DROP", "0.02"))

RANDOM_STATE = 42
N_FOLDS = 5
K_BEST = 20

with SCHEMA_PATH.open(encoding="utf-8") as f:
    SCHEMA = json.load(f)

FEATURE_NAMES: list[str] = SCHEMA["feature_names"]
LABEL_MAP: dict[str, int] = SCHEMA["label_map"]  # {"H": 0, "PD": 1}


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def _get_aes_key() -> bytes:
    raw = os.environ.get("FIELD_ENCRYPTION_KEY", "")
    key = base64.b64decode(raw)
    if len(key) != 32:
        raise RuntimeError("FIELD_ENCRYPTION_KEY must decode to 32 bytes (AES-256).")
    return key


def decrypt_features(stored: Any) -> dict[str, float | None]:
    if isinstance(stored, dict):
        return stored
    if isinstance(stored, str) and stored.startswith("v1."):
        parts = stored.split(".")
        if len(parts) != 4:
            raise ValueError("Invalid ciphertext format")
        _, iv_b64, tag_b64, data_b64 = parts
        iv = _b64url_decode(iv_b64)
        tag = _b64url_decode(tag_b64)
        ciphertext = _b64url_decode(data_b64)
        plaintext = AESGCM(_get_aes_key()).decrypt(iv, ciphertext + tag, None)
        return json.loads(plaintext.decode("utf-8"))
    if isinstance(stored, str):
        return json.loads(stored)
    raise ValueError("Unsupported feature payload")


def make_pipeline(clf_name: str, k_best: int) -> Pipeline:
    if clf_name == "linear_svm":
        clf = LinearSVC(dual="auto", max_iter=10_000, random_state=RANDOM_STATE)
    elif clf_name == "random_forest":
        clf = RandomForestClassifier(
            n_estimators=200,
            max_depth=4,
            min_samples_leaf=2,
            class_weight="balanced",
            random_state=RANDOM_STATE,
            n_jobs=1,
        )
    else:
        raise ValueError(f"Unknown classifier: {clf_name}")

    return Pipeline(
        steps=[
            ("imputer", SimpleImputer(strategy="median")),
            ("scaler", StandardScaler()),
            (
                "feature_selection",
                SelectKBest(score_func=partial(mutual_info_classif, random_state=RANDOM_STATE), k=k_best),
            ),
            ("clf", clf),
        ]
    )


def ensure_registry_seeded() -> None:
    REGISTRY_DIR.mkdir(parents=True, exist_ok=True)
    active_path = REGISTRY_DIR / "active.json"
    if active_path.exists():
        return
    if not FALLBACK_MODEL_PATH.exists():
        return
    target = REGISTRY_DIR / "pipeline_baseline.joblib"
    shutil.copy2(FALLBACK_MODEL_PATH, target)
    bundle = joblib.load(target)
    version = f"{bundle.get('model_name', 'model')}_{hashlib.sha256(target.read_bytes()).hexdigest()[:16]}"
    _write_active_pointer(target.name, version, previous_file=None)
    print(f"[retraining-worker] Seeded Model Registry with baseline {version}", flush=True)


def _read_active_pointer() -> dict[str, Any]:
    active_path = REGISTRY_DIR / "active.json"
    if not active_path.exists():
        return {}
    return json.loads(active_path.read_text(encoding="utf-8"))


def _write_active_pointer(model_file: str, model_version: str, previous_file: str | None) -> None:
    payload = {
        "model_file": model_file,
        "model_version": model_version,
        "previous_file": previous_file,
        "published_at": datetime.now(timezone.utc).isoformat(),
    }
    tmp_path = REGISTRY_DIR / "active.json.tmp"
    active_path = REGISTRY_DIR / "active.json"
    tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp_path, active_path)


def _load_champion_bundle(active_meta: dict[str, Any]) -> dict[str, Any] | None:
    model_file = active_meta.get("model_file")
    if model_file:
        candidate = (REGISTRY_DIR / model_file).resolve()
        if candidate.parent == REGISTRY_DIR.resolve() and candidate.exists():
            return joblib.load(candidate)
    if FALLBACK_MODEL_PATH.exists():
        return joblib.load(FALLBACK_MODEL_PATH)
    return None


def _load_training_data(conn: psycopg.Connection) -> tuple[pd.DataFrame, pd.Series]:
    """Load training set exclusively from encrypted PostgreSQL (no CSVs in image).

    Includes:
    - Operational TRAIN split assessments (using physician clinicalLabel if reviewed,
      otherwise the baseline referenceLabel).
    - Manual patient assessments with physician-validated clinicalLabel.
    Strictly excludes datasetSplit = 'TEST' and exports zero patient identifiers.
    """
    with conn.cursor() as cur:
        cur.execute(
            """
            SELECT a."features", COALESCE(a."clinicalLabel", a."referenceLabel") AS label
            FROM "Assessment" a
            JOIN "Patient" p ON p."id" = a."patientId"
            WHERE (
                (p."datasetSplit" = 'TRAIN' AND COALESCE(a."clinicalLabel", a."referenceLabel") IN ('H', 'PD'))
                OR
                (p."datasetSplit" IS NULL AND a."feedbackAt" IS NOT NULL AND a."clinicalLabel" IN ('H', 'PD'))
            )
            ORDER BY a."createdAt" ASC
            """
        )
        rows = cur.fetchall()

    if not rows:
        raise RuntimeError("Nessun dato di training disponibile nel database.")

    records = []
    labels = []
    for raw_features, label in rows:
        feat_dict = decrypt_features(raw_features)
        records.append({name: np.nan if feat_dict.get(name) is None else float(feat_dict[name]) for name in FEATURE_NAMES})
        labels.append(LABEL_MAP[label])

    X_all = pd.DataFrame(records, columns=FEATURE_NAMES)
    y_all = pd.Series(labels, dtype=int)
    return X_all, y_all


def _evaluate_cv(pipeline: Pipeline, X: pd.DataFrame, y: pd.Series, cv: StratifiedKFold) -> dict[str, float]:
    res = cross_validate(
        pipeline,
        X,
        y,
        cv=cv,
        scoring={"f1_macro": "f1_macro", "accuracy": "accuracy", "recall_pd": "recall"},
    )
    return {
        "f1_mean": float(np.mean(res["test_f1_macro"])),
        "f1_std": float(np.std(res["test_f1_macro"])),
        "acc_mean": float(np.mean(res["test_accuracy"])),
        "recall_pd": float(np.mean(res["test_recall_pd"])),
    }


def _trigger_ml_hotswap() -> dict[str, Any]:
    req = urllib.request.Request(ML_RELOAD_URL, data=b"", method="POST")
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _claim_next_job(conn: psycopg.Connection) -> dict[str, Any] | None:
    with conn.cursor() as cur:
        cur.execute(
            """
            UPDATE "RetrainingJob"
            SET "status" = 'RUNNING', "startedAt" = NOW()
            WHERE "id" = (
                SELECT "id" FROM "RetrainingJob"
                WHERE "status" = 'PENDING'
                ORDER BY "createdAt" ASC
                LIMIT 1
                FOR UPDATE SKIP LOCKED
            )
            RETURNING "id", "triggerReason", "feedbackCount", "errorRate"
            """
        )
        row = cur.fetchone()
    conn.commit()
    if not row:
        return None
    return {
        "id": row[0],
        "triggerReason": row[1],
        "feedbackCount": row[2],
        "errorRate": row[3],
    }


def _record_admin_audit(conn: psycopg.Connection, action: str, target_id: str) -> None:
    with conn.cursor() as cur:
        cur.execute('SELECT "id" FROM "User" WHERE "role" = \'ADMIN\' ORDER BY "createdAt" ASC LIMIT 1')
        admin_row = cur.fetchone()
        if admin_row:
            audit_id = f"aud_{hashlib.sha256(f'{action}:{target_id}:{time.time_ns()}'.encode()).hexdigest()[:20]}"
            cur.execute(
                'INSERT INTO "AuditLog" ("id", "actorId", "action", "targetId", "createdAt") VALUES (%s, %s, %s, %s, NOW())',
                (audit_id, admin_row[0], action, target_id),
            )


def process_job(conn: psycopg.Connection, job: dict[str, Any]) -> None:
    job_id = job["id"]
    print(f"[retraining-worker] Starting job {job_id} (N={job['feedbackCount']}, err={job['errorRate']:.2f})", flush=True)
    prev_meta = _read_active_pointer()
    previous_version = prev_meta.get("model_version")
    previous_file = prev_meta.get("model_file")

    try:
        X_all, y_all = _load_training_data(conn)
        k = min(K_BEST, X_all.shape[1])
        min_class = int(y_all.value_counts().min())
        if min_class < 2:
            raise RuntimeError("Servono almeno 2 campioni per classe (H e PD) per eseguire la cross-validation.")
        n_splits = max(2, min(N_FOLDS, min_class))
        cv = StratifiedKFold(n_splits=n_splits, shuffle=True, random_state=RANDOM_STATE)

        # Evaluate active Champion architecture on the exact same CV folds
        champion_bundle = _load_champion_bundle(prev_meta)
        champion_metrics = (
            _evaluate_cv(clone(champion_bundle["pipeline"]), X_all, y_all, cv)
            if champion_bundle is not None
            else {"f1_mean": 0.0, "f1_std": 0.0, "acc_mean": 0.0, "recall_pd": 0.0}
        )

        # Evaluate Challenger candidates on the same folds
        candidates = {
            "linear_svm": make_pipeline("linear_svm", k_best=k),
            "random_forest": make_pipeline("random_forest", k_best=k),
        }
        challenger_scores = {
            name: _evaluate_cv(pipe, X_all, y_all, cv)
            for name, pipe in candidates.items()
        }

        best_name = max(
            challenger_scores.keys(),
            key=lambda n: (challenger_scores[n]["f1_mean"], -challenger_scores[n]["f1_std"]),
        )
        best_metrics = challenger_scores[best_name]

        f1_improved = best_metrics["f1_mean"] >= champion_metrics["f1_mean"] + MIN_F1_IMPROVEMENT
        recall_safe = best_metrics["recall_pd"] >= champion_metrics["recall_pd"] - MAX_RECALL_PD_DROP
        promote = f1_improved and recall_safe

        print(
            f"[retraining-worker] Gate evaluation: champion F1={champion_metrics['f1_mean']:.4f} "
            f"(PD recall={champion_metrics['recall_pd']:.4f}) vs challenger [{best_name}] "
            f"F1={best_metrics['f1_mean']:.4f} (PD recall={best_metrics['recall_pd']:.4f}) -> promote={promote}",
            flush=True,
        )

        if not promote:
            model_pretty = "Random Forest" if best_name == "random_forest" else "Linear SVM"
            reason = (
                f"Il nuovo modello testato ({model_pretty}) non ha migliorato a sufficienza quello attuale "
                f"(serviva almeno +{int(round(MIN_F1_IMPROVEMENT * 100))}% su F1 senza ridurre la sensibilità sui casi Parkinson). "
                f"Il modello attuale è rimasto attivo senza interruzioni."
            )
            with conn.cursor() as cur:
                cur.execute(
                    """
                    UPDATE "RetrainingJob"
                    SET "status" = 'REJECTED',
                        "datasetSize" = %s,
                        "previousModelVersion" = %s,
                        "cvAccuracy" = %s,
                        "championAccuracy" = %s,
                        "championScore" = %s,
                        "challengerScore" = %s,
                        "promoted" = FALSE,
                        "errorMessage" = %s,
                        "finishedAt" = NOW()
                    WHERE "id" = %s
                    """,
                    (
                        int(len(X_all)),
                        previous_version,
                        round(best_metrics["acc_mean"], 4),
                        round(champion_metrics["acc_mean"], 4),
                        round(champion_metrics["f1_mean"], 4),
                        round(best_metrics["f1_mean"], 4),
                        reason,
                        job_id,
                    ),
                )
            _record_admin_audit(conn, "RETRAINING_REJECTED", job_id)
            conn.commit()
            return

        # Promote Challenger: fit on full training set, publish to Model Registry, hot-swap ML
        best_pipe = candidates[best_name]
        best_pipe.fit(X_all, y_all)

        selected_mask = best_pipe.named_steps["feature_selection"].get_support()
        selected_features = [FEATURE_NAMES[i] for i, keep in enumerate(selected_mask) if keep]

        stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
        model_file = f"pipeline_{stamp}_{job_id[:8]}.joblib"
        model_path = REGISTRY_DIR / model_file
        joblib.dump(
            {
                "pipeline": best_pipe,
                "model_name": best_name,
                "role": "retrained_registry_bundle",
                "feature_names": FEATURE_NAMES,
                "selected_features": selected_features,
                "label_map": LABEL_MAP,
                "tasks": [1, 2, 3],
                "trained_at": datetime.now(timezone.utc).isoformat(),
                "dataset_size": int(len(X_all)),
                "cv_accuracy": round(best_metrics["acc_mean"], 4),
                "cv_f1_macro": round(best_metrics["f1_mean"], 4),
                "cv_recall_pd": round(best_metrics["recall_pd"], 4),
            },
            model_path,
        )

        new_version = f"{best_name}_{hashlib.sha256(model_path.read_bytes()).hexdigest()[:16]}"
        _write_active_pointer(model_file, new_version, previous_file=previous_file)
        reload_resp = _trigger_ml_hotswap()
        print(f"[retraining-worker] Hot-swap complete: {reload_resp}", flush=True)

        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE "RetrainingJob"
                SET "status" = 'SUCCEEDED',
                    "datasetSize" = %s,
                    "previousModelVersion" = %s,
                    "newModelVersion" = %s,
                    "cvAccuracy" = %s,
                    "championAccuracy" = %s,
                    "championScore" = %s,
                    "challengerScore" = %s,
                    "promoted" = TRUE,
                    "finishedAt" = NOW()
                WHERE "id" = %s
                """,
                (
                    int(len(X_all)),
                    previous_version,
                    new_version,
                    round(best_metrics["acc_mean"], 4),
                    round(champion_metrics["acc_mean"], 4),
                    round(champion_metrics["f1_mean"], 4),
                    round(best_metrics["f1_mean"], 4),
                    job_id,
                ),
            )
        _record_admin_audit(conn, "RETRAINING_SUCCEEDED", job_id)
        conn.commit()
    except Exception as exc:
        conn.rollback()
        print(f"[retraining-worker] Job {job_id} failed: {exc}", flush=True)
        with conn.cursor() as cur:
            cur.execute(
                """
                UPDATE "RetrainingJob"
                SET "status" = 'FAILED',
                    "previousModelVersion" = %s,
                    "promoted" = FALSE,
                    "errorMessage" = %s,
                    "finishedAt" = NOW()
                WHERE "id" = %s
                """,
                (previous_version, str(exc)[:500], job_id),
            )
        _record_admin_audit(conn, "RETRAINING_FAILED", job_id)
        conn.commit()


def main() -> None:
    # PID 1 drains a claim already in progress, including publication and commit.
    stopping = False

    def request_stop(signum, frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, request_stop)
    os.umask(0o027)  # New registry files are readable by ML, writable only by the worker.
    db_url = os.environ["DATABASE_URL"]
    ensure_registry_seeded()
    print(f"[retraining-worker] Ready. Polling {POLL_SECONDS}s, registry={REGISTRY_DIR}", flush=True)
    while not stopping:
        try:
            with psycopg.connect(db_url) as conn:
                if stopping:
                    break
                job = _claim_next_job(conn)
                if job:
                    process_job(conn, job)
                    continue
        except Exception as exc:
            print(f"[retraining-worker] Poll error: {exc}", flush=True)
        # Bound idle shutdown latency without changing the database poll interval.
        deadline = time.monotonic() + POLL_SECONDS
        while not stopping and (remaining := deadline - time.monotonic()) > 0:
            time.sleep(min(remaining, 0.25))


if __name__ == "__main__":
    main()
