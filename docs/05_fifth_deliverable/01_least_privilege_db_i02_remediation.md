# Deliverable 5 — Least-Privilege Database Role & Integration Baseline Remediation (`I-02`)

## 1. Purpose and scope

This note records the first remediation item from the **Deliverable 5** hardening track, driven by the isolated integration suite introduced on branch `Antonio` ([PR #8](https://github.com/fraws13/Parkinson-Classifier-Platform/pull/8)).

Among the seven intentional baseline failures reported by that suite, **`I-02`** asserts that the Clinical API must **not** connect to PostgreSQL as the bootstrap/superuser role, and must not retain elevated attributes (`SUPERUSER`, `CREATEDB`, `CREATEROLE`, `REPLICATION`, `BYPASSRLS`, schema/database creation rights, or privileged memberships).

The change set documented here implements a **bootstrap vs runtime** split for the Compose MVP:

| Concern | Role | Used by |
| --- | --- | --- |
| Cluster bootstrap / DDL / migrations | `POSTGRES_USER` (e.g. `user`) | one-shot `migrate` service |
| Online clinical DML | `APP_DB_USER` (default `parkinson_app`) | `api`, `retraining-worker` |

Out of scope for this document (tracked as subsequent D5 items): HTTP `403` ownership contract (`C-US-*`), Docker Scout *AFTER* / non-root slim images, and Kubernetes. Related D5 notes: `02_…` (D-02), `03_…` (D-05.LOGIN), `04_…` (D-05.PREDICT).

---

## 2. Baseline finding (`I-02`)

### Observation

Prior to this remediation, `deploy/docker-compose.yml` configured:

```text
DATABASE_URL=postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}
```

for both `api` and `retraining-worker`. The API image entrypoint was:

```dockerfile
CMD ["sh", "-c", "npx prisma migrate deploy && node src/server.js"]
```

Consequences:

1. **Privilege:** the long-lived API process authenticated as the database owner/superuser used for init and DDL.
2. **Lifecycle:** PID 1 was `sh`, so `SIGTERM` did not reach Node cleanly (related integration check **`X-05`**).
3. **Coupling:** schema migration and request serving shared one container lifecycle, preventing a DML-only runtime role.

The integration harness flags this via `observe-role.mjs` inside the API container and records `login_is_bootstrap` / elevated privilege bits under **`I-02`**.

### Requirement alignment

- **Defense-in-depth / least privilege** for the Clinical & Identity DB (architectural reports D1–D2; security narrative in D4).
- Integration suite documentation: default `--api-role bootstrap` reproduces the legacy failure; `--api-role application` expects a runtime login without schema-creation rights.

---

## 3. Design

```mermaid
sequenceDiagram
  participant PG as postgres (healthy)
  participant M as migrate (one-shot)
  participant API as api (PID 1 = node)
  participant W as retraining-worker

  PG->>PG: initdb.d creates replicator + parkinson_app (first volume only)
  M->>PG: CONNECT as POSTGRES_USER
  M->>PG: ensure APP_DB_USER + DEFAULT PRIVILEGES
  M->>PG: prisma migrate deploy (DDL)
  M->>PG: GRANT DML on ALL TABLES/SEQUENCES/FUNCTIONS
  M-->>API: service_completed_successfully
  API->>PG: CONNECT as parkinson_app (DML only)
  W->>PG: CONNECT as parkinson_app (DML only)
```

### Components added/updated

| Path | Role |
| --- | --- |
| `deploy/postgres/primary/01-create-app-role.sh` | First-boot creation of `APP_DB_USER` with `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`, `CONNECT` + schema `USAGE`, and `ALTER DEFAULT PRIVILEGES` for objects later created by `POSTGRES_USER`. |
| `deploy/api/migrate-and-grant.mjs` | Idempotent ensure-role + `prisma migrate deploy` + explicit `GRANT` on existing objects (covers volumes that never re-ran `initdb.d`). |
| `deploy/api/Dockerfile` | Copies the migrate helper; **`CMD ["node", "src/server.js"]`** so Node is PID 1. |
| `deploy/docker-compose.yml` | New `migrate` service; `api` / `retraining-worker` depend on `service_completed_successfully`; runtime `DATABASE_URL` uses `APP_DB_USER`. |
| `deploy/.env.example` | Documents `APP_DB_USER` / `APP_DB_PASSWORD`. |

### Why a one-shot `migrate` service

`initdb.d` scripts run **only** when the primary data directory is empty. Relying solely on them would break existing Compose volumes and local demos. The migrate job therefore:

1. creates/updates the app role even on warm volumes;
2. applies Prisma migrations with the bootstrap URL;
3. re-grants DML after every deploy so new tables from later migrations remain usable by `parkinson_app`.

---

## 4. Operator steps

1. Extend `deploy/.env` (from `.env.example`):

```env
APP_DB_USER=parkinson_app
APP_DB_PASSWORD=<strong unique secret>
```

2. Follow the [B4 startup procedure](container_hardening_b4_nginx.md#provision-and-start-a-local-demonstration) for the required external TLS volume and Compose settings. For an existing installation, validate the intended identity before restarting. Keep the same project name, volume name and override files on the following Compose commands.

3. Confirm migrate completed and API is healthy:

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps
docker compose -f deploy/docker-compose.yml --env-file deploy/.env logs migrate
```

4. Spot-check the runtime role from inside the API container (should show `parkinson_app`, non-superuser):

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env exec api \
  node --input-type=module -e "import pg from 'pg'; const c=new pg.Client({connectionString:process.env.DATABASE_URL}); await c.connect(); console.log(await c.query(`select current_user, session_user, rolsuper from pg_roles where rolname = current_user`)); await c.end();"
```

5. Optional — integration suite against candidate images:

```sh
python -B tests/integration/run.py run --mode manual --api-role application --strict
```

> **Note:** `--api-role application` is supported by the suite when the API image no longer requires DDL at process start. After this change, production Compose matches that model.

---

## 5. Risks and mitigations (observed during design)

| Risk | Failure mode | Mitigation in this change |
| --- | --- | --- |
| Warm volume skips `initdb.d` | Role missing → auth failures | `migrate-and-grant.mjs` creates/alters the role every run |
| Tables owned by bootstrap without GRANT | `permission denied for table "Patient"` while `/api/health` still passes | Post-migrate `GRANT … ON ALL TABLES/SEQUENCES/FUNCTIONS` |
| API starts before DDL | Prisma `P2021` relation does not exist | `depends_on: migrate: service_completed_successfully` |
| Only API switched to app role | Worker remains a privileged path | `retraining-worker` uses the same `APP_DB_*` URL |
| Shell PID 1 | `X-05` graceful stop fails | Runtime `CMD` is bare `node` |

---

## 6. Expected effect on the integration scorecard

| Check | Before (Antonio baseline) | After this remediation (target) |
| --- | --- | --- |
| `I-02` | FAIL — API login = bootstrap / elevated | PASS — distinct DML role, no elevated flags |
| `X-05` | FAIL — shell wrapper leaves Node running | Expected PASS once images are rebuilt (Node PID 1) |
| Other baseline FAILs (`C-US-*`) | Unchanged here | `D-02` / `D-05.*` → notes `02_…`–`04_…` |

Re-run both `manual` and `automatic` suite modes after rebuilding `parkinson-api:mvp` to confirm counters.

---

## 7. Residual work for Deliverable 5

1. **`C-US-01.B` / `C-US-02.A`** — return **403** on ownership denial per D2 stories (vs current generic 404).
2. Continue **Task E2** image slim/non-root + Docker Scout *AFTER*, then Kubernetes (`Tasks F–H`).

`D-02` → `02_…`. `D-05.LOGIN` → `03_…`. `D-05.PREDICT` → `04_prediction_denied_audit_d05_predict_remediation.md`.

---

## 8. Traceability

| Artifact | Reference |
| --- | --- |
| Integration suite & baseline table | `tests/integration/README.md`; PR #8 (`antespo9`) |
| Compose / migrate / role scripts | `deploy/docker-compose.yml`, `deploy/api/migrate-and-grant.mjs`, `deploy/postgres/primary/01-create-app-role.sh` |
| D2 ownership / audit contracts | `docs/02_second_deliverable/01_requirements and sequence diagrams.md` (`RF-05`, US-01.B, US-02.A) |
| D4 container security baseline | `docs/04_fourth_deliverable/01_web application and security report.md` |

AI assistance was used to draft and adapt this remediation; human review remains required under **RNF-19**.
