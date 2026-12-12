# Web Application & Security — Technical Report

## 1. Scope and implementation boundary

Having defined the logical architecture and reference models in the preceding deliverables, this document details the concrete technical implementation of the system. At this stage, abstract cloud architecture patterns — **Workload Distribution**, **Redundant Storage**, and **Resource Pooling** — are translated into executable software components.

The working branch contains a containerized local MVP (**6 containers**) for the Parkinson's Disease classification SaaS described in the architectural deliverables. The web application comprises a React frontend, a Node.js/Express backend, a PostgreSQL database cluster (primary + streaming replica) accessed via Prisma, a Python FastAPI service for synchronous ML inference (*Online Pool*) supporting zero-downtime in-RAM hot-swapping from a shared Model Registry, and an isolated Python worker for asynchronous retraining (*Batch Pool*, RF-17 / SD-03). Local startup, database migrations, and verification procedures are covered within this document (Sections 7.5, 9, and 10).

The application implements two strict roles:

- **System administrator**: registers doctors, monitors the operational dashboard, governs asynchronous retraining policies and jobs (reviewing side-by-side *Champion vs. Challenger* evaluation metrics without ever accessing cleartext patient names or clinical features), manages patient–doctor ownership, and executes atomic patient transfers.
- **Doctor**: views only currently assigned operational patients, creates manual patient records, imports test measurements from JSON, inspects the three graphomotor task sections, executes the atomic *Predict → Mandatory Feedback* workflow (single prediction per assessment cryptographically bound to immutable clinical feedback, RF-11), and consults the patient prediction timeline (RF-12).

The demonstration runtime executes on Docker Compose across 6 containers behind an NGINX reverse proxy providing TLS termination (locally trusted `mkcert` CA certificate) and rate limiting (RF-22). A baseline container vulnerability assessment (`docker scout quickview` and Software Composition Analysis) was conducted across the stack images, followed by the application of late-2026 P0/P1 security patches (Section 8.1). Explicitly out of scope for the local Compose MVP (mapped to the subsequent orchestration milestone) are: Kubernetes deployment (`Ingress`, `Deployments + HPA`, `batch/v1 Job`, `PVC`, `StatefulSet`), East–West mTLS via service mesh, managed cloud WAF, full rebuild onto non-root `slim` runtime bases, `wrk` load benchmarks, and automatic PostgreSQL replica failover.

Every microservice described in the following sections (Frontend UI, Clinical Core & Auth, ML Inference + Model Registry, Asynchronous Retraining Worker, Clinical DB) is containerized with Docker. This architectural choice directly addresses the industry challenge known as the *"Matrix from Hell"* — the combinatorial complexity arising when deploying multiple applications (each with distinct runtime dependencies) across heterogeneous hardware or operating-system environments. Without containerization, the compatibility matrix ($N\text{ applications} \times M\text{ environments}$) quickly becomes unmanageable, leading to library conflicts and configuration drift. Docker resolves this by encapsulating each service and its exact dependency tree into a standardized unit (container). Each service in the project defines a dedicated `Dockerfile` (multi-stage where appropriate) built from lean base images and installing strictly required packages to minimize the attack surface.

## 2. High-level architecture

The Docker Compose stack (`deploy/docker-compose.yml`) decomposes the system into **6 single-responsibility containers** with explicit CPU and RAM resource limits physically isolating synchronous clinical traffic from batch model retraining:

```mermaid
flowchart TD
  Browser["Browser (Doctor / Admin)"]

  subgraph EDGE["Public Perimeter (:80, :443)"]
    Nginx["(1) nginx - NGINX 1.30.8-alpine · TLS 1.2/1.3 (mkcert) · Rate Limit"]
  end

  subgraph ONLINE["Online Pool (Internal Network)"]
    API["(2) api - Node/Express + React UI (:3001) · RBAC · TOTP · AES-256-GCM · HMAC"]
    ML["(3) ml - FastAPI Inference (:8000) · /predict & /reload · 1.0 CPU / 768M"]
  end

  subgraph BATCH["Batch Pool (Isolated Compute)"]
    Worker["(4) retraining-worker - 5-Fold CV & Champion-Challenger · RAM Decrypt · 1.0 CPU / 1G"]
  end

  subgraph DATA["Persistence & Model Registry"]
    PG[("(5) postgres 16.16 Primary R/W (127.0.0.1:5432)")]
    PGRep[("(6) postgres-replica 16.16 RO (127.0.0.1:5433)")]
    Registry[("model_registry volume (active.json + *.joblib · zero IDs)")]
  end

  Browser -->|"HTTPS :443 (:80 -> 301, max 64k)"| Nginx
  Nginx -->|"HTTP (trust proxy 1 hop)"| API
  API -->|"HTTP :8000 /predict"| ML
  API -->|"Prisma (pg)"| PG
  PG -->|"WAL streaming"| PGRep
  ML -.->|"mount :ro"| Registry
  Worker -->|"reads encrypted PG16"| PG
  Worker -->|"mount :rw (publish)"| Registry
  Worker -.->|"POST /reload (hot-swap)"| ML
```



Trust boundaries and least-privilege isolation:

- **Single application entry point**: only `nginx` publishes web ports on the host (`80`, `443`); `api` (`3001`) and `ml` (`8000`) use `expose` exclusively on the internal Compose network, while PostgreSQL binds `5432`/`5433` strictly to the host loopback interface (`127.0.0.1`) for local administrative tooling.
- **Least-privilege shared** `model_registry` **volume**: mounted read-only (`:ro`) on `ml` and read-write (`:rw`) solely on `retraining-worker`; it stores only versioned `.joblib` bundles and the `active.json` pointer, with **zero patient identifiers**.
- **Physical Resource Pooling**: `ml` runs under dedicated online quotas (`cpus: '1.0'`, `memory: 768M`) decoupled from `retraining-worker` (`cpus: '1.0'`, `memory: 1G`), preventing noisy-neighbor CPU/RAM contention during cross-validation.
- **Data-free container images**: `X_train.csv` and `y_train.csv` (`data/` and `PaHaW/`) are excluded via `.dockerignore` and never copied into `deploy/retraining/Dockerfile`; the worker queries encrypted records directly from PostgreSQL and decrypts them strictly in RAM.

