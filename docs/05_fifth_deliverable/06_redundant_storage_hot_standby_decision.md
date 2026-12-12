# Deliverable 5 — Design Decision: Clinical DB Redundant Storage (Hot Standby)

## 1. Decision

**We keep the PostgreSQL primary and the streaming replica running concurrently** (hot standby) for the local Compose MVP and the planned Kubernetes manifests.

We **do not** adopt an active–passive model in which the replica process is stopped (or never started) at steady state and is only brought online when the primary fails, solely to save CPU/RAM.

Automatic failover / promotion of the replica remains **architectural** for the Compose MVP (no unsupervised split-brain risk). Continuity improvements (PVC recovery, optional read-fallback, operator-assisted promotion) are tracked separately in `05_remaining_microtasks.md` (C4b, C10b).

---

## 2. Alternatives considered

| Option | Steady state | On primary failure | Resource cost | RTO (qualitative) |
| --- | --- | --- | --- | --- |
| **A — Hot standby (chosen)** | Primary + replica both up; continuous WAL streaming | Replica already holds near-current state; promotion/read use is fast to demonstrate | Higher (second Postgres always on) | Lower |
| **B — Active–passive / cold-ish standby** | Primary only (or replica stopped) | Start replica, basebackup/catch-up, then promote | Lower at idle | Higher |
| **C — Single node only** | Primary only | Restore from backup | Lowest | Highest; weak redundancy story |

---

## 3. Motivation (why A)

### 3.1 Alignment with the project architecture

Deliverables D1–D2 describe a **Clinical & Identity DB (primary + replica)** under *Redundant Storage*, with recovery and continuity among the SLA drivers (availability target, switchover narrative). A continuously synchronized hot standby is the direct implementation of that pattern for a didactic MVP.

An idle/passive replica that is off until failure optimizes **cost**, not **demonstrable streaming redundancy**. Cost optimization is secondary on a local laptop demo and was never the primary non-functional driver for this datastore.

### 3.2 Verifiability and integration evidence

The integration suite and D4 procedures already assume a live standby:

- streaming / `pg_is_in_recovery()` checks;
- primary vs replica state comparison (`D-03` and related observe scripts);
- ciphertext and audit observations on both roles where applicable.

Switching to option B would invalidate or weaken those checks and force a redesign of compose healthchecks, docs, and demos for little academic gain.

### 3.3 Recovery time vs resource saving

With option A the replica already applies WAL; a failure demo focuses on **failover/read policy**, not on cold start + catch-up.

With option B the “saving” is mostly idle RAM/CPU of one container. On the course workstation that saving is small; the **RTO and narrative clarity** cost is large (bootstrap, lag, harder live demo).

### 3.4 Safety under Compose MVP constraints

We deliberately **do not** auto-promote the standby in Compose:

- avoids accidental dual-primary / split-brain without fencing;
- keeps the API on a single write URL (`DATABASE_URL` → primary);
- matches the D4 statement that automatic failover is out of scope for the local MVP.

Hot standby without auto-failover is therefore a **conscious trade-off**: always-warm redundancy for evidence and readiness, **manual/architectural** promotion until Kubernetes/operator procedures are defined.

### 3.5 What we explicitly reject

Using “passive storage to save resources” as the *primary* design rationale for this clinical DB would undercut:

- the redundant-storage story already published in architecture reports;
- the ability to show live replication lag/recovery state in the final demo;
- consistency with encrypted field checks on a second server.

If a future cloud deployment needed aggressive cost control, option B (or a managed HA SKU) can be revisited **with** an updated SLA and runbook—not by silently stopping the current replica.

---

## 4. Consequences

| Area | Implication |
| --- | --- |
| `deploy/docker-compose.yml` | Keep `postgres` + `postgres-replica` as always-on services with WAL streaming |
| Runtime API | Writes (and current reads) stay on primary; no split-brain |
| Docs / demo | Show both containers healthy; `SELECT pg_is_in_recovery()` on replica = true |
| K8s track | Prefer StatefulSet(+PVC) primary **and** a live replica role (or document an equivalent HA service); PVC delete-pod tests complement, not replace, streaming |
| Microtasks | Fault injection / optional read-fallback (`C4b`) build **on top of** hot standby, they do not replace it |

---

## 5. One-sentence summary (for slides / oral exam)

**We run primary and replica concurrently as a hot standby so redundancy is continuously verifiable and recovery-ready; we accept the extra local resource cost and keep automatic promotion out of the Compose MVP to avoid split-brain.**

---

## 6. Traceability

| Artifact | Role |
| --- | --- |
| `docs/02_second_deliverable/02_cloud architecture.md` | Redundant storage / DB primary–replica |
| `docs/04_fourth_deliverable/01_web application and security report.md` §7.1 | Hot standby; failover architectural only |
| `deploy/postgres/replica/docker-entrypoint-replica.sh` | `pg_basebackup` + `hot_standby=on` |
| `docs/05_fifth_deliverable/05_remaining_microtasks.md` | C4 / C4b / C10b follow-ups |

AI assistance was used to draft this decision record; human review remains required under **RNF-19**.
