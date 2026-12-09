# Effort and Process Variance — Deliverable 4 (Containerization, Governance & Security Baseline)

---

## 1. Purpose

This document tracks **actual team effort, calendar execution, and scope variance** across the **Deliverable 4 sprint (**`02–09 December 2026`**)** and compares the cumulative expenditure (`D1` through `D4`) against both:

1. the **initial ex-ante project estimate** (`210–240 person-hours`, operational target `220 h` across Tasks A–H); and
2. the **Deliverable 3 intermediate milestone schedule** established on `01 December 2026` (`~24–29 h` cumulative at the end of D1–D2, with Platform Tasks C–H scheduled across `01–25 December`).

---



## 2. Updated Calendar and Gantt Progress (Status as of `2026-12-09`)


| Phase / Sprint                  | Calendar Window        | Key Outcomes Delivered                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Deliverable 1**               | `16–19 Nov 2026`       | Functional architecture, logical architecture report, ex-ante A–H effort estimate, D1 slides                                                                                                                                                                                                                                                                                                                                               |
| **Deliverables 2 & 3**          | `20 Nov – 01 Dec 2026` | RF/RNF & sequence diagrams, cloud architecture, offline PaHaW ML pipeline (`joblib`), initial web app draft + ML wiring, D1–D2 effort variance & Gantt baseline                                                                                                                                                                                                                                                                            |
| **Deliverable 4 (This Sprint)** | `02–09 Dec 2026`       | PostgreSQL 16 Primary–Replica streaming + AES-256-GCM encryption; TOTP 2FA & controlled doctor removal; 2-phase atomic HMAC-SHA256 clinical feedback; isolated `retraining-worker` + Model Registry RAM hot-swap + Champion–Challenger gate; **6-container Docker Compose** + NGINX TLS (`mkcert`) & rate limiting (**Task C** + early **RF-22**); late-2026 P0/P1 CVE patching & **Docker Scout** `BEFORE` **baseline** (**Task D / E1**) |
| **Remaining Track (Planned)**   | `09–25 Dec 2026`       | **Task E2** (`09–13 Dec`: Dockerfile `slim`/Alpine + non-root hardening & Scout `AFTER`); **Tasks F+H** (`13–20 Dec`: multi-node Kubernetes cluster); **Task G** (`20–23 Dec`: `wrk` stress testing); **Final Demo** (`23–25 Dec`)                                                                                                                                                                                                         |




### Progress Gantt (`16 Nov – 25 Dec 2026`, Checkpoint `09 Dec`)

Grey = completed work · vertical red line = current checkpoint (`09 Dec`) · diamonds = milestones · amber-outlined hollow bar = active sub-phase (`09–13 Dec`) · red bars = planned final sprint (`13–25 Dec`).

![Updated Project Progress Gantt after Deliverable 4](./03_gantt%20diagram%20after%20D4.png)

### Process Alignment Diagram

```mermaid
flowchart LR
  subgraph DONE["COMPLETED (16 Nov - 09 Dec)"]
    D12["D1-D3 (16 Nov - 01 Dec) · Design, Offline ML, App Draft"]
    C["Task C & App Hardening (02-08 Dec) · 6-Container Compose, PG16 Replica, TOTP, Retraining"]
    DE1["Tasks D & E1 (08-09 Dec) · Late-2026 CVE Patches & Scout Baseline"]
  end

  subgraph GATE["CURRENT GATE"]
    M3["D4 Closed (09 Dec)"]
  end

  subgraph NEXT["ACTIVE & PLANNED (09 - 25 Dec)"]
    E2["Task E2 (09-13 Dec) · Dockerfile Slim/Non-Root & Scout After"]
    FH["Tasks F-H (13-20 Dec) · Multi-Node K8s Cluster & Ingress"]
    G["Task G (20-23 Dec) · wrk Load Benchmark"]
    Demo["Final Demo (23-25 Dec)"]
  end

  D12 --> C --> DE1 --> M3 --> E2 --> FH --> G --> Demo
```



**Schedule read-out:** Calendar execution matches the Deliverable 3 Gantt **to the day**: Task C (`01–08 Dec`) closed on `08 Dec`, and Tasks D–E (`08–13 Dec`) entered active execution on `08–09 Dec` with application/CVE P0–P1 patches applied and the full 5-image Docker Scout baseline documented ahead of the `13 Dec` deadline.