During standalone development without Compose, Vite can proxy HTTP requests to the local API; in the RF-22 Compose demonstration, the browser communicates exclusively with NGINX over `https://127.0.0.1`.

The frontend never calls the Python service directly. Node validates the authenticated session, verifies current doctor–patient ownership, and enforces persistence rules for assessments and prediction results before returning any data to the browser.

The backend follows a layered request pipeline:

```text
Route → authentication / role middleware → controller → service → Prisma
```

The service layer receives the database client through dependency injection, keeping data access testable against isolated temporary/mock databases and keeping authorization checks co-located with clinical queries. Ownership is never enforced solely in the UI.

The repository uses npm workspaces: `apps/web` contains the React/Vite frontend and `apps/api` contains the Node/Express backend.

## 3. Repository organization

```text
apps/web/
  src/
    main.jsx                    React entry point, base CSS, and local fonts
    App.jsx                     Session state and page routing
    components/                 UI primitives, AssessmentForm, ConsentGate, feedback, timeline
    layouts/                    WorkspaceLayout: sidebar, header, footer
    pages/
      LoginPage.jsx             Login + TOTP verification step
      AccountPage.jsx           Password change + TOTP enrollment
      admin/                    Dashboard, doctors, and assignments
      doctor/                   Patient list and patient detail
    hooks/                      Live polling hook
    services/                   Frontend HTTP client
    utils/                      Formatting, feature labels, and JSON import
    styles/                     Theme tokens, components, workspace, and login CSS

apps/api/
  src/
    server.js                   HTTP server, PostgreSQL bootstrap, static frontend serving
    app.js                      Express composition root
    routes/                     Endpoint definitions
    controllers/                HTTP request and response handling
    services/                   Domain logic and database transactions
    middleware/                 Session, role, origin, and error handling
    security/                   Field crypto (AES-GCM), TOTP helpers, HMAC pending token
    validators/                 Zod request validation (incl. mandatory feedback rules)
    db/                         Prisma client instantiation (pg adapter)
    telemetry/                  Process-local latency observations
  prisma/
    schema.prisma               PostgreSQL data model (incl. RetrainingPolicy / RetrainingJob)
    migrations/                 Versioned SQL migrations, constraints, triggers, ML governance
    seed.js                     Initial accounts and 72 demo subjects
    configure-demo.js           Explicit local demo credential setup
  test/                         AES-256-GCM and clinical atomicity/immutability unit tests

py/
  api/api_predict.py            FastAPI prediction + in-RAM hot-swap (/reload) from Model Registry
  worker/retrain_worker.py      Asynchronous retraining worker and Champion-Challenger gate
  train.py                      Offline ML pipeline and model bundle creation
  prepare_demo.py               Reproducible local model reconstruction

deploy/
  docker-compose.yml            6 containers: NGINX + api + ml + retraining-worker + PG primary/replica
  nginx/                        TLS termination (1.30.8-alpine), rate limiting, reverse proxy
  api/Dockerfile
  ml/Dockerfile
  retraining/                   Dockerfile + requirements.txt for the isolated batch worker

contracts/
  feature_schema.json           Shared 63-feature contract
  dataset_split.json            Reconstructed train/test subject split

examples/
  manual-patient-test-example.json
```



## 4. Frontend implementation



### 4.1 Authentication and workspace layout

`App.jsx` verifies the active session via `/api/auth/me`. Unauthenticated visitors are presented with the login screen. Authenticated users enter a role-specific workspace that includes the **Account** page. Login accepts either the username or the email address of existing accounts.

The frontend never stores passwords and never makes authorization decisions. Client-side navigation is purely presentational: every protected operation is re-validated on the backend.

If an account has TOTP enabled, submitting valid username/password credentials transitions the UI to the **2FA Verification** step (6-digit code) before granting workspace access. `POST /api/auth/login` returns `requiresTotp` and `challengeToken`; the session cookie is issued only after `POST /api/auth/login/totp` succeeds. Each TOTP challenge expires after 5 minutes.

The workspace provides:

- role-specific navigation (including Account);
- authenticated user summary;
- session logout;
- responsive layout;
- explicit notices identifying demo data and uncertified SLA targets.



### 4.2 Administrator pages

The administrator has access to:

- **Dashboard**: doctor/operational-patient/transfer counts, process-local API latency metrics, recent audit events, architectural SLA targets, and the dedicated **Model Governance & Asynchronous Retraining** section;
- **Doctors**: registered doctors, usernames, emails, assigned patient load, registration, and controlled account removal;
- **Assignments**: current patient ownership and atomic transfers.

The **Model Governance & Asynchronous Retraining** dashboard panel (polled every 5 seconds via `GET /api/admin/retraining`, never exposing cleartext patient names or clinical features) is organized into two columns:

- **Left column (Policy & Controls)**: active in-RAM model badge (`ml:8000/health`), feedback window counter (`N`) since the last completed job, validated clinical error rate versus configured threshold, count of newly validated manual tests (`newSamplesCount`), active registry bundle filename, policy threshold update form (`PUT /api/admin/retraining/policy`), and a gated **Start retraining** action (`POST /api/admin/retraining/trigger`, enabled only when no job is active and at least 1 new validated clinical test is available, returning `409 Conflict` otherwise).
- **Right column (Champion vs. Challenger Comparison)**: side-by-side cards comparing *Previous Model* vs. *New Model Tested* (algorithm name, version hash, **Macro F1**, **Accuracy** with percentage delta, and training set size) accompanied by a plain-language rationale box explaining why the candidate was promoted (`SUCCEEDED`) or conservatively rejected (`REJECTED`).

