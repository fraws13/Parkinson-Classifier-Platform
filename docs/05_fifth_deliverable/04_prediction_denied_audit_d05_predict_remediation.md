# Deliverable 5 — Prediction Ownership Denial Audit (`D-05.PREDICT`)

## 1. Purpose and scope

This note records the remediation for integration check **`D-05.PREDICT`**, part of the **Deliverable 5** hardening track driven by the suite on branch `Antonio` ([PR #8](https://github.com/fraws13/Parkinson-Classifier-Platform/pull/8)).

**`D-05.PREDICT`** requires that an HTTP ownership denial on `POST …/assessments/:id/predict` (accepted as `403` or `404`) leaves a correlated audit event in the Clinical & Identity DB within the same request lifecycle (**RF-05**: actor, event, timestamp, outcome), with **no** ML inference hop.

Out of scope here: changing the denial status to **403** (`C-US-01.B` / `C-US-02.A`), Docker Scout *AFTER* / slim images, and Kubernetes.

---

## 2. Baseline finding (`D-05.PREDICT`)

### Observation

Authorized prediction feedback already wrote `PREDICTION_CREATED` / `PREDICTION_CORRECTED` / `PREDICTION_CONFIRMED`. A doctor calling predict on another doctor’s patient received a generic `404` from the ownership-scoped Prisma query **without** an `AuditLog` row:

```js
if (!assessment) return { status: 404, error: '…' };
```

The integration harness (`S-06` / `foreign_predict`):

1. Snapshots `AuditLog` ids before and after doctor A’s predict on doctor B’s assessment.
2. Accepts HTTP `403` or `404`.
3. Under **`D-05.PREDICT`**, requires a **new** audit id whose `actor` is doctor A, `target` is `patient_b` or `assessment_b`, `action ∈ {PREDICTION_DENIED, PREDICTION, PREDICTION_REQUESTED}`, and outcome **denied**.

Baseline evidence: `new_events: 0`, `correlated_denial: false`.

### Requirement alignment

- **RF-05** / SD-01 branch B (D2): ownership denial audited; no inference.
- Suite `database_checks.py`: `PREDICTION_DENIED` maps to outcome `denied`.
- Fail-closed privacy: same `404` body whether the IDs are unknown or merely unauthorized; audit only when the assessment **exists** (avoids inventing rows for random path ids).

---

## 3. Remediation design

| Case | HTTP | Inference | Audit |
| --- | --- | --- | --- |
| Assessment exists, not owned by caller (or ownership lost after inference) | `404` (unchanged body) | Not started / result discarded | `PREDICTION_DENIED` with `actorId = doctorId`, `targetId = patientId` |
| Assessment unknown | `404` | No | No row |
| Owned, unclassified | `200` pending token | Yes | Unchanged (commit on feedback) |

Helper `denyPredictionIfExists` centralizes the exists-check + audit + uniform error. Outcome is implied by the action name (`KNOWN_OUTCOMES['PREDICTION_DENIED'] = 'denied'`); no Prisma schema change.

---

## 4. Code changes

| Artifact | Change |
| --- | --- |
| `apps/api/src/services/clinicalService.js` | `denyPredictionIfExists`; used on initial ownership miss and post-inference ownership recheck. |
| `apps/api/test/clinicalImmutability.test.js` | Foreign predict audits and skips ML; unknown ids do not audit. |

Controller and HTTP status codes unchanged (still `404` until a future `C-US-*` decision).

---

## 5. Verification

### Unit

```sh
npm test -w apps/api -- test/clinicalImmutability.test.js
```

### Integration (after rebuilding `parkinson-api:mvp`)

```sh
python -B tests/integration/run.py run --mode manual --api-role application --strict --openssl "C:\Program Files\Git\usr\bin\openssl.exe"
```

| Check | Before | After (expected) |
| --- | --- | --- |
| `S-06` / ownership denials | PASS (404 + generic message) | PASS |
| `D-05.PREDICT` | FAIL — `new_events: 0` | PASS — correlated `PREDICTION_DENIED` |
| `C-US-01.B` | FAIL (expects 403) | Still FAIL until HTTP contract change |

---

## 6. Residual work for Deliverable 5

1. **`C-US-01.B` / `C-US-02.A`** — return **403** on ownership denial per D2 (vs current 404), or update the documented contract.
2. Continue **Task E2** image slim/non-root + Docker Scout *AFTER*, then Kubernetes (`Tasks F–H`).

Prior D5 items: `01_…` (I-02/X-05), `02_…` (D-02), `03_…` (D-05.LOGIN).

---

## 7. Traceability

| Artifact | Reference |
| --- | --- |
| RF-05 / US-01.B | `docs/02_second_deliverable/01_requirements and sequence diagrams.md` |
| Suite correlation | `tests/integration/suite.py` (`foreign_predict`), `database_checks.py` (`D-05.PREDICT`) |
| Predict path | `apps/api/src/services/clinicalService.js` |
| Audit model | `apps/api/prisma/schema.prisma` (`AuditLog`) |

AI assistance was used to draft and adapt this remediation; human review remains required under **RNF-19**.