| Project Track                                           | Status at D3 (`01 Dec`) | Status at D4 (`09 Dec`)                                                                          |
| ------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------ |
| Design & specifications (D1–D2)                         | **Complete (100%)**     | **Complete (100%)**                                                                              |
| Offline ML pipeline (Task A)                            | **Complete (100%)**     | **Complete (100%)** + online/worker registry integration                                         |
| Web Application & Clinical Security (Task B)            | **Draft (~60%)**        | **Complete (100% + Scope Expansion)**                                                            |
| Docker Containerization & Edge TLS (Task C + RF-22)     | **0%**                  | **Complete (100% — 6 containers)**                                                               |
| Vulnerability Analysis & Patching (Tasks D + E)         | **0%**                  | **~60% Complete** (P0/P1 CVE patches + Scout `BEFORE` done; Dockerfile `AFTER` pass `09–13 Dec`) |
| Multi-node Kubernetes & `wrk` Benchmark (Tasks F, G, H) | **0%**                  | **Preliminary study started** (execution `13–23 Dec`)                                            |


---



## 3. Role Map in Deliverable 4 (`02–09 December`)


| Team Member   | Primary Focus in Sprint D4                                                                                                                                                                                                                                                                                             |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Francesco** | PostgreSQL 16 Primary–Replica streaming setup & AES-256-GCM field encryption; TOTP 2FA, password rotation & controlled doctor removal; 6-container Compose orchestration + NGINX TLS (`mkcert`) / rate limiting; late-2026 P0/P1 CVE patching, Docker Scout baseline audit, and D4 technical/security reports          |
| **Fabrizio**  | Two-phase atomic clinical workflow (**HMAC-SHA256** `pendingToken`) + mandatory non-dismissible GDPR/feedback modal + `7/7` automated unit tests; isolated `retraining-worker` container, Model Registry in-RAM `/reload` hot-swap, *Champion–Challenger* Promotion Gate, Admin Governance UI, and base web-app report |
| **Antonio**   | Deliverable 4 presentation & slide reviews, requirements/documentation consistency review, and preliminary Kubernetes cluster study (`Tasks F–H` preparation)                                                                                                                                                          |


Compared with D1–D2 (where Platform & SecOps hours were still untouched), Sprint D4 activated the **Platform & SecOps** track in parallel with full clinical backend hardening.

---



## 4. Actual Effort Reconstruction and Ex-Ante Comparison



### 4.1 Deliverable 4 Sprint Breakdown (`02–09 December`)

Effort figures represent team consuntivo ranges separated into **direct engineering/documentation hours** and **study/environment setup hours** (`~1–2 h` per member across Docker Desktop, PostgreSQL replication, `mkcert` CA trust, Docker Scout CLI, and K8s preparation):


| Activity / Work Package                                                                                                                                                | Contributors  | Hours        |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ------------ |
| PostgreSQL 16 Primary–Replica, AES-256-GCM, TOTP 2FA, doctor deletion, Compose + NGINX TLS & P0/P1 CVE patches                                                         | Francesco     | **~4–5 h**   |
| Docker Scout 5-image baseline execution, layer attribution analysis & D4 deliverable reports (`01`, `02`, `03`)                                                        | Francesco     | **~1 h**     |
| Atomic HMAC prediction/feedback workflow, unit tests (`7/7`), isolated `retraining-worker`, Model Registry hot-swap, Champion–Challenger gate & Admin Governance panel | Fabrizio      | **~4–5 h**   |
| D4 slide/documentation review & preliminary Kubernetes architecture/cluster study                                                                                      | Antonio       | **~3 h**     |
| Tooling study & local environment configuration (`~1–2 h` × 3 members: Docker Engine, PG streaming, `mkcert`, Scout CLI)                                               | All 3 members | **~3–6 h**   |
| **Deliverable 4 Sprint Total (**`02–09 Dec`**)**                                                                                                                       | **Full Team** | **~15–20 h** |


*Per-member D4 total:* Francesco **~6–8 h** · Fabrizio **~5–7 h** · Antonio **~4–5 h**.

### 4.2 Cumulative Consuntivo (`D1–D4`) vs. Ex-Ante Full-Project Budget


