# Deliverable 5 — Blast Radius per Container Compromise

## 1. Purpose and assumptions

This note answers: **if a threat agent already has code execution (or equivalent shell) inside one container of the Compose MVP, what can they damage?**

Assumptions (worst reasonable case for that container alone):

- Attacker controls the **process user** inside that container (today often still root until Task E2 non-root completes).
- Attacker can read the container filesystem, environment, and mounted volumes visible to that service.
- Attacker can open outbound connections allowed by the Compose network (default bridge: services can reach each other by name unless further restricted).
- Attacker does **not** automatically get the Docker socket or the host kernel (those are separate privilege-escalation paths, noted as residual).

Scope: the six long-lived runtime roles — `nginx`, `api`, `ml`, `retraining-worker`, `postgres`, `postgres-replica` — plus the shared `model_registry` volume. The one-shot `migrate` container is omitted (short-lived; compromise window is deploy-time).

This feeds CSA/CCM work in `05_remaining_microtasks.md` (**E5**) and motivates NetworkPolicy, secrets-in-tmpfs, and non-root (**B5**, **C9**).

---

## 2. Summary matrix

| Compromised container | Confidentiality | Integrity | Availability | Lateral / privilege notes |
| --- | --- | --- | --- | --- |
| **nginx** | TLS private key; all HTTP(S) traffic in clear after terminate; session cookies in flight | Rewrite / inject responses; strip security headers; weaken rate limits | DoS edge; block clinical access | Pivot to `api:3001` as trusted peer on internal net |
| **api** | **Highest clinical impact:** DB DML creds, `FIELD_ENCRYPTION_KEY`, sessions, decrypted PHI in RAM, audit ability | Forge patients/predictions/feedback; corrupt audit; abuse admin APIs if session stolen | Kill Node; lock accounts via rate logic abuse | Call `ml`; full DML on primary via `parkinson_app` |
| **ml** | Feature vectors in request RAM; in-memory model weights (no patient IDs in registry by design) | Poison/replace loaded model in RAM; false H/PD labels | Stop inference → API predict fails | `POST /reload` if reachable; limited DB access **none** today |
| **retraining-worker** | App DB DML + encryption key (same class as API); training rows decrypted in RAM | Write malicious `.joblib` + `active.json`; trigger `/reload` → fleet-wide wrong model | CPU/mem DoS batch pool; block retraining | **Write** `model_registry`; influence online path via reload |
| **postgres** (primary) | **Full datastore** (ciphertext columns still need key; metadata/ownership/audit clear) | Arbitrary SQL as bootstrap/superuser-class role; destroy DB | Drop data; stop service | Replication credentials; feed poisoned WAL to replica |
| **postgres-replica** | Same data content as primary (asynchronous lag) | Limited (read-only recovery); corruption of replica files | Break read demos / future read-fallback | Less write power than primary; still mass disclosure of stored bytes |

Legend: impact assumes current MVP wiring (`DATABASE_URL` app role on api/worker; encryption at rest for name/features/feedbackNote/TOTP; API not published on host).

---

## 3. Per-container analysis

### 3.1 `nginx` (perimeter)

**What the attacker sees**

- Host-published `:80`/`:443`; TLS cert/key mounted under `/etc/nginx/certs`.
- Ability to reverse-proxy to `api:3001` on the internal network.

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Steal `server.key` → MITM if clients keep trusting the local CA; sniff cookies and clinical JSON after TLS termination |
| I | Inject malicious JS/HTML into UI responses; disable or loosen `limit_req`; strip CSP/HSTS |
| A | Infinite loops / connection exhaustion at edge; block all doctors |

**What they should *not* get directly**

- Postgres credentials or `FIELD_ENCRYPTION_KEY` (not in this image).
- Model registry files.

**Mitigations already / planned**

- Sole public entry (RF-22); api/ml not on host ports.
- Rate limit + body size caps.
- Planned: non-root/`nginx-unprivileged`, Scout AFTER, NetworkPolicy edge→api only (**C9**).

---

### 3.2 `api` (Clinical Core & Auth) — critical

**What the attacker sees**

- `DATABASE_URL` as **`parkinson_app`** (DML, post `I-02` — not bootstrap DDL if remediated correctly).
- `FIELD_ENCRYPTION_KEY` (today often via env / `apps/api/.env` → decrypt PHI at will).
- Session issuance, RBAC, ownership checks, audit writers, call to `ml:8000`.

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Decrypt `Patient.name`, `Assessment.features`, `feedbackNote`, TOTP secrets; exfiltrate via SELECT; steal live sessions |
| I | Create/transfer/delete patients; fake predictions/feedback; insert false `LOGIN_OK` / omit denials; change retraining policy / trigger jobs (admin paths if credentials forged) |
| A | Crash process; mass lockouts; poison queues |

**Blast radius note**

This is the **worst single application compromise**: encryption-at-rest does not protect against an attacker who holds the key **and** DML inside the trust boundary. Least privilege (`I-02`) limits DDL/superuser damage but not clinical DML.

**Mitigations**

