# Deliverable 5 — Failed Authentication Audit (`D-05.LOGIN`)

## 1. Purpose and scope

This note records the remediation for integration check **`D-05.LOGIN`**, part of the **Deliverable 5** hardening track driven by the suite on branch `Antonio` ([PR #8](https://github.com/fraws13/Parkinson-Classifier-Platform/pull/8)).

**`D-05.LOGIN`** requires that an HTTP `401` from an invalid-password login against a **known** account leaves a correlated audit event in the Clinical & Identity DB within the same request lifecycle (**RF-05**: actor, event, timestamp, outcome).

Out of scope here: HTTP `403` documentation contract (`C-US-*`), Docker Scout *AFTER* / slim images, and Kubernetes. Ownership denial audit (`D-05.PREDICT`) is covered in `04_prediction_denied_audit_d05_predict_remediation.md`.

---

## 2. Baseline finding (`D-05.LOGIN`)

### Observation

Successful logins and TOTP paths already wrote audit rows (`LOGIN_OK`, `LOGIN_TOTP_REQUIRED`, `LOGIN_TOTP_FAILED`, `LOGIN_TOTP_OK`). A wrong password returned `null` from `authService.login` and the controller answered `401` **without** inserting an `AuditLog` row:

```js
if (!valid || !user?.active) return null;
```

The integration harness (`S-03` / `invalid_password_login`):

1. Snapshots `AuditLog` ids before and after `POST /api/auth/login` with the synthetic administrator username and a wrong password.
2. Expects HTTP `401` and no session cookie.
3. Under **`D-05.LOGIN`**, requires a **new** audit id whose `actor` and `target` equal the administrator fixture id, `action ∈ {LOGIN_FAILED, AUTHENTICATION_FAILED, LOGIN, AUTHENTICATION}`, and outcome **denied** (via recognized action name or explicit outcome field).

Baseline evidence: `new_events: 0`, `correlated_denial: false`.

### Requirement alignment

- **RF-05** (D2): authentications logged with actor, event, timestamp, and outcome.
- Suite `database_checks.py`: `LOGIN_FAILED` / `AUTHENTICATION_FAILED` map to outcome `denied` in `KNOWN_OUTCOMES`.
- `AuditLog.actorId` is a required FK to `User` (`onDelete: Restrict`), so unknown usernames cannot be attributed without inventing a synthetic actor (intentionally not done).

---

## 3. Remediation design

| Case | HTTP | Audit |
| --- | --- | --- |
| Known user, wrong password or inactive | `401` | `LOGIN_FAILED` with `actorId = targetId = user.id` **before** returning |
| Unknown username | `401` | No row (no FK actor); bcrypt still compared against a dummy hash |
| Valid credentials | unchanged | Existing `LOGIN_OK` / TOTP flows |

Outcome encoding: action name `LOGIN_FAILED` is sufficient for the suite (`KNOWN_OUTCOMES['LOGIN_FAILED'] = 'denied'`); no schema change for an `outcome` column.

The write is awaited in the login request path so the post-response audit snapshot includes the new id (same-request commit, as required by the suite README).

---

## 4. Code changes

| Artifact | Change |
| --- | --- |
| `apps/api/src/services/authService.js` | On failed/inactive login for a resolved user, `auditLog.create({ action: 'LOGIN_FAILED', … })`. |
| `apps/api/test/authLoginAudit.test.js` | Unit coverage: known-user denial audited; unknown user not audited. |

Controller and Prisma schema unchanged (`401` mapping already correct).

---

## 5. Verification

### Unit

```sh
npm test -w apps/api -- test/authLoginAudit.test.js
```

### Integration (after rebuilding `parkinson-api:mvp`)

```sh
python -B tests/integration/run.py run --mode manual --api-role application --strict --openssl "C:\Program Files\Git\usr\bin\openssl.exe"
```

| Check | Before | After (expected) |
| --- | --- | --- |
| `S-03` | PASS (401, no cookie) | PASS |
| `D-05.LOGIN` | FAIL — `new_events: 0` | PASS — correlated `LOGIN_FAILED` |
| `D-05.ATTRIBUTES` / `D-05.OUTCOME` | PASS (when events exist) | Remain coherent for the new action |

---

## 6. Residual work for Deliverable 5

1. **`C-US-01.B` / `C-US-02.A`** — return **403** per D2 (vs current 404), or update the documented contract.
2. Continue **Task E2** image slim/non-root + Docker Scout *AFTER*, then Kubernetes (`Tasks F–H`).

Prior D5 items: `01_…` (I-02/X-05), `02_…` (D-02), `04_…` (D-05.PREDICT).

---

## 7. Traceability

| Artifact | Reference |
| --- | --- |
| RF-05 | `docs/02_second_deliverable/01_requirements and sequence diagrams.md` |
| Suite correlation | `tests/integration/suite.py` (`invalid_password_login`), `database_checks.py` (`D-05.LOGIN`) |
| Auth service | `apps/api/src/services/authService.js` |
| Audit model | `apps/api/prisma/schema.prisma` (`AuditLog`) |

AI assistance was used to draft and adapt this remediation; human review remains required under **RNF-19**.
