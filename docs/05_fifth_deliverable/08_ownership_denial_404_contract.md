# Deliverable 5 — Ownership Denial Contract: HTTP 404 (Fail-Closed)

## 1. Decision

For **ownership and post-revocation denials** on clinical resources (patient read, predict, and equivalent ownership-scoped routes), the Clinical API **keeps returning HTTP `404`** with a **generic** error body (e.g. “Paziente non disponibile.” / “Test o paziente non disponibile…”).

We **do not** switch these paths to HTTP `403` solely to match the literal wording of D2 user stories US-01.B / US-02.A.

**D2 acceptance criteria are revised by this note** (see §5): “denied” means **no clinical access and no existence oracle**, implemented as **uniform `404`**, plus rejection audit where applicable (`PREDICTION_DENIED` / RF-05).

Role-only denials that do not enumerate clinical IDs (e.g. doctor calling an admin-only route) may still use **`403`**.

---

## 2. Problem

| Source | Expectation |
| --- | --- |
| D2 US-01.B / US-02.A (original) | HTTP **403** on foreign / revoked access |
| Integration `C-US-01.B` / `C-US-02.A` | Asserted literal **403** |
| MVP implementation + `S-06` | **404** + generic message; security checks already accept 403 **or** 404 |
| Privacy concern | **403** on a guessed patient/assessment ID often signals “authenticated but not allowed,” which can act as an **existence / ownership oracle** |

---

## 3. Motivation (why 404)

1. **Anti-enumeration:** A doctor probing another doctor’s patient IDs should not learn which IDs exist via a systematic 403 vs 404 split.
2. **Fail-closed messaging:** Same body whether the resource is missing or not owned → no “you are not the owner” disclosure.
3. **RF-05 already covered without 403:** foreign predict writes `PREDICTION_DENIED` in the same request (`04_prediction_denied_audit_d05_predict_remediation.md`). Auditability does not require revealing authorization semantics in the HTTP status.
4. **Least surprise for health data:** Prefer confidentiality of directory structure over REST purity of “403 Forbidden = authZ failure.”

Trade-off accepted: slightly less precise HTTP semantics for clients; clearer privacy posture for a clinical SaaS MVP.

---

## 4. What we change / do not change

| Artifact | Change |
| --- | --- |
| API `clinicalService` / controllers | **No status change** — remain **404** on ownership miss |
| Audit (RF-05) | `PREDICTION_DENIED` on foreign predict; **`PATIENT_ACCESS_DENIED`** on GET/delete/assessment/feedback when the resource exists but is not owned |
| Error bodies | Stay on the suite allowlist of generic messages |
| `tests/integration/suite.py` `C-US-*` | Assert **404** under the D5 fail-closed contract |
| `tests/integration/README.md` | Document revised contract |
| D2 US-01.B / US-02.A | Footnote / revised AC pointing here |
| `S-06` / `D-05.PREDICT` | Unchanged (already allow 404) |

---

## 5. Revised acceptance criteria (normative for MVP)

**US-01.B (revised):** Given I am not the owner of P, When I call predict on P, Then the API returns **`404`** with a generic unavailable message, writes a rejection audit (`PREDICTION_DENIED` or equivalent), and performs no inference.

**US-02.A (revised):** Given the transfer of patient P from A to B has committed, When A attempts read or predict on P, Then the API returns **`404`** with a generic unavailable message (and predict denial is audited when the assessment still exists).

Original D2 “403” wording is superseded for the implemented MVP by this Deliverable 5 decision.

---

## 6. Verification

```text
python -B tests/integration/run.py run --mode manual --api-role application --strict
```

Expected: `C-US-01.B` and `C-US-02.A` **PASS** with observed status **404** (after API image rebuild if needed for other D5 fixes).

---

## 7. Traceability

| Artifact | Reference |
| --- | --- |
| Original stories | `docs/02_second_deliverable/01_requirements and sequence diagrams.md` (US-01.B, US-02.A) |
| Suite documentation checks | `tests/integration/suite.py` (`C-US-01.B`, `C-US-02.A`) |
| Predict denial audit | `04_prediction_denied_audit_d05_predict_remediation.md` |
| Backlog | `05_remaining_microtasks.md` (block A closed by this decision) |

AI assistance was used to draft this decision; human review remains required under **RNF-19**.