- Done: app DB role, audit denials, field crypto, ownership checks, Origin checks, helmet, Zod.
- Planned: secrets via `*_FILE`/tmpfs (**B5**), non-root (**B1**), NetworkPolicy, ZAP headers (**F3**).

---

### 3.3 `ml` (online inference)

**What the attacker sees**

- In-RAM champion model; `/predict` and `/reload` HTTP API on the internal network.
- Read-only `model_registry` mount (no patient IDs in artifacts by design).

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Transient feature payloads for in-flight predicts; model IP (weights), not EHR identity store |
| I | Alter scores/labels for all subsequent predicts until restart/reload; if `/reload` abused with a bad file already on the volume, persist wrong champion |
| A | Kill Uvicorn → clinical predict path fails closed (no fake stub classes) |

**What they should *not* get directly**

- `FIELD_ENCRYPTION_KEY` / Postgres URL (not wired into ML image).

**Architectural benefit**

Compromise of ML **does not equal** identity DB breach (registry/DB separation from D2). Integrity of **clinical decisions** is still high-impact (wrong PD/H).

---

### 3.4 `retraining-worker` (batch pool)

**What the attacker sees**

- Same class of secrets as API: DB app URL + encryption key (decrypt training rows in RAM).
- **Read-write** `model_registry`; ability to call `ML_RELOAD_URL`.

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Bulk decrypt of training assessments/labels used for fit |
| I | Plant backdoored `.joblib`, flip `active.json`, force reload → **online integrity failure** |
| A | Saturate batch CPU/RAM; corrupt registry files |

**Blast radius note**

Worker compromise combines **data confidentiality** (like API) with **model supply-chain** power (stronger than ML alone). Isolation of resource limits does not stop a malicious writer to the shared volume.

**Mitigations**

- Champion–Challenger gate (honest worker); CSV-free images; planned joblib HMAC (**B8**), non-root, rw only on registry.

---

### 3.5 `postgres` (primary)

**What the attacker sees**

- Full cluster data files; roles (bootstrap + `parkinson_app` + `replicator`); cleartext columns (codes, labels, audit actions, ownership) and AEAD ciphertext blobs.

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Exfiltrate all rows; ciphertext useless without key **unless** attacker also steals key from api/worker/env |
| I | As superuser/owner: DROP, tamper audit, create backdoor roles, disable constraints |
| A | `pg_terminate`, delete PVC/volume data, stop primary → app hard down |

**Mitigations**

- Host bind `127.0.0.1` only; app role least privilege for runtime; field encryption; planned secrets tmpfs; replica for redundancy (not auto-failover).

---

### 3.6 `postgres-replica` (hot standby)

**What the attacker sees**

- Same logical dataset (lag aside); recovery configuration; replication user material as configured.

**Damages**

| Type | Concrete impact |
| --- | --- |
| C | Same disclosure potential as primary for stored bytes |
| I | Harder to alter primary through replica (read-only recovery); can sabotage local replica data |
| A | Break standby demos / future read-fallback; force rebuild from basebackup |

**Design note**

Keeping the replica **always on** (see `06_redundant_storage_hot_standby_decision.md`) increases the **confidentiality** attack surface by one live copy; it decreases **availability** RTO. That trade-off is accepted for verifiability; it does **not** justify storing the encryption key on the DB nodes.

---

## 4. Cross-cutting residual risks (any container)

1. **Secrets in environment** — visible to `docker inspect` / `/proc/*/environ` if not moved to tmpfs files (**B5**).
2. **Root process** — easier breakout attempts until non-root USER (**B1–B4**).
3. **Flat Compose network** — nginx compromise can speak to api; api to ml/db; tighten with NetworkPolicy on K8s (**C9**).
4. **Shared `model_registry`** — worker write is a trust boundary for ML integrity (**B8**).
5. **No assumption of host isolation** — if the attacker escapes to the Docker host, blast radius becomes **all containers + volumes**.

---

## 5. Priority order if “one container will fall”

For risk treatment / CCM mapping:

1. Harden and monitor **`api`** and **`retraining-worker`** (key + DML + optional registry write).
2. Harden **`postgres`** (backups, least privilege, no key on DB).
3. Lock **`nginx`** (TLS keys, rate limit, headers).
4. Contain **`ml`** (no DB creds; sign models; restrict `/reload`).
5. Accept **`postgres-replica`** as second confidentiality copy; protect volume ACLs equally.

---

## 6. Traceability

| Artifact | Link |
| --- | --- |
| Compose inventory | `deploy/docker-compose.yml` |
| I-02 app role | `01_least_privilege_db_i02_remediation.md` |
| Field crypto | `02_feedback_note_encryption_d02_remediation.md` |
| Hot standby decision | `06_redundant_storage_hot_standby_decision.md` |
| Follow-up microtasks | `05_remaining_microtasks.md` (B5, B8, C9, E5, F*) |
| Threat pairs (architecture) | `docs/02_second_deliverable/02_cloud architecture.md` §4.3 |

AI assistance was used to draft this blast-radius note; human review remains required under **RNF-19**.