The dashboard polls every five seconds. Latency observations are process-local measurements from the Node API (HTTP samples of the running process, non-5xx ratio, process uptime): they do not certify external uptime, clinical model efficacy, or cloud SLA compliance.

Doctor registration is restricted to the administrator. Removing a doctor requires a **mandatory transfer** of all currently assigned patients. Within the same database transaction, active sessions and TOTP challenges for that doctor are revoked. If no historical audit records reference the account, it is physically deleted; otherwise it is soft-deactivated (`active=false`) so audit foreign keys remain intact while subsequent logins and clinical API calls fail closed. The singleton administrator account cannot be removed through this route.

### 4.3 Doctor pages

A doctor can view only patients satisfying both conditions simultaneously:

1. current assignment to the authenticated doctor;
2. operational patient scope (verified `TRAIN` split or manually created patient).

Concretely, the 57 training subjects and manually created patients are visible operationally. The 15 hold-out `TEST` subjects — as well as any imported subjects lacking a verified split — remain stored in the database for evaluation/governance integrity but are strictly excluded from operational lists, counts, direct clinical views, and operational transfers. Per-doctor assignment rules remain enforced across all operational patients.

A doctor can:

- create a manual patient (ownership derived automatically from the authenticated session);
- open an assigned patient's clinical folder;
- create a manual assessment (63 feature keys);
- import feature measurements from a JSON file;
- inspect measurements grouped by graphomotor task;
- request a single prediction per assessment (guarded by the GDPR Art. 6 informed-consent Hard Gate; saving a new assessment automatically triggers prediction and opens a non-dismissible review modal);
- mandatorily confirm or manually correct the prediction (`Confirm` / `Correct manually`, requiring a non-empty clinical motivation note whenever correcting) to atomically commit both the prediction and immutable clinical feedback (RF-11);
- consult the patient's validated prediction timeline (RF-12);
- delete a manually created patient that has no transfer history, upon explicit confirmation (cascading linked assessments/results and recording an audit event).

Unknown measurements are represented as `null`. Completely empty assessments are rejected. Percentage fractions (`_pct`) must fall within `[0, 1]`. Median imputation of missing values does not guarantee clinical reliability; complete acquisitions should be preferred whenever available.

### 4.4 Account (doctor and administrator)

From the **Account** page, both roles can:

- change their password (minimum 12 characters) with forced revocation of all active sessions, requiring re-authentication upon completion;
- enroll in optional TOTP 2FA (Authenticator QR code, secret displayed in plaintext only during enrollment, confirmed via a 6-digit code); the TOTP secret is encrypted at rest with AES-256-GCM, turning subsequent logins into a two-step flow;
- disable 2FA by supplying both the current password and a valid TOTP code.



### 4.5 Visual theme

The user interface reflects the visual identity established in the first deliverable presentation: very light rose background (`#fff7f7`), charcoal headings and primary actions (`#4d4b4b`), white surface panels, crisp hairline borders, and squared geometry. Headings use *Bebas Neue* (regular web distribution; the presentation PDF also uses the bold weight), while body copy uses *Open Sauce One*. Fonts are bundled locally via Fontsource packages with zero external requests to Google Fonts.

Stylesheets are modularized across `styles/index.css` (design tokens and base rules), `components.css`, `workspace.css`, and `login.css`. Error and confirmation states maintain distinct semantic contrast, and no clinical class is conveyed by color alone. No raster assets were copied from the presentation PDF.

## 5. JSON assessment import

The import workflow resides inside the patient detail page and shared assessment form. From any assigned patient folder (manual or dataset-seeded), the doctor selects **Import JSON** or **Add test**. The file is parsed client-side in the browser; valid measurements populate the new assessment draft. Before saving, the doctor reviews/edits the imported values and confirms informed consent.

```text
Open any assigned patient folder
        ↓
Import JSON or Add test
        ↓
Validate and prefill assessment draft
        ↓
Review t1 / t2 / t3 sections
        ↓
Confirm informed consent (Hard Gate)
        ↓
Save assessment
```

Accepted payload structure — a single JSON object containing `features`:

```json
{
  "features": {
    "t1_duration_ms": 1111,
    "t1_in_air_pct": 0.25,
    "t2_mean_speed": 2.5,
    "t3_mean_jerk": 0.75
  }
}
```

Feature keys are validated against `contracts/feature_schema.json`. Finite numbers and `null` are accepted. The UI maps prefixes to the three graphomotor tasks:

- `t1_*` → Spiral;
- `t2_*` → Repeated letter “l”;
- `t3_*` → Bigram “le”.

The browser rejects malformed JSON, unrecognized keys, non-finite numbers, `_pct` ratios outside `0–1`, and files larger than 64 KB. Invalid fields are reported inline while valid measurements remain prefilled in the draft. Importing never auto-saves to the server, and the raw source file is not persisted. JSON import is available when adding a new test to any assigned operational patient, not only manually created ones.

The reference [example JSON](../../examples/manual-patient-test-example.json) provides all 63 features and leaves classification entirely to the ML service.

### 5.1 Privacy Hard Gate (GDPR Art. 6)

Whenever a clinician submits a feature vector — whether entered manually or imported via JSON — a mandatory checkbox requires explicit confirmation that patient informed consent for health-data processing has been obtained. The same confirmation is required prior to triggering **Predict** on an existing unclassified test. Without checking the consent gate, attempting to save or predict surfaces an explicit validation error, technically preventing data processing without a lawful basis (in compliance with [GDPR Article 6](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX%3A32016R0679)). On the server side, the API rejects any request lacking `informedConsent: true`.

## 6. Atomic prediction & mandatory feedback flow

To prevent audit inconsistencies, silent overwrites of prior predictions, or unvalidated predictions (which would skew error-rate tracking for automatic retraining), prediction and clinical feedback follow a **two-phase atomic protocol** cryptographically coupled via an **HMAC-SHA256** signed token:

```text
Doctor UI                    Node Clinical Core                     Python ML             PostgreSQL
   |                                 |                                  |                      |
   |-- POST /assessments (+GDPR) --->|---- INSERT Assessment ---------->|--------------------->|
   |                                 |                                  |                      |
   |-- POST /predict (+GDPR) ------->|---- ownership & IS NULL check -->|--------------------->|
   |                                 |---- POST /predict (63 feat) ---->|                      |
   |                                 |<--- {prediction, model_version} -|                      |
   |<-- {label, pending_token} ------|  (NOT persisted in DB yet)       |                      |
   |                                 |                                  |                      |
   | [Mandatory Feedback Modal]      |                                  |                      |
   | (refresh/cancel = clean abort)  |                                  |                      |
   |                                 |                                  |                      |
   |-- POST /feedback (+token) ----->|-- verify HMAC + ownership ------>|                      |
   |                                 |-- TX: UPDATE WHERE NULL + Audit + evaluateTrigger ----->|
   |<-- 200 Committed Assessment ----|                                  |                      |
```

1. **Phase 1 — Uncommitted pending prediction (**`POST /api/clinical/patients/:patientId/assessments/:assessmentId/predict`**, requiring** `informedConsent: true`**)**:
  - Node validates the doctor's session, current patient ownership, the GDPR consent Hard Gate, and verifies that `assessment.predictedLabel` is `null` (returning `409 Conflict` if already classified, requiring a new assessment for any subsequent evaluation).
  - Node calls the internal Python endpoint `ml:8000/predict` (which validates all 63 feature keys and runs the in-RAM pipeline; if the model is unavailable, it returns `503` without fabricating stub predictions), re-verifies ownership, and **withholds writing to PostgreSQL**.
  - Node returns `{ prediction, label, model_version, predicted_at, pending_token }`, where `pending_token` (`apps/api/src/security/pendingPrediction.js`) is signed with **HMAC-SHA256** (key derived from `FIELD_ENCRYPTION_KEY`, `TTL = 30 minutes`, verified in constant time via `timingSafeEqual`) and bound to `(patientId, assessmentId, doctorId, prediction, label, modelVersion, predictedAt)`. If the doctor refreshes the browser or cancels before submitting feedback, zero incomplete prediction state is persisted in PostgreSQL.
2. **Phase 2 — Mandatory clinical validation and atomic commit (**`POST .../feedback`**)**:
  - The UI opens a non-dismissible modal (`dismissible={false}`, disabling backdrop clicks and `Escape`) featuring a segmented toggle (`Confirm` / `Correct manually`). When `CORRECTED` is selected, Zod validation (`apps/api/src/validators/clinical.js`) enforces the opposite `clinicalLabel` (`H` ↔ `PD`) and a **mandatory clinical motivation note** (non-empty, max 500 characters).
  - Upon verifying the HMAC signature, token expiration, and exact `(patientId, assessmentId, doctorId)` binding, Node executes a single PostgreSQL transaction that performs a fail-closed ownership recheck, runs a conditional `updateMany` guarded by `predictedAt: null, feedbackAt: null` (`409 Conflict` on duplicate or concurrent submissions), persists both prediction and immutable feedback fields together, appends `PREDICTION_CREATED` and `PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED` audit logs, and evaluates automatic retraining thresholds (`retraining.evaluateAndTrigger`).

The baseline model is reconstructed from the versioned seed using the stratified 57/15 split (`contracts/dataset_split.json`, `random_state=42`) and deterministic Mutual Information selection. It serves as a didactic baseline on the PaHaW subset (`F1 ~60.7%` and `Accuracy ~62.3%` across 5-Fold CV on the 58 operational cases) and does not represent clinical diagnostic validation.

### 6.1 Asynchronous Retraining Worker, Champion–Challenger Gate, and In-RAM Hot-Swap (RF-17, SD-03)

The isolated `retraining-worker` service (`py/worker/retrain_worker.py`) implements the asynchronous retraining lifecycle without impacting online prediction latency:

1. **Encrypted DB-only data ingestion (zero CSVs in image)**: after claiming a `PENDING` job (`FOR UPDATE SKIP LOCKED`), the worker queries PostgreSQL joining `Assessment` and `Patient`, including `TRAIN` split subjects and physician-validated manual assessments (`clinicalLabel IN ('H', 'PD')`), while **strictly excluding all** `datasetSplit = 'TEST'` **subjects** to prevent hold-out data leakage. Encrypted payloads (`v1.<iv>.<tag>.<ciphertext>`) are decrypted with `AESGCM` **strictly in RAM**, never writing CSV files or plaintext clinical features to disk or `model_registry`.
2. **Champion–Challenger evaluation on identical folds**: across identical stratified folds (`StratifiedKFold`, `n_splits=5`, `random_state=42`), the worker evaluates the currently active *Champion* against both project *Challenger* candidate pipelines (`linear_svm` and `random_forest`, each structured as `SimpleImputer(median)` → `StandardScaler` → `SelectKBest(MI, k=20)`).
3. **Formal anti-regression Promotion Gate**: the top Challenger is promoted if and only if both criteria hold simultaneously:
  - minimum balanced quality gain: `challenger_f1 >= champion_f1 + 0.01` (`+1%` on `f1_macro`);
  - clinical sensitivity guard on Parkinson's cases: `challenger_recall_pd >= champion_recall_pd - 0.02` (maximum tolerated drop of `2%` on `PD = 1` recall).
4. **Outcome and zero-downtime Hot-Swap**:
  - If **promoted** (`status = 'SUCCEEDED'`, `promoted = true`), the worker refits the winning Challenger on the full updated training set, writes a versioned `.joblib` bundle (containing zero patient IDs) to `model_registry`, atomically updates `active.json` (`os.replace`, retaining prior bundles for rollback), invokes `POST http://ml:8000/reload`, and logs `RETRAINING_SUCCEEDED`. Inside `ml` (`py/api/api_predict.py`), `_resolve_model_path` enforces directory confinement within `MODEL_REGISTRY_DIR`, verifies exact conformance with the 63-feature contract, and swaps the active bundle in RAM under a thread lock (`_MODEL_LOCK`) without restarting the container.
  - If **rejected** (`status = 'REJECTED'`, `promoted = false`), `model_registry` remains untouched and `/reload` is not called: the active Champion continues serving traffic uninterrupted, while comparative metrics and plain-language rationale are recorded in `RetrainingJob` alongside audit event `RETRAINING_REJECTED`.