| Work Package (from D1 Plan)                                  | Ex-Ante Estimate (A–H) | Spent in D1–D2           | Spent in D4 (`02–09 Dec`)        | Cumulative Actual (`D1–D4`) | Remaining Work (`09–25 Dec`)          |
| ------------------------------------------------------------ | ---------------------- | ------------------------ | -------------------------------- | --------------------------- | ------------------------------------- |
| **ML Engineer (Task A)**                                     | `16–22 h`              | `~5–6 h` *(+2–3 h docs)* | *Included in worker/API*         | **~7–9 h**                  | Done (reused by worker)               |
| **App Developer (Task B)**                                   | `40–50 h`              | `~7–9 h`                 | **~6–8 h**                       | **~13–17 h**                | Done (production-hardened)            |
| **Platform & SecOps — Study**                                | `30–40 h`              | `0 h`                    | **~4–7 h** *(setup + K8s prep)*  | **~4–7 h**                  | K8s & `wrk` hands-on study            |
| **Platform — Task C (Docker)**                               | `10–14 h`              | `0 h`                    | **~2.5–3 h** *(incl. NGINX TLS)* | **~2.5–3 h**                | Done (6 containers)                   |
| **Platform — Tasks D+E (Scout/Patch)**                       | `12–16 h`              | `0 h`                    | **~1.5–2 h** *(P0/P1 + Before)*  | **~1.5–2 h**                | Task E2 *After* pass (`09–13 Dec`)    |
| **Platform — Tasks F+H (K8s + Ingress)**                     | `30–40 h`              | `0 h`                    | `0 h` *(execution)*              | **0 h**                     | Scheduled `13–20 Dec`                 |
| **Platform — Task G (**`wrk`**)**                            | `10–12 h`              | `0 h`                    | `0 h`                            | **0 h**                     | Scheduled `20–23 Dec`                 |
| **Cross-functional (Integration, Reports, Slides, AI Logs)** | `44–58 h`              | `~10–14 h`               | **~2–3 h**                       | **~12–17 h**                | Final K8s/`wrk` report & demo dry-run |
| **Project Total (Tasks A–H)**                                | **210–240 h**          | **~24–29 h**             | **~15–20 h**                     | **~39–49 h**                | **Tasks E2, F, G, H + Final Demo**    |


---



## 5. Scope and Productivity Variance Analysis



### 5.1 Positive Scope Variance (*"Designed → Implemented"* Promotions)

In Section 3 of the initial D1 estimate (`03_project implementation estimate`), strict scope pruning had been introduced as a risk mitigation against the `220 h` budget, explicitly deferring multi-service decomposition, DB replication, resource pooling, and continuous retraining to *"Architectural modeling only (not to be built)"*.

During Sprint D4, high implementation velocity allowed the team to **promote five major architectural mechanisms into verified, running software** without slipping a single day on the Gantt schedule:

1. **6-Container Microservice & Resource Pooling Topology (vs. planned minimal monolith):** separated `nginx`, `api`, `ml` (*Online Pool*, `1.0 CPU / 768M`), `retraining-worker` (*Batch Pool*, `1.0 CPU / 1G`), `postgres` primary, and `postgres-replica`.
2. **PostgreSQL 16 Streaming Replication & AES-256-GCM Encryption at Rest (vs. single unencrypted DB):** live WAL primary–replica streaming plus field-level AEAD encryption of patient names, 63-feature vectors, and TOTP secrets.
3. **TOTP 2FA & Atomic Two-Phase Clinical Integrity:** optional Authenticator 2FA (`RF-01` hardening) and **HMAC-SHA256** `pendingToken` binding predictions to mandatory immutable clinical feedback (`RF-11`).
4. **Asynchronous Retraining, Champion–Challenger Gate & Zero-Downtime RAM Hot-Swap (**`RF-17`**,** `RF-18`**,** `SD-03`**):** encrypted DB-only training (`0` CSVs in Docker images), 5-Fold CV promotion guard (`+1% F1`, max `2% PD Recall` drop), and thread-safe `/reload` from the `:ro` Model Registry.
5. **Early Delivery of NGINX HTTPS/TLS & Dual-Layer Rate Limiting (**`RF-22`**):** originally budgeted inside the `13–20 Dec` Kubernetes block (`Tasks F+H`), TLS termination (`mkcert`) and edge/login rate limiting (`10r/s` and `1r/s`) were pulled forward into Task C, substantially de-risking the upcoming Kubernetes Ingress setup.



### 5.2 Why Actual Hours (`~39–49 h`) Sit Well Below the Ex-Ante Budget (`210–240 h`)

Three concrete engineering factors explain the strong positive effort variance:

