# Deliverable 5 — Clinical Feedback Note Encryption at Rest (`D-02`)

## 1. Purpose and scope

This note records the second remediation item from the **Deliverable 5** hardening track, driven by the isolated integration suite on branch `Antonio` ([PR #8](https://github.com/fraws13/Parkinson-Classifier-Platform/pull/8)).

Among the intentional baseline failures, **`D-02`** asserts that `Assessment.feedbackNote` must **not** appear as plaintext on the Clinical & Identity DB (primary or streaming replica). The stored value must match the project’s AES-256-GCM field envelope (`v1.<iv>.<tag>.<ciphertext>`), while authorized API reads must still round-trip the exact clinical note (`D-02.API`).

Out of scope for this document: denial audit events (`D-05.*` — see `03_login_failed_audit_d05_login_remediation.md` for login), HTTP `403` ownership contract (`C-US-*`), Docker Scout *AFTER* / non-root slim images, and Kubernetes.

---

## 2. Baseline finding (`D-02`)

### Observation

Patient names, assessment feature vectors, and TOTP secrets were already encrypted with **AES-256-GCM** via `apps/api/src/security/fieldCrypto.js` (`FIELD_ENCRYPTION_KEY`, 32-byte base64). Clinical feedback notes introduced with the feedback migration were persisted in cleartext:

```js
feedbackNote: body.note || null,
```

in `apps/api/src/services/clinicalService.js`. `decryptAssessment()` only decrypted `features`, so API responses happened to expose the plaintext note without a dedicated decrypt step—masking the at-rest gap.

The integration harness:

1. Writes a synthetic note through the authorized doctor API (`D-02.API` expects the exact plaintext in the JSON response).
2. Reads `Assessment.feedbackNote` directly via `psql` on primary and standby (`observe-db.sql`).
3. Checks `valid_envelope` (format `v1.` + 12-byte IV + 16-byte tag + ciphertext) and `plaintext_absent` (synthetic note substring must not appear in stored columns).

Baseline evidence: `valid_envelope: false`, `plaintext_absent: false` on both servers.

### Requirement alignment

- **Data-at-Rest** for clinical content (D1–D2 architecture; D4 security narrative for field-level AEAD).
- Integration suite `tests/integration/README.md` / `database_checks.py` (`D-02`).
- RF-style defense-in-depth: ciphertext on disk/replica; plaintext only after ownership-gated application decrypt.

---

## 3. Remediation design

| Path | Behavior |
| --- | --- |
| Write (`POST …/feedback`) | If `body.note` is present, persist `encryptString(body.note)`; otherwise `null`. |
| Read (list/get patient assessments, feedback response) | `decryptAssessment()` decrypts `features` **and** `feedbackNote` after ownership checks. |
| Direct DB / replica | Column remains opaque `v1.…` ciphertext (same envelope as name/features/TOTP). |

No Prisma schema or migration change: `feedbackNote` stays `TEXT?`; only the payload encoding changes for newly written notes. Legacy plaintext rows (if any) remain readable via `decryptString`’s passthrough when the value lacks the `v1.` prefix—new writes are always encrypted.

---

## 4. Code changes

| Artifact | Change |
| --- | --- |
| `apps/api/src/services/clinicalService.js` | Encrypt note on feedback commit. |
| `apps/api/src/security/fieldCrypto.js` | Extend `decryptAssessment` to decrypt `feedbackNote`. |
| `apps/api/test/fieldCrypto.test.js` | Round-trip and null-note unit coverage for assessment decrypt. |

UI (`ClinicalFeedbackPanel.jsx`) unchanged: it continues to render the API’s decrypted `feedbackNote`.

---

## 5. Verification

### Unit

```sh
npm test -w apps/api -- test/fieldCrypto.test.js
```

Expect AES-GCM round-trips for name, features, and feedback note via `decryptAssessment`.

### Integration (after rebuilding `parkinson-api:mvp`)

```sh
python -B tests/integration/run.py run --mode manual --api-role application --strict --openssl "C:\Program Files\Git\usr\bin\openssl.exe"
```

| Check | Before | After (expected) |
| --- | --- | --- |
| `D-02.API` | PASS (plaintext round-trip) | PASS (decrypt on authorized path) |
| `D-02` | FAIL — cleartext on primary/standby | PASS — envelope + no plaintext substring |
| `D-01` | PASS (name/features) | Unchanged |

---

## 6. Residual work for Deliverable 5

1. **`C-US-01.B` / `C-US-02.A`** — return **403** on ownership denial per D2 (vs current 404), or update the documented contract.
2. Continue **Task E2** image slim/non-root + Docker Scout *AFTER*, then Kubernetes (`Tasks F–H`).

`I-02` / `X-05` → `01_…`. `D-05.LOGIN` → `03_…`. `D-05.PREDICT` → `04_prediction_denied_audit_d05_predict_remediation.md`.

---

## 7. Traceability

| Artifact | Reference |
| --- | --- |
| Integration suite & `D-02` | `tests/integration/README.md`, `database_checks.py`, `suite.py` (`D-02.API`) |
| Field crypto | `apps/api/src/security/fieldCrypto.js` |
| Feedback write path | `apps/api/src/services/clinicalService.js` |
| Prior D5 item | `docs/05_fifth_deliverable/01_least_privilege_db_i02_remediation.md` |
| D4 field encryption narrative | `docs/04_fourth_deliverable/01_web application and security report.md` |

AI assistance was used to draft and adapt this remediation; human review remains required under **RNF-19**.