## 7. Persistence management (Database Layer)



### 7.1 PostgreSQL (primary + replica)

The data infrastructure is backed by a PostgreSQL cluster configured for redundancy and data protection, translating the *Redundant Storage Architecture* pattern into a Primary–Replica streaming replication topology:

- **Primary Node (Master)**: sole instance authorized for write operations (`INSERT`, `UPDATE`, `DELETE`), guaranteeing consistency and preventing write conflicts.
- **Replica Node (Hot Standby)**: asynchronous streaming replica of the Primary dedicated to read-only inspection (`SELECT`) and read/write separation demonstrations. Automatic failover/promotion remains architectural only.

At the application layer, sensitive clinical fields (`Patient.name`, `Assessment.features`, and `Assessment.feedbackNote`) as well as TOTP secrets are encrypted with **AES-256-GCM** in Node prior to persistence via Prisma (`FIELD_ENCRYPTION_KEY`, 32 bytes base64-encoded, e.g., `openssl rand -base64 32`). Decryption occurs solely inside the Clinical Core after ownership verification (or in RAM inside the isolated retraining worker). The administrator never receives cleartext features or clinical outcomes. Encrypting these targeted columns preserves relational indexing and administrative metadata queries while protecting health data at rest. Legacy plaintext JSON seed records remain readable for backward compatibility, while all newly created records are encrypted. Environment `.env` files are never committed to version control. See Deliverable 5 note `docs/05_fifth_deliverable/02_feedback_note_encryption_d02_remediation.md` for the `feedbackNote` remediation (`D-02`).

Database tables and encrypted payloads can be inspected locally via Prisma Studio or DBeaver connected to the `parkinson` database (`npx prisma studio` inside `apps/api` pointing `DATABASE_URL` to `127.0.0.1:5432`).

### 7.2 Prisma models

The core relational models are:

- `User`: doctor or administrator account, username, email, bcrypt password hash, `active` flag, encrypted TOTP secret fields, and 2FA status;
- `Session`: SHA-256 hashed session token and expiration timestamp;
- `TotpChallenge`: short-lived SHA-256 hashed challenge issued after password verification when 2FA is active;
- `Patient`: application code (`PAH-xxx`), optional source dataset subject ID, optional encrypted full name, dataset split (`TRAIN` / `TEST` / `null`), and assigned doctor;
- `Assessment`: encrypted 63-feature payload, schema version, source (`PAHAW_REFERENCE` / `MANUAL`), reference label, prediction fields, and immutable clinical feedback;
- `PatientTransfer`: immutable audit trail of ownership transitions;
- `RetrainingPolicy`: administrator-configurable thresholds for automatic retraining triggers (`minFeedbackCount`, default `10`; `errorRateThreshold`, default `0.6`);
- `RetrainingJob`: persistent asynchronous job queue and audit history (`PENDING`, `RUNNING`, `SUCCEEDED`, `REJECTED`, `FAILED`), trigger reason, *Champion vs. Challenger* comparison metrics (`championScore`, `challengerScore`, `championAccuracy`, `cvAccuracy`), model versions, `promoted` flag, and rationale message;
- `AuditLog`: actor, action, target identifier, and timestamp.

The backend connects to PostgreSQL through the Prisma `pg` driver adapter. Schema changes are versioned under `apps/api/prisma/migrations` (including the TOTP MFA migration and the three additive ML governance migrations: `retraining_governance`, `retraining_promotion_gate`, and `retraining_champion_accuracy`).

### 7.3 Ownership and transactions

Patient ownership is always derived from the authenticated session; doctor identifiers supplied by the client are never trusted as authorization claims.

Patient transfers execute inside a transaction conditioned on `expectedDoctorId`: the update succeeds only if the expected assignment still holds, writing the transfer record and audit log atomically so a stale admin view cannot overwrite a concurrent transfer.

Deleting a manual patient verifies ownership and absence of transfer history inside a single transaction; linked assessments cascade and the deletion is recorded in `AuditLog`.

Removing a doctor enforces prior migration of all assigned patients followed by immediate session revocation: accounts without audit history are physically deleted, whereas accounts referenced by audit entries are soft-deactivated in place so foreign keys remain valid while blocking future authentication.

### 7.4 Singleton administrator

The initial PostgreSQL migration enforces role invariants and the singleton administrator slot via SQL `CHECK` constraints and PL/pgSQL triggers (including active-doctor assignment enforcement). Because Prisma schema syntax does not express custom SQL triggers natively, any future migration reconstructing these tables must preserve those SQL constraints.

The seed script creates the singleton administrator and three demo doctors using passwords from the local `.env` file and distributes the 72 PaHaW subjects across the three doctors. Subsequent seed runs are idempotent and preserve existing credentials, assignments, and clinical histories. Passwords are hashed with `bcrypt` (cost factor 12). `.env` files and local database volumes are excluded from Git.

Initial seeded accounts (passwords configured locally only, never stored in the repository):

- `admin@parkinson.local` — `ADMIN_PASSWORD`;
- `rossi@parkinson.local`, `bianchi@parkinson.local`, `verdi@parkinson.local` — `DOCTOR_PASSWORD`.

Shared doctor seed passwords are a local demo convenience; production deployments require individual credentials and immediate password rotation.

Running `npm run demo:configure` after migrations and seeding sets convenient demo usernames (`admin`, `medic`, `medic2`, `medic3`, etc.) with a local demo password and revokes active sessions. It must never be executed against real clinical data and fails closed whenever `NODE_ENV=production`.

