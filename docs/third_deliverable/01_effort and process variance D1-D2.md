# Effort and Process Variance — Deliverables 1 & 2

**Course:** Secure Cloud Computing  
**Track:** 2 — Parkinson’s Disease Classification  
**Group:** 2  
**Baseline plan:** `docs/first_deliverable/03_project implementation estimate and effort calculation.md`  

---

## 1. Purpose

This note compares **actual effort and process** for the first and second deliverables with the **initial A–H estimate** (210–240 person-hours, target ~220 h). It explains why the consuntivo for D1–D2 is much lower than the full-project budget, without implying that the remaining Platform work (Tasks C–H) is optional.

---

## 2. Calendar (November 2026)

| Phase | Window | Outcome |
| --- | --- | --- |
| **Deliverable 1** | 16–17 Nov (core); presentation polish ~19 Nov | Functional architecture, architecture report, effort estimate, D1 slides |
| **Deliverable 2** | 20–26/27 Nov | Requirements + sequences, cloud/logical architecture, model report, D2 slides, application draft + ML↔app integration |

### Progress Gantt (status as of ~2026-12-01)

Exported chart (same folder as this document). Grey = done · hollow/red = planned Platform path · diamonds = milestones · vertical line ≈ today.

[Link text Here](https://github.com/fraws13/Parkinson-Classifier-Platform/blob/main/docs/third_deliverable/01_gantt%20diagram%20after%20D1D2.png)

### Process diagram (aligned to the Gantt)

```mermaid
flowchart LR
  subgraph DONE["DONE"]
    D1["D1 16-19 Nov<br/>Architecture report<br/>Effort estimate<br/>D1 slides"]
    D2["D2 20-27 Nov<br/>ML joblib + cloud docs<br/>Requirements and SD<br/>App draft + ML integrate<br/>D2 slides"]
  end
  subgraph GATE["Milestones"]
    M1["D2 closed<br/>27 Nov"]
    M2["Ready for Task C<br/>01 Dec"]
  end
  subgraph NEXT["NEXT Platform planned"]
    C["C Docker<br/>01-08 Dec"]
    DE["D-E Scout patch<br/>08-13 Dec"]
    FH["F-H K8s NGINX<br/>13-20 Dec"]
    G["G wrk<br/>20-23 Dec"]
    Demo["Final demo<br/>23-25 Dec"]
  end
  D1 --> D2 --> M1 --> M2 --> C --> DE --> FH --> G --> Demo
```

**Read-out:** D1–D2 are **done** (~24–29 h). From 01 Dec the open track is Platform C–H, still required for the 210–240 h plan.

| Track | Progress |
| --- | --- |
| Design / docs (D1–D2) | **Complete** |
| ML offline (Task A core) | **Complete** (baseline sealed for demo; tuning optional) |
| App (Task B) | **Draft complete** — harden/package before/with C |
| Platform (Tasks C–H) | **0%** — next = **C Docker containerization** |

---

## 3. Role map (actual)

| Member | Focus in D1–D2 |
| --- | --- |
| **Francesco** | Architecture / reports, offline ML, cloud & model documentation |
| **Fabrizio** | Application draft (web + API clinical path) |
| **Antonio** | Slides; `01_requirements and sequence diagrams.md` |

This matches the planned split (ML / App / cross-docs) more than a strict Platform track: **Platform & SecOps hours remain largely unused** so far.

---

## 4. Actual effort (reconstructed)

Hours are **order-of-magnitude** team recollections.

### 4.1 Deliverable 1

| Work | Who | Hours |
| --- | --- | --- |
| Architecture / report / estimate | Francesco | **~4 h** (≈ 2 h/day on 16–17 Nov) |
| Light support | Others | **~0.5 h** |
| D1 slides | Antonio (+ team) | **~2–3 h** (mainly 19 Nov) |
| **D1 subtotal** | | **~6.5–7.5 h** |

### 4.2 Deliverable 2

| Work | Who | Hours |
| --- | --- | --- |
| Offline ML (build/train, remodel, hyperparameter choices) + model-facing documentation | Francesco | **~5–6 h** |
| Cloud architecture + model creation report prose (`02`, `03`) beyond pure training runs | Francesco | **~2–3 h** (not timed separately; allocated from D2 doc work) |
| Requirements, sequence diagrams (`01`), D2 slides | Antonio | **~3 h** (23–24 Nov; requirements included in this band) |
| Application draft (UI/API, roles, patients, predict path) | Fabrizio | **~5–6 h** |
| App ↔ ML integration (real `/predict`, 503 path, wiring) | Fabrizio / Francesco | **~2–3 h** |
| **D2 subtotal** | | **~17–21 h** |

### 4.3 Combined consuntivo vs full-project estimate

| Scope | Estimated (plan) | Actual so far (D1+D2) |
| --- | --- | --- |
| ML (Task A band) | 16–22 h | **~5–6 h** hands-on (+ ~2–3 h model/cloud writing) |
| App (Task B band) | 40–50 h | **~5–6 h** draft + **~2–3 h** integration |
| Platform C–H | 92–122 h | **~0 h** |
| Cross-cutting reports / slides / AI logs | 44–58 h | **~10–14 h** across D1–D2 docs & slides |
| **Project total A–H** | **210–240 h** | **~24–29 h** spent on D1+D2 |

---

## 5. Scope variance (what the hours bought)

### Completed in D1–D2 (as planned for *design* + early MVP)

- Functional view and logical/cloud mapping (zones, mechanisms, SLA, threats).
- Formal specification: RF/RNF, user stories, SD-01/02/03.
- Traceability rule: Implemented / Approximated / Designed.
- Offline ML baseline (PaHaW tasks 1–2–3, filter MI, hold-out protocol, joblib export).
- Application **draft** with RBAC, ownership, prediction integration.

### Done beyond the minimum sketch

- Stronger requirements packaging (Gherkin-style stories, SD-03 retraining governance).
- Retraining **policy** documentation (sample size + error threshold), not only a generic trigger.
- Dual artifacts (demo model + Linear SVM baseline) for later hot-swap *simulation*.

### Not started (still inside the original 220 h plan)

- Task **C** containerization, **D–E** Docker Scout / patching, **F–H** local Kubernetes, NGINX TLS/rate limit, **G** `wrk`.
- Full production-hardening of the app draft (feedback loop, polish, multi-service packaging).

---

## 6. Process judgement (one-line synthesis)

**In line for a design-heavy D1–D2; the initial 210–240 h total is not “wrong”, but D1–D2 only consumed the architecture/ML/app-draft slice — Tasks C–H still require the Platform budget and should be re-checked week-by-week when containerization starts.**

Unpacked:

1. **Not simply “overestimated overall”** — ~40% of the plan was always Platform; that work has not started.
2. **In line for design-only / early MVP** — a short calendar (about two weeks of calendar time) with parallel roles produced the second-deliverable package.
3. **Must be revised operationally for C–H** — remaining hours should be re-planned explicitly (Docker study → images → Scout → K8s → NGINX → `wrk`), or the 5-week capacity risk flagged in the original estimate returns.

---

## 7. Lessons for the next phase

1. Keep the **Implemented / Approximated / Designed** labels honest (e.g. do not mark Hardening & K8s as Implemented before Scout/cluster evidence).
2. Freeze the **ML contract** (schema + `TEST_SIZE` / 70–30 if required) before investing in images.
3. Treat Fabrizio’s app draft + 2–3 h integration as the **functional baseline** to containerize; avoid scope creep (full retraining worker, mTLS) inside Task C.
4. Update this consuntivo after the first Docker week with real Platform hours.

---

## 8. Traceability

| Document | Role |
| --- | --- |
| `docs/first_deliverable/03_project implementation estimate and effort calculation.md` | Ex-ante estimate |
| This file | Ex-post variance for D1–D2 |
| `docs/third_deliverable/gantt_diagram_afterD1D2.png` | Progress Gantt (D1–D2 done, C–H planned) |
| `docs/second_deliverable/01_requirements and sequence diagrams.md` | Spec / SD |
| `docs/second_deliverable/02_cloud architecture.md` | Cloud mechanisms |
| `docs/second_deliverable/03_model creation report.md` | Offline ML |
