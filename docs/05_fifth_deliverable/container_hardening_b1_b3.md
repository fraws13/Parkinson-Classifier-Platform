# Deliverable 5 — Container Hardening for API, ML and Retraining (B1–B3)

**Contributor** — Antonio Esposito (antespo9), Platform & SecOps

**Evidence date** — 14 December 2026 · Linux/amd64 · Local Docker Compose

[Image provenance](#23-reproducibility-and-measured-artifacts) · [Registry migration](#31-registry-ownership-and-migration) · [Deploy and verify](#5-deploy-and-verify) · [Open findings](#6-security-findings-and-open-decisions)

## 1. Scope and acceptance

This note covers the three application images and the one-shot service that prepares the model registry. It records the results of Phases 3A, 3A-bis and 3B. The [D5 checklist](05_remaining_microtasks.md) defines the tasks in §4 and the deliverable criteria in §10.

| Task | Implementation and evidence | Status |
| --- | --- | --- |
| B1 · Clinical API | [API Dockerfile](../../deploy/api/Dockerfile), shared migration image, Alpine compatibility and dependency review | Human-approved and committed locally as `301c5ac` |
| B2 · Online inference | [ML Dockerfile](../../deploy/ml/Dockerfile), health, prediction, read-only registry and reload | Human-approved after independent AI-assisted technical review. Integration pending. |
| B3 · Batch retraining | [Worker Dockerfile](../../deploy/retraining/Dockerfile), [initializer](../../deploy/retraining/init_registry.py), [worker](../../py/worker/retrain_worker.py) and [Compose](../../deploy/docker-compose.yml) | Human-approved after independent AI-assisted technical review. Integration pending. |

**DoD-02 (D5 checklist, §10, second criterion).** B1–B3 supply the non-root application runtimes and supporting evidence. The criterion remains open until the official Scout AFTER covers the required images and the report compares them with the D4 BEFORE and explains residual findings (B6/B7).

| [D2 requirements](../02_second_deliverable/01_requirements%20and%20sequence%20diagrams.md) | Contribution and boundary |
| --- | --- |
| RF-21, RF-23 | Reproducible Docker targets, image identities and preliminary vulnerability evidence. Kubernetes and final security assessment remain separate. |
| RF-22, RNF-09, RNF-12 | NGINX remains the HTTPS entry point for application traffic. The API, ML and worker publish no host ports. The existing TLS, routing and rate-limit checks were preserved. |
| RF-02–RF-05 | [I-02 database privilege split](01_least_privilege_db_i02_remediation.md), [uniform ownership 404](08_ownership_denial_404_contract.md) and audit checks remain in force. |
| RF-13, RF-16–RF-19, RNF-07, RNF-13, RNF-17 | Versioned inference, isolated retraining, separate registry access and an observable model switch. The tests do not establish an availability SLA. |
| RNF-19 | Academic logs for [B1](../ai_logs/implementation/d5-b1-api-docker.md), [B2](../ai_logs/implementation/d5-b2-ml-docker.md) and [B3](../ai_logs/implementation/d5-b3-worker-docker.md). |

---

## 2. Image design and provenance

### 2.1 API and migration (B1)

The API uses `node:22-alpine`. The web and API stages run workspace-specific `npm ci` installs against the existing lockfile. Only the compiled UI crosses from the web build. The runtime keeps the API, generated Prisma client, migration files and helper, contracts, seed utilities and the API tests used by the integration runner. Web sources and bulk build tooling stay out.

| API image measured with Docker inspect `.Size` | Bytes | Layers |
| --- | ---: | ---: |
| Phase 2A-ter Debian reference, `parkinson-phase2ater-1fceb06-api:candidate` | 2,387,330,368 | 20 |
| Phase 3A Alpine candidate | 713,238,369 | 15 |

The reduction was **1,674,091,999 bytes (70.12%)**. Shared layers affect actual disk usage. The comparison used the earlier full Debian image. Debian slim was considered but was never benchmarked. Alpine met the size objective while keeping the native migration engine functional on the tested platform.

All stages inherit the same Alpine base after `apk upgrade --no-cache` and explicit OpenSSL installation. The tested combination was Node 22.24.0, Alpine 3.25.0, musl 1.2.6, OpenSSL 3.5.10 and Prisma 7.10.1. Client generation, the `schema-engine-linux-musl-openssl-3.0.x` engine, the PostgreSQL adapter and the Vite build worked without a glibc shim. Two isolated migration and seed passes exited 0 with six completed migrations each time.

The API install deliberately includes the current development dependency `prisma`. The same image runs `node migrate-and-grant.mjs`, which invokes the local CLI through `npx prisma migrate deploy`. Removing it would break offline bootstrap. Review any future API devDependency because it would enter this image too. The long-lived API starts `node src/server.js` directly so PID 1 receives SIGTERM and can close HTTP and disconnect Prisma.

### 2.2 ML and worker (B2/B3)

Both use `python:3.12-slim` (tested Python 3.12.16 on Debian 13.8). Debian's glibc supports the scientific wheels used by the approved pipeline. Moving these services to musl would require separate wheel and model compatibility checks. Both builds installed binary wheels only, ran `pip check` and removed the installed pip distribution. The initializer also removes pip. No compiler was added.

The [ML](../../requirements.txt) and [worker](../../deploy/retraining/requirements.txt) manifests were unchanged. Both images resolved pandas 2.3.3, NumPy 2.4.3, scikit-learn 1.8.0, Joblib 1.5.3 and SciPy 1.18.1. The input schema, shipped model, training algorithm and decision thresholds were preserved.

Each Python base runs `apt-get update` and an upgrade without recommended packages, then cleans the apt cache and package lists in the same layer. The uncached builds upgraded eight Debian packages, including libc and OpenSSL. Final builds reused that refreshed layer. The installed pip removal leaves the underlying base layers and Python's bundled bootstrap mechanism intact.

### 2.3 Reproducibility and measured artifacts

The Dockerfiles pin these multi-platform **base indexes**. Docker selects the platform manifest from the index.

| Base | Index digest |
| --- | --- |
| `node:22-alpine` | `sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498` |
| `python:3.12-slim` | `sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016` |

B1 was built from the proposed changes on `1fceb06` and later committed as `301c5ac`. Phase 3B reused the accepted API image by ID for migrations and both strict runs. The other three images came from the pending changes on top of `301c5ac`. The table lists local build tags and **resulting image IDs**. B2 and B3 have no commit yet.

| Local tag | Docker image ID | Bytes |
| --- | --- | ---: |
| `parkinson-phase3a-1fceb06-api:b1-7c74ae9cda` | `sha256:da7e61378b5f1218802331139395e957f4cee0c0b97d18fcda8b2dd4c001e534` | 713,238,369 |
| `parkinson-phase3b-301c5ac-ml:b2-55d20095-r2` | `sha256:57f0de89ae05f841584244b04c5283d7e4645812734d2275d46e3f247433a594` | 699,334,722 |
| `parkinson-phase3b-301c5ac-worker:b3-55d20095-r2` | `sha256:07432868a4e8921523c9886a4bbce631660b9abe8c66f3e31ee883d7e7658b04` | 720,573,534 |
| `parkinson-phase3b-301c5ac-registry:init-55d20095-r2` | `sha256:62dc89baf6a1195b9b955e2157a1aa08291c416021ef72d112c1d784dfdc04fd` | 224,929,815 |

Pinning fixes the starting image. OS repositories, transitive Python dependencies and build metadata can change. A cached upgrade can also miss newer fixes. Refresh the update layer during maintenance, record new IDs and repeat the native-engine, wheel and application checks when changing platforms or dependencies.

---

## 3. Runtime privileges and startup

| Service | Observed process / UID:GID | Filesystem and authority |
| --- | --- | --- |
| `api` | Node PID 1, `node` 1000:1000 | Root-owned application files. Tested `/app` paths were unwritable by Node. The root filesystem remains writable subject to Unix permissions. Uses the application DB role. |
| `migrate` | Same image and `node` account | Only this application-side bootstrap job receives the database owner role for schema changes and grants. |
| `ml` | Uvicorn PID 1, `appuser` 10001:10003 | Registry read-only. No DB credentials. 1 CPU, 768 MiB. |
| `retraining-worker` | Python PID 1, `appuser` 10002:10003 | Registry read-write. Uses `APP_DB_USER` (default `parkinson_app`) for DML. 1 CPU, 1 GiB. |
| `registry-init` | One-shot Python, 0:10003 | Sole writable data mount is the registry. No network, application credentials or Docker socket. |

ML and worker use separate accounts without login shells or home directories. Both drop all capabilities, set `no-new-privileges`, disable Python bytecode writes and run with read-only root filesystems. Each has a private 16 MiB `/tmp` tmpfs with `noexec,nosuid,nodev`. These settings apply to the two Python applications. Node had zero effective capabilities in the probe, but the API has no equivalent Compose filesystem restriction. Temporary scratch space does not implement B5 secret injection. Credentials still use the existing environment mechanism.

### 3.1 Registry ownership and migration

The named volume hides the image directory at `/app/model_registry`. Changing ownership during image construction cannot repair an already populated mount. The worker owns the directory (0750) and regular files (0640). GID 10003 allows ML to read files and traverse the directory. Its read-only mount independently blocks writes. The worker uses umask 0027. Its root-owned fallback file is group-readable at 0640 because `copy2` preserves the source mode when seeding.

The separate `registry-init` build target contains the metadata helper without the application code, models or scientific packages. It runs Python with `-I -B -S`, a read-only root filesystem and `no-new-privileges`. Compose drops all capabilities and adds back only `CHOWN` to transfer ownership and `FOWNER` to correct modes after transfer. This confines elevated access to the short initialization step. The service exits and has no restart policy beyond `restart: 'no'`.

1. **Before an upgrade**, stop all old writers and quiesce consumers. Confirm the project and dedicated volume identity. Make a restorable backup of the pointer, artifacts and metadata. Verify their provenance independently. Do not mount an unrelated directory or run competing writers.
2. **Fresh volume.** The helper prepares the directory. ML initially loads the packaged fallback. The worker copies it to `pipeline_baseline.joblib` and creates `active.json` when needed. Seeding alone does not force an ML reload.
3. **Legacy volume.** The helper requires a real mount and a flat layout owned by root or UID 10002. It accepts `active.json`, `active.json.tmp` and regular single-link `.joblib` files on the same filesystem. It validates entries before migration, opens relative to the directory without following links and rechecks file identity. It changes metadata only. Tests preserved the original pointer and model hashes, including a 0600 root-owned bundle.
4. **Failure.** A missing mount, unexpected owner, unrelated file, subdirectory, symlink or hard link blocks normal dependent startup. Check the mount and restore or reconcile the trusted backup offline. A metadata update interrupted partway is not transactional. Repeated initialization succeeded on a valid layout. Avoid recursive permission changes or bypassing dependencies.

The helper cannot identify a wrongly substituted volume by name or authenticate file contents. A compromised writer can still influence model loading. **B8 is open.** A SHA-256 version suffix identifies bytes but does not prove authorship. Only load independently trusted Joblib artifacts. See the [container compromise analysis](07_container_compromise_blast_radius.md).

### 3.2 Compose ordering

- Healthy `postgres` allows `migrate` to run. The replica starts separately after the primary is healthy.
- Successful `registry-init` allows `ml` to start. ML health and successful migrations gate `api`. NGINX waits for healthy API.
- The worker explicitly requires successful `registry-init` and `migrate` plus healthy ML. Both one-shot services should show `Exited (0)`. Check worker readiness separately because it has no Compose health check.

The ML health probe checks the HTTP response. Also inspect `model_loaded` and `model_version` before sending inference traffic. The normal deployment publishes NGINX on ports 80/443 and the two database ports on loopback. Keep the application services internal.

---

## 4. Worker lifecycle and measured results

### 4.1 Polling, promotion and reload

The [worker](../../py/worker/retrain_worker.py) polls every 5 s. A transaction claims the oldest available `PENDING` job with `FOR UPDATE SKIP LOCKED` and commits `RUNNING`. Training uses eligible TRAIN rows and validated manual cases, excluding TEST. The [API trigger policy](../../apps/api/src/services/retrainingService.js) controls **queue creation**. The worker's separate **promotion gate** compares champion and challenger on the same stratified folds.

Both conditions must hold. Challenger macro-F1 must reach champion macro-F1 **+ 0.01**, and PD recall must be at least champion recall **− 0.02**. No threshold override was used. A promotion fits and writes the new bundle, atomically replaces the pointer, calls `POST http://ml:8000/reload` and records `SUCCEEDED`. A valid rejection records `REJECTED` and keeps the champion. Processing errors have a separate `FAILED` path.

| Disposable Compose case | Macro-F1, old → new | PD recall, old → new | Outcome | Stop during work / idle |
| --- | --- | --- | --- | --- |
| Empty registry | 0.9623 → 1.0000 | 0.9750 → 1.0000 | SUCCEEDED | 3.155 / 0.567 s |
| Legacy files 0:10003 | 0.5110 → 0.9436 | 0.5500 → 0.9625 | SUCCEEDED | 2.711 / 0.567 s |
| Legacy directory and files 0:0 | 0.5110 → 0.9436 | 0.5500 → 0.9625 | SUCCEEDED | 2.500 / 0.689 s |
| Repeat project, first job | 0.9623 → 1.0000 | 0.9750 → 1.0000 | SUCCEEDED | 2.872 / 0.690 s |
| Same project and data, second job | 1.0000 → 1.0000 | 1.0000 → 1.0000 | REJECTED | Idle only, 0.707 s |

Each project had 160 encrypted synthetic TRAIN rows and one excluded TEST row. These scores exercise software behavior only. They provide no clinical accuracy evidence. The test inserted only pending jobs. Two worker logins preceded the fixture in each project. A database observer recorded the application role and transitions, and the audit action matched each outcome. Four promotions each triggered a successful reload. After the tie, the pointer, hashes and prediction were unchanged, `newModelVersion` was null and there was no additional reload.

### 4.2 Graceful shutdown

The old worker reproduced exit 137 after 10.292 s in a disposable idle-retry control with an unavailable database. Python was PID 1 with no SIGTERM handler. There was no OOM event. This predated the non-root transition.

The new handler sets a stop flag. Idle waits check it at most every 250 ms, preserving the 5 s DB poll interval. The worker rechecks after connecting and drains an in-flight claim through its normal terminal commit. Compose grants **60 s**. In each promotion test the Docker signal timestamp fell between the observer's `RUNNING` and terminal writes. The observer used `clock_timestamp()` because the application's `finishedAt` uses transaction-scoped `NOW()`. All tested ordinary stops exited 0. Restart preserved artifact hashes and created no duplicate transitions.

A blocked database operation, long training run or SIGKILL can still leave a `RUNNING` job or incomplete publication. Filesystem publication, ML reload and DB commit are separate operations. Before retrying, reconcile the job, active pointer, loaded version and audit record. There is no new automatic recovery or requeue mechanism.

---

## 5. Deploy and verify

For a normal local deployment, prepare the following inputs outside version control.

1. Use [deploy/.env.example](../../deploy/.env.example) to prepare `deploy/.env`. Supply distinct bootstrap, replication and application DB credentials. Use URL-safe passwords because Compose interpolates them into connection URLs.
2. Use [apps/api/.env.example](../../apps/api/.env.example) to prepare `apps/api/.env`. Set `FIELD_ENCRYPTION_KEY` to a base64 encoding of 32 random bytes for a **new** database. Keep the existing key when reopening encrypted data. Leave `RETRAIN_MIN_F1_DELTA` and `RETRAIN_MAX_RECALL_DROP` unset for the standard gate.
3. Compose points to tracked demonstration files in `deploy/nginx/certs/`. Never replace them with a private deployment key in the checkout. Use an external override to mount the intended certificate and key read-only at the same container targets. Keep secret values out of command output.
4. Set `project` to the intended Compose project name. Reuse an existing project **only after the migration precautions in §3.1**. Confirm that the configured image tags resolve to the intended builds. The default `:mvp` names do not select the measured images in §2.3 automatically.

Save this example outside the checkout. Set `tls_override` to its path and export `TLS_CERT_FILE` and `TLS_KEY_FILE` as absolute paths to the local files.

~~~yaml
services:
  nginx:
    volumes:
      - "${TLS_CERT_FILE:?}:/etc/nginx/certs/server.crt:ro"
      - "${TLS_KEY_FILE:?}:/etc/nginx/certs/server.key:ro"
~~~

With prepared images, run from the repository root. Include the same image override files on every command if using custom tags.

~~~bash
stack=(docker compose -p "$project" --env-file deploy/.env -f deploy/docker-compose.yml -f "$tls_override")
"${stack[@]}" config --quiet
"${stack[@]}" up -d --no-build --pull never
"${stack[@]}" ps -a
~~~

Check both one-shot exits and the healthy services before opening the configured HTTPS origin. Never publish full Compose config or container environments as evidence.

### 5.1 Isolated backend exercise

The following Bash example uses only a new local project, no host ports, no existing application env files and no seed dataset. Use a fresh shell, the repository root, a local Linux Docker engine, Compose with `!reset` support (tested version 5.8.1), OpenSSL and a local `postgres:16.16` image. Use only a trusted checkout. The hash below applies to this reviewed baseline.

~~~bash
set -euo pipefail
umask 077
expected=6d6b3549cf9f5a8906bdd6a459a412f61abaff49473547be8ea5c7c4d2aac9c7
printf '%s  models/pipeline.joblib\n' "$expected" | sha256sum -c -
run="b123-$(openssl rand -hex 8)"
scratch=$(mktemp -d)
api="$run-api:local"
ml="$run-ml:local"
worker="$run-worker:local"
init="$run-init:local"

# For a fresh build only. To reuse verified local images, instead assign
# the four references from section 2.3 above and skip these build lines.
docker build --no-cache -f deploy/api/Dockerfile -t "$api" .
docker build --no-cache -f deploy/ml/Dockerfile -t "$ml" .
docker build --no-cache -f deploy/retraining/Dockerfile -t "$worker" .
docker build -f deploy/retraining/Dockerfile --target registry-init -t "$init" .
docker image inspect --format '{{.Id}} {{.Size}} {{.Config.User}}' "$api" "$ml" "$worker" "$init"
~~~

Verify IDs against the table when reusing images. A new build needs its own recorded IDs. Continue in the same shell. Disable shell tracing and keep the following short-lived values private.

~~~bash
set +x
POSTGRES_USER=lab_owner
POSTGRES_DB="lab_$(openssl rand -hex 8)"
APP_DB_USER=parkinson_app
POSTGRES_PASSWORD=$(openssl rand -hex 24)
POSTGRES_REPLICATION_PASSWORD=$(openssl rand -hex 24)
APP_DB_PASSWORD=$(openssl rand -hex 24)
LAB_KEY=$(openssl rand -base64 32)
export POSTGRES_USER POSTGRES_DB APP_DB_USER POSTGRES_PASSWORD
export POSTGRES_REPLICATION_PASSWORD APP_DB_PASSWORD LAB_KEY
touch "$scratch/empty.env"
cat > "$scratch/lab.yml" <<YAML
services:
  postgres:
    ports: !reset []
  api:
    image: $api
    env_file: !reset []
    environment:
      FIELD_ENCRYPTION_KEY: \$LAB_KEY
  migrate:
    image: $api
    env_file: !reset []
  ml:
    image: $ml
  registry-init:
    image: $init
  retraining-worker:
    image: $worker
    env_file: !reset []
    environment:
      FIELD_ENCRYPTION_KEY: \$LAB_KEY
networks:
  default:
    internal: true
YAML
lab() {
  docker compose -p "$run" --env-file "$scratch/empty.env" \
    -f deploy/docker-compose.yml -f "$scratch/lab.yml" "$@"
}
lab config --quiet
lab up -d --no-build --pull never api retraining-worker
lab ps -a
~~~

Wait for API and ML health, worker readiness and the baseline pointer. The worker polls without a health check. Verify the running identities, initializer scope and mount access using narrow output filters.

~~~bash
docker inspect --format '{{.State.ExitCode}} {{.HostConfig.NetworkMode}} {{.HostConfig.CapAdd}} {{len .Mounts}}' \
  "$(lab ps -aq registry-init)"
for svc in api ml retraining-worker
do
  lab exec -T "$svc" grep -E '^(Name|Pid|Uid|Gid|CapEff|NoNewPrivs):' /proc/1/status
  docker inspect --format '{{.Image}} {{range .Mounts}}{{.Destination}} rw={{.RW}}{{end}}' "$(lab ps -q "$svc")"
done
lab exec -T api node -e 'fetch("http://127.0.0.1:3001/api/health").then(r=>console.log(r.status))'
lab exec -T ml python -B - <<'PY'
import json, os, urllib.request
from pathlib import Path
reg = Path("/app/model_registry")
assert os.statvfs(reg).f_flag & os.ST_RDONLY
pointer = json.loads((reg / "active.json").read_text())
def request(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request("http://127.0.0.1:8000/" + path, data,
                                 {"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=10) as response:
        print(path, response.status)
        return json.load(response)
health = request("health")
assert health["model_loaded"] and health["n_features"] == 63
assert request("reload", {})["model_version"] == pointer["model_version"]
names = json.loads(Path("contracts/feature_schema.json").read_text())["feature_names"]
result = request("predict", {"subject_id": 301, "features": dict.fromkeys(names, 0.25)})
assert set(result) == {"subject_id", "prediction", "label", "model_version"}
assert result["model_version"] == pointer["model_version"]
print(result["model_version"])
PY
~~~

The measured fresh run returned 200 on all three ML calls and reported `linear_svm_6d6b3549cf9f5a89`. Missing keys, unknown keys and all-null inputs each returned 400. A direct creation attempt in the ML mount failed with `EROFS`. Use the manual reload only for the initial trusted baseline. Observe the worker's subsequent hot-swap without forcing another reload.

### 5.2 Exercise the worker independently

Use the **empty lab database from §5.1 only**. This optional example recreates the fresh distribution with no clinical records. It bypasses the UI to isolate the worker, inserts only a pending request and leaves all transitions to the worker. Use the strict scenarios in §5.3 to exercise API queue creation.

~~~bash
lab exec -T retraining-worker python -B - "$POSTGRES_DB" <<'PY'
import base64, json, os, random, sys
from pathlib import Path
import psycopg
from psycopg.types.json import Jsonb
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

names = json.loads(Path("contracts/feature_schema.json").read_text())["feature_names"]
rng = random.Random(301)
cipher = AESGCM(base64.b64decode(os.environ["FIELD_ENCRYPTION_KEY"]))
def encrypted(row):
    iv = os.urandom(12)
    blob = cipher.encrypt(iv, json.dumps(row).encode(), None)
    segments = [base64.urlsafe_b64encode(v).decode().rstrip("=")
                for v in (iv, blob[-16:], blob[:-16])]
    return Jsonb("v1." + ".".join(segments))

with psycopg.connect(os.environ["DATABASE_URL"]) as db:
    identity = db.execute("SELECT current_database(), current_user").fetchone()
    if not sys.argv[1].startswith("lab_") or identity != (sys.argv[1], "parkinson_app"):
        raise SystemExit("Unexpected database or role")
    if db.execute('SELECT count(*) FROM "User"').fetchone()[0]:
        raise SystemExit("Expected an empty lab")
    db.execute("""INSERT INTO "User" (id,email,name,"passwordHash",role,"adminSlot") VALUES
      ('a','a@example.invalid','Lab','disabled','ADMIN',1),
      ('d','d@example.invalid','Lab','disabled','DOCTOR',NULL)""")
    for i in range(161):
        x = (i + 0.5) / 160
        row = {k: (x if j == 0 else rng.random()) for j, k in enumerate(names)}
        key = f"lab{i}"
        db.execute('INSERT INTO "Patient" (id,code,"doctorId","datasetSplit") VALUES (%s,%s,%s,%s)',
                   (key, key, "d", "TRAIN" if i < 160 else "TEST"))
        db.execute("""INSERT INTO "Assessment"
          (id,"patientId",features,"schemaVersion",source,"referenceLabel","createdAt")
          VALUES (%s,%s,%s,'1.0','SYNTHETIC',%s,now()+%s*interval '1 millisecond')""",
                   (key, key, encrypted(row), "H" if x < 0.5 else "PD", i))
    db.execute("""INSERT INTO "RetrainingJob"
      (id,status,"triggerReason","feedbackCount","errorRate") VALUES ('lab01','PENDING','MANUAL',0,0)""")
PY
~~~

Repeat the following reads until the job reaches a terminal state. A fast transition can be missed between samples. A job that stays PENDING provides no processing evidence.

~~~bash
lab exec -T postgres psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c \
  'SELECT status,"startedAt","finishedAt","datasetSize",promoted,"championScore","challengerScore","newModelVersion" FROM "RetrainingJob" ORDER BY "createdAt"'
lab exec -T ml python -B -c 'import urllib.request as u
print(u.urlopen("http://127.0.0.1:8000/health",timeout=5).read().decode())'
lab exec -T ml sh -c 'stat -c "%u:%g %a %n" model_registry model_registry/* && sha256sum model_registry/*'
~~~

Compare dataset size (160), scores and outcome. For SUCCEEDED, match the DB version to ML health and the first 16 hex digits of the newly active bundle's SHA-256. For a repeat, after completion insert only another pending job with a distinct ID on the same data. The measured tie retained the previous version and file hashes. Inspect any FAILED result separately. To check idle shutdown, use `lab stop retraining-worker` and `lab ps -a`. For a busy stop, use a separate disposable run and stop only the worker once RUNNING is observed, keeping ML and PostgreSQL up.

After verifying the generated project name and volume ownership, remove **only this disposable project** with `lab down --volumes`. Do not use volume removal on an existing deployment. Keep the image variables for §5.3, then close the temporary shell to discard exported values.

### 5.3 Strict regression coverage

Use the [integration runner prerequisites](../../tests/integration/README.md) and supply `EDGE_IMAGE` as a compatible local NGINX tag and `CHROMIUM` as the browser executable. Git, Python, OpenSSL and Node must be on PATH. Use the verified API and ML references from §5.1.

~~~bash
python -B -m unittest discover -s tests/integration -p test_reliability.py -v
args=(--strict --remove --api-role application --api-image "$api" --ml-image "$ml"
      --edge-image "$EDGE_IMAGE" --postgres-image postgres:16.16 --browser "$CHROMIUM"
      --output "$scratch/results")
python -B tests/integration/run.py run --mode manual --unit-tests "${args[@]}"
python -B tests/integration/run.py run --mode automatic "${args[@]}"
~~~

| Recorded results in both Phase 3A and final Phase 3B | PASS | FAIL | BLOCKED | SKIPPED | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Manual strict, including npm and Chromium | 45 | 0 | 0 | 3 | 0 |
| Automatic strict, including Chromium | 44 | 0 | 0 | 3 | 0 |

npm unit tests and runner reliability each passed 15/15 with exit 0. Chromium passed login, dashboard, retraining status and logout in both modes. S-10 (natural MFA expiry), S-11 (targeted exploit reproduction) and S-13 (one-hour session expiry) were skipped in each. The API returned 200 on `/api/health`, preserved generic 404 ownership denials and stopped within the 7 s X-05 window.

Phase 3A paired the accepted API with the baseline ML image. Phase 3B paired that same API ID with the final ML ID in §2.3. The runner mounts the verified model, overrides ML to 65532:65532 and omits the worker. It expects one PENDING job on primary and replica and an empty registry. The separate deployment tests used the image-default users, real worker and bundled model. Only those tests establish the worker results in §4.

---

## 6. Security findings and open decisions

### 6.1 API dependency findings (Phase 3A-bis)

Both `npm audit` views for the API workspace (`--include=dev` and `--omit=dev`) completed with exit 1 and identical results on the accepted image. The four package entries comprise **1 Critical and 3 High**. The historical Debian image had the same installed versions and lockfile. B1 changed the container packaging without resolving these findings.

| Package | Recorded finding | Pending treatment |
| --- | --- | --- |
| `cross-spawn` 7.0.6 | Critical. Three Windows-specific advisories aggregated under one entry. Included via Prisma development tooling. | Review a compatible 7.x lockfile refresh. The Phase 3A-bis proposal was 7.1.2. The copy bundled with npm needs separate image maintenance. |
| `effect` 3.20.0 | High. Imported via Prisma configuration. | Prefer a compatible Prisma update resolving Effect ≥3.22.1. A scoped override requires approval and compatibility testing. |
| `@prisma/config` and `prisma` 7.10.1 | Two High entries inherited from the Effect chain. | Review the parent pin together with the CLI, client and adapter. Avoid an automatic major downgrade. |

The installed Prisma CLI also satisfies the optional peer of `@prisma/client`, so omitting development dependencies from the audit still showed these paths. The two inherited findings add no independent advisories. The Linux application import probe did not load the four packages. The configuration probe did load Effect. HTTP reachability was not established. Windows development workflows remain relevant. No dependency change or risk waiver was approved through B1.

### 6.2 Preliminary image scans (Phase 3B)

Docker Scout 1.28.0 reported the following **per image** on the three final local Python targets. These observations exclude the API and are separate from the npm counts.

| Scope | Critical | High | Medium | Low | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Each of ML, worker and registry-init | 0 | 1 | 1 | 27 | 29 |

Scout attributed the 29 entries to 13 Debian packages and listed no fixed version for them at scan time. The six earlier pip findings disappeared after removal of the installed distribution. The High entry mapped to [Perl CVE-2026-148636](https://security-tracker.debian.org/tracker/CVE-2026-148636). The installed package was `perl-base` and the search under `/usr` found no `CPAN/Meta/YAML.pm`, so applicability needs review. The Medium [tar CVE-2025-45582](https://security-tracker.debian.org/tracker/CVE-2025-45582) is disputed. Both remain in the counts.

**These are preliminary observations.** B6 must supply the official AFTER and B7 the comparison and residual-risk rationale for RF-23. The scan does not establish complete remediation.

---

## 7. Integration implications

**Kubernetes.** Carry the numeric identities, read-only roots for ML/worker, dropped capabilities, disabled privilege escalation, bounded temporary storage and separate resource limits into the future workload design. Select storage that supports the required reader/writer placement and ownership semantics. Mount the registry read-only for ML and read-write for the single publisher. Coordinate one ownership migration before consumers start, subject to cluster policy. A shared `fsGroup` alone cannot guarantee the owner and file modes. Preserve the separate DB bootstrap and readiness checks. The current poll loop is long-lived, so a finite batch Job needs an explicit completion contract. Size termination grace against measured workloads. With several ML replicas, verify the loaded version on every replica after publication. A request to one service endpoint does not demonstrate fleet-wide reload.

**Parallel demo.** Francesco's `9820e38` adds a promotion demo override, helper, runbook and score deltas. The service name, score fields and reload path remain compatible. The helper can recreate the worker with `--no-deps`. Complete normal initialization first and retain the same project and image selection. Isolate demo data and permissive overrides from acceptance, then restore and verify the normal gate. None of the recorded worker results used the demo override. The parallel commit was not incorporated.

## 8. Measured effort and review boundary

| Activity | Recorded elapsed time | Measurement boundary |
| --- | ---: | --- |
| Phase 3A · B1 | 10 min 07 s | Environment check through bundle preparation, including build and test waits |
| Phase 3A-bis · dependency review | 14.96 s and 5.81 s | Only the two npm audit commands were timed here. No full-session duration is available. |
| Phase 3B · B2/B3 | 22 min 46.6 s | Recorded working interval through technical reporting, excluding final packaging |

These are AI-assisted wall-clock intervals and machine timings. Some operations overlapped. **Actual human person-hours were not measured.** The figures exclude independent review and this documentation closure. They must not be booked as human labor.

AI assistance was used to consolidate the implementation and verification records (RNF-19). B2/B3 were accepted by Antonio Esposito on 14 December 2026 following independent AI-assisted technical review. Integration remains pending.