### 7.5 Database versioning

Structural schema updates are declared in `schema.prisma` and turned into versioned SQL migrations from `apps/api`:

```sh
npm run db:migrate -- --name change_description
```

Both `schema.prisma` and the `migrations/` directory are committed to version control. Docker named volumes persist local PostgreSQL data across container restarts. Existing migrations are applied cleanly via `npm run db:deploy` from the workspace root (`prisma db push` should not be used in place of migrations). Schema versioning does not replace database backups.

## 8. Security controls in the MVP

Implemented defense-in-depth controls include:

- `bcrypt` password hashing (cost 12) with dummy-hash comparison to mitigate username timing enumeration;
- SHA-256 hashed opaque session tokens;
- `HttpOnly` and `SameSite=Strict` session cookies;
- `Secure` session cookies enforced in production mode (`NODE_ENV=production` enabled in the Docker Compose stack behind NGINX HTTPS termination);
- Express `trust proxy` configured to `1` hop behind NGINX to preserve accurate client IPs for application-level rate limiting;
- dedicated `requireAdmin` / `requireDoctor` RBAC middleware;
- per-query doctor ownership filtering plus fail-closed ownership rechecks inside write transactions on prediction and feedback;
- strict `Origin` header validation (`requireTrustedOrigin`) on all state-changing API requests;
- HTTP/JSON payload size caps (`64kb` at the NGINX TLS edge and `32kb` on the Express JSON parser);
- dual-layer rate limiting: application login rate limiter (`30 req / 15 min`) and NGINX perimeter rate limiting (RF-22: `10 req/s` edge, `1 req/s` login, returning HTTP `503` when exceeded);
- `helmet` HTTP security headers;
- `zod` runtime schema validation on all request payloads and ML responses;
- GDPR Art. 6 informed-consent Hard Gate (`informedConsent: true`) required on assessment creation and prediction;
- two-phase atomic clinical workflow using **HMAC-SHA256** signed pending tokens (`timingSafeEqual`, 30m TTL), single prediction per assessment (`409 Conflict`), and immutable clinical feedback with mandatory clinical notes on corrections (`PREDICTION_CREATED` + `PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`);
- physical Resource Pooling between the online pool (`ml`: `1.0 CPU / 768M`, `model_registry:ro`) and batch pool (`retraining-worker`: `1.0 CPU / 1G`, `model_registry:rw`, CSV-free images, in-RAM AES-256-GCM decryption) guarded by the *Champion–Challenger* anti-regression Promotion Gate;
- password change with forced global session revocation;
- optional TOTP MFA for doctors and administrator (Authenticator QR, AES-256-GCM encrypted secret, 5-minute hashed challenge prior to session cookie issuance);
- controlled doctor removal requiring mandatory patient transfer and immediate session revocation (hard delete or soft-deactivation);
- comprehensive audit logging across registrations, transfers, assessments, predictions, feedback, retraining jobs, TOTP events, and deletions;
- strict separation between zero-cleartext administrative governance/metadata views and assigned clinician data.