1. **Conservative ex-ante waterfall sizing vs. AI-assisted development (**`RNF-19`**):** The D1 estimate assumed manual boilerplate coding (`40–50 h` for Task B) and a `30–40 h` upfront theoretical study block before touching Docker or Kubernetes. In practice, AI-assisted code/config generation paired with rigorous human verification (`7/7` automated Node tests, manual CVE/lockfile auditing, live 6-container E2E testing, and Docker Scout forensic layer attribution) compressed implementation and troubleshooting time by roughly **3×**, while shifting team effort toward high-value architectural and security decisions.
2. **Zero integration rework from frozen D2 contracts:** Freezing `contracts/feature_schema.json` (63 ordered features) and `contracts/dataset_split.json` (57/15 split) at the end of D2 meant parallel branches by Francesco (`PostgreSQL + NGINX + P0/P1 CVE patches`) and Fabrizio (`atomic HMAC feedback + retraining-worker`) merged into `main` with **zero schema regressions**, saving most of the `20–28 h` cross-functional debugging buffer.
3. **Just-in-time operational learning (**`~1–2 h/member`**):** Rather than spending `30–40 h` in isolated pre-study, tooling configuration (`mkcert`, Postgres WAL standby, Docker Scout CLI) was learned incrementally alongside concrete tasks.

---



## 6. Revised Forecast to Completion (`09–25 December`)

Based on observed D1–D4 velocity (`~39–49 h` cumulative), the remaining calendar phases retain comfortable capacity margins well within the team's `~39 team-hours/week` ceiling:


| Upcoming Phase                                           | Calendar Window   | Original D1 Budget      | Revised Realistic Forecast | Key Deliverables                                                                                                                                                    |
| -------------------------------------------------------- | ----------------- | ----------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Task E2 — Container Hardening & Scout** `AFTER`        | `09–13 Dec`       | *(rem. of* `12–16 h`*)* | **~4–6 h**                 | `node:22-alpine` / `apt-get upgrade`, non-root `USER`, optional `/run/secrets/`, Scout `AFTER` delta table                                                          |
| **Tasks F + H — Multi-Node Kubernetes Deployment**       | `13–20 Dec`       | `30–40 h`               | **~12–18 h**               | `kind` multi-node cluster (`control-plane` + `online`/`batch` workers), Ingress TLS/rate-limit, `HPA` (ASL), `StatefulSet`, `PVC`, Pod self-healing demo (`RNF-08`) |
| **Task G —** `wrk` **Stress Testing & SLA Gap Analysis** | `20–23 Dec`       | `10–12 h`               | **~4–7 h**                 | Repeatable `wrk` throughput/latency scripts, HPA scaling observation, local vs. `5,000 req/min` SLA comparison                                                      |
| **Final Consolidation & Demo Dry-Runs**                  | `23–25 Dec`       | *(rem. of* `44–58 h`*)* | **~6–10 h**                | Final deliverable polish, AI logs check, timed `8–10 min` live demo rehearsals                                                                                      |
| **Projected Estimate at Completion (**`EAC`**)**         | `16 Nov – 25 Dec` | **210–240 h**           | **~65–90 h**               | **Full Tasks A–H + promoted architectural governance & security scope**                                                                                             |


**Process judgement:** Finishing the full A–H lifecycle (plus promoted retraining/replication/2FA scope) at an estimated `~65–90 person-hours` instead of `210–240 h` eliminates the capacity-deficit risk flagged in Deliverable 1 (`−15 / −45 h` over 5 weeks) and leaves a healthy safety buffer ahead of the `23–25 December` final demonstration for Kubernetes networking, `HPA`, and `wrk` tuning.

---



## 7. Traceability


| Document                                                                                 | Role                                                                             |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `docs/01_first_deliverable/03_project implementation estimate and effort calculation.md` | Ex-ante full-project A–H estimate (`210–240 h`)                                  |
| `docs/03_third_deliverable/01_effort and process variance D1-D2.md`                      | Intermediate ex-post variance for D1–D2 (`~24–29 h`)                             |
| `docs/04_fourth_deliverable/03_effort and process variance D4.md` *(this file)*          | Ex-post variance for Sprint D4 (`~15–20 h`, cumulative `~39–49 h`) & revised EAC |
| `docs/04_fourth_deliverable/03_gantt diagram after D4.png`                               | Updated visual Gantt chart as of `09 December 2026`                              |
| `docs/04_fourth_deliverable/01_web application and security report.md`                   | Technical & security implementation report (6-container runtime + P0/P1 patches) |
| `docs/04_fourth_deliverable/02_docker scout vulnerability report.md`                     | Docker Scout `BEFORE` vulnerability & layer attribution report (`RF-23`)         |