To satisfy RF-22, the sole public entry point of the Compose stack is the NGINX reverse proxy, terminating HTTPS/TLS on port `443` and forwarding traffic over the internal Compose network to Clinical Core & Auth (`api:3001`). For local demonstrations, `mkcert` generates a certificate signed by a locally trusted development CA for `127.0.0.1` / `localhost` so browsers validate the TLS chain without warnings. Certificate files (`server.crt` / `server.key`) are gitignored and mounted read-only (`:ro`) into the NGINX container (a local development mechanism distinct from production Let's Encrypt or enterprise PKI certificates). Port `80` issues a permanent `301` redirect to HTTPS. Neither `api` nor `ml` publishes host ports, and `APP_ORIGIN` is pinned to `https://127.0.0.1`.

### 8.1 Stack hardening and security patching (Late-2026 CVE alignment)

Following the introduction of the **6-container** architecture (incorporating `retraining-worker` and the shared Model Registry) and an initial baseline scan conducted via `docker scout quickview` across the local images (`parkinson-api:mvp`, `parkinson-ml:mvp`, `parkinson-retraining:mvp`, `parkinson-nginx:mvp`, and `postgres:16`), an in-depth *Software Composition Analysis* (SCA), End-of-Life (EOL) lifecycle review, and runtime configuration audit was performed against cybersecurity advisories disclosed through late 2026.

The assessment showed that the primary residual risks resided not in the Node/React domain logic, but in the **perimeter and database infrastructure images**, the **runtime coupling between the reverse proxy and Express**, and **Python dependency / Git repository hygiene**. Accordingly, the following immediate patches (**P0** critical/high and **P1** dependency/repository hardening) were applied:


| Priority | Component / Modified Files                                                                                          | Previous State (Baseline)                                             | Applied Patch                                                                            | Technical Rationale vs. Project Baseline & Late-2026 CVEs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **P0**   | **NGINX Edge Proxy** `deploy/nginx/Dockerfile` `deploy/nginx/nginx.conf`                                            | `FROM nginx:1.27-alpine`; no body cap at TLS edge                     | `FROM nginx:1.30.8-alpine` + `client_max_body_size 64k;`                                 | Mainline branch `1.27` is **End-of-Life (EOL)** and unpatched upstream against critical memory-corruption/RCE advisories disclosed in November 2026 (`CVE-2026-123007`, `CVE-2026-123633`, `CVE-2026-121810`, `CVE-2026-123634`, as well as `CVE-2025-23419`). Even though HTTP/2 and HTTP/3 are not enabled in `nginx.conf`, the sole publicly exposed perimeter node (`:80`/`:443`, RF-22) must run an actively supported Stable branch (`1.30.8`) and reject payloads exceeding 64 KB at the TLS edge before proxying to Node.js.                                                                     |
| **P0**   | **PostgreSQL & port isolation** `deploy/docker-compose.yml`                                                         | Floating tag `postgres:16` bound to `0.0.0.0:5432` and `0.0.0.0:5433` | Pinned `postgres:16.16` (primary & replica) bound to `127.0.0.1:5432` / `127.0.0.1:5433` | The PostgreSQL security release of November 12, 2026 (`16.16`) patches **52 CVEs** (38 High, including `CVE-2026-6460` CVSS 8.8 RCE via type confusion and `CVE-2026-6467` extension `search_path` privilege escalation). Using floating `postgres:16` risked retaining cached pre-patch local images, while default `0.0.0.0` port mappings exposed the DBMS to the host LAN. Binding strictly to `127.0.0.1` eliminates external network exposure while preserving local `db:seed`, `demo:configure`, and Prisma Studio workflows.                                                                     |
| **P0**   | **Compose production mode,** `Secure` **cookies &** `trust proxy` `deploy/docker-compose.yml` `apps/api/src/app.js` | `NODE_ENV: development` on Compose `api`; `trust proxy` unset         | `NODE_ENV: production` + `TRUST_PROXY: '1'` and `app.set('trust proxy', 1)`              | Previously, `docker-compose.yml` overrode the Dockerfile's `ENV NODE_ENV=production` with `development`, stripping the `Secure` flag from session cookies despite HTTPS access via NGINX (`https://127.0.0.1`) and bypassing the production guard in `configure-demo.js`. Furthermore, without `trust proxy` set to 1 hop, `express-rate-limit` v8 ignored `X-Forwarded-For` and attributed every client request to the internal `nginx` container IP, allowing 30 failed logins from a single attacker to lock out all clinicians platform-wide (application DoS).                                      |
| **P1**   | **Python ML / Worker dependencies** `deploy/retraining/requirements.txt` `requirements.txt`                         | `cryptography==44.0.2` in worker; `starlette` unpinned transitively   | `cryptography==51.0.1` in worker; explicit `starlette==1.10.0` in ML API                 | `cryptography 44.0.2` falls within ranges affected by `CVE-2026-69247` (High, PKCS#7/S/MIME Bleichenbacher oracle), `CVE-2026-69249` (X.509 chain validation DoS), and `CVE-2026-69248`. Although the worker invokes solely the `AESGCM` AEAD primitive on encrypted DB rows (no runtime exploit path via PKCS#7 or X.509), upgrading to `51.0.1` clears container SCA findings cleanly with zero API changes on Python 3.12. Similarly, explicitly pinning `starlette==1.10.0` deterministically locks in immunity against `CVE-2026-48710` (*"BadHost"*, `<= 1.0.0`) and `CVE-2026-48817` (`< 1.1.0`). |
| **P1**   | **Git repository hygiene** `.gitignore` + Git index                                                                 | `apps/api/prisma/dev.db` tracked in Git                               | Added `*.db`, `*.db-shm`, `*.db-wal` to `.gitignore` and ran `git rm --cached`           | Prevents local development SQLite databases — potentially populated with test password hashes, TOTP secrets, or simulated clinical records — from being committed or leaked in repository history.                                                                                                                                                                                                                                                                                                                                                                                                       |




#### Assessment of already compliant components (no invasive upgrades required)

Following the principle of minimal justified intervention to avoid unnecessary regression risk, the audit confirmed that the JavaScript and Python application packages locked in the repository are **already protected** against the major 2026 vulnerability campaigns:

- **React (**`19.3.1` **resolved in** `package-lock.json`**)**: requires no action regarding the critical `CVE-2026-126187` advisory (CVSS 9.5, unauthenticated RCE in React Server Components, November 2026) for two independent reasons: the frontend is a purely client-side SPA with zero RSC packages (`react-server-dom-`*), and `npm ci` already installs the patched `19.3.1` release.
- **Vite (**`7.3.8` **resolved in** `package-lock.json`**)**: already above the `7.3.7` patch threshold addressing the 2026 dev-server advisories (`CVE-2026-39365`, `CVE-2026-112946`, `CVE-2026-112945`); moreover, local dev scripts bind strictly to `--host 127.0.0.1` and Vite is absent at runtime in production (multi-stage static asset build served by Express/NGINX).
- **Express** `5.3.0`**, Helmet** `8.3.0`**, Prisma** `7.10.1`**,** `pg` ****`8.23.1`**, Zod** `4.6.7`**,** `bcryptjs` ****`3.0.3`: all locked to current patched versions, backed by strict schema validation and parameterized SQL queries throughout.



## 9. Local startup

The application requires Node.js `>=22.12.0` (verified up to Node 24.x) and a Python 3.12+ virtual environment. From the repository root: run `npm ci`, copy `apps/api/.env.example` to `apps/api/.env`, and configure `FIELD_ENCRYPTION_KEY` alongside distinct `ADMIN_PASSWORD` and `DOCTOR_PASSWORD` values (minimum 12 characters each).

6-container Docker Compose stack (recommended path), after stopping any manually started `parkinson-api` / `parkinson-ml` containers. Database credentials reside in `deploy/.env`. Healthcheck-orchestrated startup order: PostgreSQL primary healthy → `postgres-replica` and `ml` → `retraining-worker` and `api` → `nginx`.

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up --build -d
```

- HTTPS edge: `https://127.0.0.1` (NGINX `1.30.8-alpine` → `api:3001` running with `NODE_ENV=production`, `mkcert` / self-signed certificate);
- HTTP `:80` → `301` redirect to HTTPS;
- PostgreSQL `16.16` primary/replica bound strictly to host loopback `127.0.0.1:5432` / `127.0.0.1:5433` for administrative tooling;
- API and ML services unexposed on the host.

After initial Docker startup (or against an empty database), run seeding and optional local demo credential setup from the host root with PostgreSQL reachable on `127.0.0.1:5432`:

```sh
npm run db:seed
npm run demo:configure
```

If an older primary volume already existed without the `replicator` role, create it once and recreate the replica container:

```sh
docker compose -f deploy/docker-compose.yml exec postgres \
  psql -U user -d parkinson -c "CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'repl_pass_change_me';"
docker compose -f deploy/docker-compose.yml exec postgres \
  bash -c 'grep -q "replication replicator" "$PGDATA/pg_hba.conf" || echo "host replication replicator 0.0.0.0/0 scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose -f deploy/docker-compose.yml exec postgres psql -U user -c "SELECT pg_reload_conf();"
docker compose -f deploy/docker-compose.yml up -d --force-recreate postgres-replica
```

Replication is active in hot-standby recovery when `SELECT pg_is_in_recovery();` on port `5433` returns `t`.

For database-only Docker with local Node/Python processes (`docker compose -f deploy/docker-compose.yml up -d postgres`):

```sh
npm run db:generate
npm run db:deploy
npm run db:seed
```

Prepare the baseline ML artifact and start local inference (PowerShell; on Linux/macOS use `.venv/bin/python`):

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm run ml:prepare
npm run ml:dev
```

Start the web workspace in a second terminal:

```sh
npm run dev
```

Standalone development without Compose runs the frontend on `http://127.0.0.1:5173` (or `http://localhost:5173`), Node API on `http://127.0.0.1:3001` (`/api`), and Python ML on `http://127.0.0.1:8000`. The Python service binds strictly to loopback; Node calls it via `ML_API_URL` as the sole caller. Vite proxies `/api` requests under the same origin; changing the frontend origin requires updating `APP_ORIGIN`, as state-changing requests from untrusted origins fail closed with `403`.

## 10. Verification status

The implementation has been verified locally across:

- Node unit and integration tests (`7/7` passing across `fieldCrypto.test.js` and `clinicalImmutability.test.js`: AES-256-GCM round-trip, two-phase atomic lifecycle via HMAC-SHA256 `pendingToken`, `400` rejection on tampered tokens or `CORRECTED` feedback missing a clinical note, `409 Conflict` enforcement on duplicate predictions or feedback, plus Express `trust proxy` verification across development and production modes);
- production React static bundle build (`npm run build`);
- end-to-end verification across all **6** `healthy` **Docker Compose containers** behind `https://127.0.0.1`:
  - Doctor flow: 63-feature JSON import → GDPR Art. 6 consent → save and auto-predict → mandatory non-dismissible Feedback modal → clean abort on browser refresh with zero uncommitted DB writes → atomic commit and timeline update;
  - Admin flow: manual retraining trigger → isolated 5-Fold CV in `retraining-worker` over 58 encrypted PostgreSQL cases → *Champion vs. Challenger* gate evaluation (`F1 60.7% vs. 60.7%`, `Accuracy 62.3% vs. 62.3%`) → conservative `REJECTED` outcome preserving the active Champion in RAM with zero downtime;
- TOTP MFA enrollment/login and controlled doctor removal with immediate session revocation;
- container vulnerability baseline (`docker scout quickview`) followed by application and verification of the late-2026 P0/P1 security patches (Section 8.1).

Verification commands:

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Backend and browser test suites run against isolated temporary/mock stores without mutating the local application database. Browser E2E tests launch dedicated instances on ports `5175` and `3002` and must never target a production deployment.

Python prediction service tests:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s py -p test_predict.py
```

To serve the compiled frontend bundle directly from the Node process on local loopback (`APP_ORIGIN=http://localhost:3001`):

```sh
npm run build
npm start
```

Any local-only scratch test scripts remain excluded from the versioned deliverable.

## 11. Current limitations and next integration points

- PostgreSQL streaming replication is demonstrative (read-only hot standby); automatic failover/promotion is not implemented in Compose.
- Dashboard telemetry metrics are process-local and reset on Node restarts; API latency samples, non-5xx ratio, and process uptime do not certify cloud SLA compliance, external availability, or clinical efficacy.
- The local ML model is reconstructed from the versioned seed and evolved via gated retraining: cross-validation metrics (`F1 ~60.7%`, `Accuracy ~62.3%` on 58 operational cases) reflect the small didactic PaHaW subset and do not constitute clinical diagnostic validation.
- Training subjects are visible operationally for application demonstrations, whereas all 15 `TEST` subjects remain strictly excluded from both clinical endpoints and `retraining-worker` SQL queries.
- Inference responses return predicted class and model version hash without calibrated probability scores.
- Self-service password recovery is not implemented; authenticated password rotation and optional TOTP MFA are available.
- The atomic mandatory clinical feedback workflow (RF-11), asynchronous retraining with *Champion–Challenger* gating (RF-17), and prediction timeline (RF-12) are fully operational; raw digitizer tablet acquisition remains outside the web application scope.
- In local Docker Compose, `retraining-worker` polls PostgreSQL every 5 seconds (`RETRAIN_POLL_SECONDS=5`); in the target Kubernetes architecture this maps 1-to-1 onto ephemeral on-demand `batch/v1 Job` pods, eliminating idle polling overhead.
- The 6-container Docker Compose stack includes NGINX TLS (`mkcert`) + rate limiting (RF-22) and has been patched against critical late-2026 CVEs (`nginx:1.30.8-alpine`, `postgres:16.16` bound to `127.0.0.1`, `NODE_ENV=production` + `trust proxy`, `cryptography==51.0.1`, `starlette==1.10.0`). The upcoming P2 hardening and orchestration milestone will cover: migrating runtime Dockerfile stages to `slim` bases with non-root `USER` directives and re-running Docker Scout, HMAC cryptographic signing of `.joblib` artifacts prior to `joblib.load()`, Kubernetes manifests (`Ingress`, `Deployments + HPA`, `batch/v1 Job`, `PVC`, `StatefulSet`, `NetworkPolicy`, East–West mTLS), `wrk` stress benchmarks, and planned runtime migration from Node.js 22 Maintenance LTS (EOL April 30, 2027) to Node.js 24 LTS.
- External availability monitoring, outage duration measurement, and formal cloud SLA certification are outside the local Compose runtime.

