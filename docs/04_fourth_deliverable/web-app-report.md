# Web Application — Technical Report

## 1. Scope and implementation boundary

The `Fabrizio` branch contains a local MVP for the Parkinson’s Disease classification SaaS described by the first architectural deliverable. The web application uses a React frontend, a Node.js/Express backend and a SQLite database accessed through Prisma. The Python service provides internal ML inference. The [local setup guide](../web-app.md) complements this report.

The current application implements two roles:

- **System administrator**: registers doctors, monitors the application dashboard, manages patient-doctor ownership and transfers patients between doctors.
- **Doctor**: views only currently assigned patients, creates manual patients, imports test measurements, reviews the three graphomotor sections and requests a prediction.

The application currently runs as a local MVP. The cloud architecture, Kubernetes deployment, NGINX perimeter, external monitoring and production-grade availability mechanisms remain outside the implemented local runtime.

## 2. High-level architecture

```text
React / Vite frontend
        |
        | HTTP through Vite proxy
        v
Node.js / Express API
        |
        +--> Prisma adapter --> SQLite database
        |
        +--> Internal HTTP call --> Python / FastAPI inference service
```

The frontend never calls the Python service directly. Node validates the authenticated session, checks the current doctor-patient ownership and controls persistence of the assessment and prediction result before returning data to the browser.

The backend follows this request flow:

```text
Route → authentication / role middleware → controller → service → Prisma
```

The service layer receives the database client through dependency injection. This keeps database access testable with isolated SQLite files and keeps authorization checks close to the queries that access clinical data.

## 3. Repository organization

```text
apps/web/
  src/
    main.jsx                    React entry point and local fonts
    App.jsx                     Session state and page selection
    components/                 Reusable UI elements and assessment form
    layouts/                    Authenticated workspace layout
    pages/
      LoginPage.jsx
      admin/                    Dashboard, doctors and assignments
      doctor/                   Patient list and patient detail
    hooks/                      Live polling hook
    services/                   Frontend HTTP client
    utils/                      Formatting, feature labels and JSON import
    styles/                     Theme, components, workspace and login CSS

apps/api/
  src/
    server.js                   HTTP server and SQLite initialization
    app.js                      Express composition root
    routes/                     Endpoint definitions
    controllers/                HTTP request and response handling
    services/                   Domain logic and transactions
    middleware/                 Session, role, origin and error handling
    validators/                 Zod request validation
    db/                         Prisma client creation
    telemetry/                  Process-local latency observations
  prisma/
    schema.prisma               Database model
    migrations/                 Versioned SQL migrations and triggers
    seed.js                     Demo data import
    configure-demo.js           Explicit local demo credential setup

py/
  api/api_predict.py            FastAPI prediction endpoint
  train.py                      ML pipeline and model bundle creation
  prepare_demo.py               Reproducible local model reconstruction

contracts/
  feature_schema.json           Shared 63-feature contract
  dataset_split.json            Reconstructed train/test subject split

examples/
  manual-patient-test-example.json
```

## 4. Frontend implementation

### 4.1 Authentication and workspace layout

`App.jsx` checks the current session through `/api/auth/me`. Unauthenticated users see the login page. Authenticated users receive a workspace layout whose navigation depends on the role.

The frontend stores no password and does not decide authorization. Navigation is a presentation concern. Every protected operation is checked again by the backend.

The workspace layout includes:

- role-specific navigation;
- authenticated user summary;
- logout action;
- responsive layout for desktop and mobile screens;
- explicit labels for demo data and non-certified SLA targets.

### 4.2 Administrator pages

The administrator can access:

- **Dashboard**: doctor count, operational patient count, transfer count, process-local API latency, recent audit events and the target SLA values from the architectural phase. The dashboard API also returns the assessment count;
- **Doctors**: registered doctors, usernames, emails, patient counts, doctor registration and controlled deletion;
- **Assignments**: current patient-doctor ownership and atomic patient transfers.

The dashboard polls the backend every five seconds. Its latency observations are process-local measurements of the Node API. They do not certify external uptime, network latency, model quality or the cloud SLA.

Doctor deletion requires all of the following:

- the account has the `DOCTOR` role;
- the doctor has no patients assigned;
- the doctor has no clinical activity recorded as the audit actor.

This preserves ownership integrity and audit traceability. The unique administrator account cannot be deleted through this route.

### 4.3 Doctor pages

The doctor sees only patients satisfying both conditions:

1. the patient is currently assigned to the authenticated doctor;
2. the patient is operational, meaning a verified `TRAIN` subject or a manually created patient.

The doctor can:

- create a manual patient;
- open the patient detail page;
- add a manual assessment;
- import assessment values from JSON;
- inspect values by graphomotor task;
- request a prediction;
- delete a manual patient when no transfer history exists.

Dataset `TEST` subjects and imported subjects without a verified split remain stored for evaluation or data governance purposes but are excluded from operational lists, direct clinical access and operational transfers.

## 5. JSON assessment import

The import flow is implemented in the patient detail page and the shared assessment form:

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

The accepted format is a single JSON object containing `features`:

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

The feature names are validated against `contracts/feature_schema.json`. The UI maps values to the corresponding sections:

- `t1_*` → Spiral;
- `t2_*` → repeated letter “l”;
- `t3_*` → bigram “le”.

The browser rejects malformed JSON, unknown fields, non-finite values, percentages outside `0–1` and files larger than 64 KB. Valid fields remain in the draft when other fields have errors. Import does not save automatically and the source file is not stored. JSON import is available for every assigned patient when creating a new assessment, not only for manually created patients.

The [example JSON](../../examples/manual-patient-test-example.json) contains all 63 features and leaves the classification to the model.

### 5.1 Hard Gate for informed consent (Art. 6 GDPR)

Whenever the doctor enters a feature vector — manually or by importing JSON — the UI requires an active checkbox confirming that informed consent for health-data processing has been obtained from the patient. The same hard gate applies before **Predict**. Without the checkbox, the save/predict action shows an error (see Figure 3.8) and the API rejects the request unless `informedConsent: true` is present, so processing cannot start without a stated legal basis under [Art. 6 GDPR](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32016R0679#d1e1888-1-1).

## 6. Prediction flow

The doctor requests a prediction for a saved assessment through:

```text
POST /api/clinical/patients/:patientId/assessments/:assessmentId/predict
```

The request body must include `informedConsent: true`. The flow is:

1. Node verifies the doctor session, current ownership and the informed-consent hard gate.
2. Node loads the assessment without exposing it to another doctor.
3. Node calls the internal Python `/predict` endpoint.
4. The Python API validates the complete 63-feature vector and applies the serialized pipeline.
5. Node validates the returned class and model version.
6. Node rechecks ownership in the write transaction.
7. Node stores the numeric prediction, class label, model version and timestamp.
8. The result is returned to the requesting doctor.

The returned class is:

- `0` / `H` for healthy control;
- `1` / `PD` for Parkinson’s Disease.

The application does not fabricate a result when the model is missing or unavailable. It returns an error response instead. The model version includes the artifact hash, making different local bundles distinguishable.

If ownership changes while Python is processing the request, the final ownership recheck prevents the old doctor from saving or receiving the result.

The current model is reconstructed locally from the versioned seed because the original remote model artifact is not present in the repository. The current reconstruction is a didactic baseline with approximately `0.597` SVM cross-validation accuracy and `0.667` hold-out accuracy. These numbers are not clinical validation results.

## 7. Backend and persistence

### 7.1 Prisma models

The main models are:

- `User`: doctor or administrator account, username, email, password hash and status;
- `Session`: hashed session token and expiry;
- `Patient`: application code, optional dataset subject ID, optional name, split and current doctor;
- `Assessment`: JSON feature payload, schema version, source, reference label and prediction fields;
- `PatientTransfer`: ownership transition history;
- `AuditLog`: actor, action, target and timestamp.

The database uses SQLite through the Prisma better-sqlite3 adapter. Structural changes are versioned through `apps/api/prisma/migrations`.

### 7.2 Ownership and transactions

Patient ownership is derived from the authenticated session. Client-provided doctor identifiers are not used as authorization claims.

Patient transfer uses a transaction and an expected current doctor ID. The update succeeds only if the expected assignment is still current. This prevents a stale administrator screen from overwriting a concurrent transfer.

Manual patient deletion checks ownership and transfer history inside a transaction. Assessments are removed through the patient relation with cascade behavior, and the deletion action is recorded in the audit log.

Doctor deletion checks assignments and audit activity before deleting the account. A doctor with patients must be handled through patient migration first. A doctor with recorded clinical activity remains in the database so the audit trail continues to reference a valid actor.

### 7.3 Singleton administrator

The initial migration adds SQLite constraints and triggers for the administrator slot and role rules. The seed creates the administrator and three demo doctors using passwords supplied through the local `.env` file. An optional demo command assigns the usernames `admin`, `medic`, `medic2` and `medic3`, applies shared demo credentials and revokes existing sessions. Passwords are hashed with bcrypt before persistence. The local `.env` and SQLite database are ignored by Git on this branch.

## 8. Security controls in the MVP

The implemented local controls include:

- bcrypt password hashing;
- hashed session tokens;
- HttpOnly and SameSite cookies;
- Secure cookies when production mode is enabled;
- role middleware for administrator and doctor routes;
- current ownership checks on clinical queries;
- request origin checks for state-changing API calls;
- JSON body size limits;
- login rate limiting;
- Helmet security headers;
- validation through Zod;
- informed-consent Hard Gate (`informedConsent`) on assessment creation and prediction (Art. 6 GDPR);
- clinical feedback confirm/correct with audit (`PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`);
- password change with forced revocation of all sessions;
- audit records for registrations, transfers, assessments, predictions, feedback and deletions;
- separation between administrator metadata views and clinical feature data.

The local MVP does not yet implement the complete target perimeter described by the first architecture document, including NGINX TLS termination, managed WAF, east-west mTLS, external uptime monitoring and Kubernetes deployment.

## 9. Local startup

The application requires Node.js `>=22.12.0` and a local Python virtual environment. From the repository root, run `npm ci`, copy `apps/api/.env.example` to `apps/api/.env`, and set distinct `ADMIN_PASSWORD` and `DOCTOR_PASSWORD` values of at least 12 characters. Then initialize the database.

```sh
npm run db:generate
npm run db:deploy
npm run db:seed
```

Prepare the model and start the inference service. The commands below use PowerShell. On Linux or macOS, use `.venv/bin/python` for the dependency installation.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm run ml:prepare
npm run ml:dev
```

Start the web application in a second terminal.

```sh
npm run dev
```

The endpoints are:

- frontend: `http://127.0.0.1:5173`;
- Node API: `http://127.0.0.1:3001`;
- Python ML service: `http://127.0.0.1:8000`.

The Python service must not be exposed directly to the browser. Node is its internal caller.

## 10. Verification status

The repository contains local backend and browser test files that are intentionally excluded from the current commits according to the project workflow. The implementation has been checked locally with:

- Node backend integration tests;
- React production build;
- browser workflows for administrator access, doctor access, transfers, manual patients and predictions;
- JSON import smoke testing across all three task sections;
- Python prediction validation and model availability checks.

The current working tree may contain these excluded test files as local-only files. They are not part of the versioned deliverable.

## 11. Current limitations and next integration points

- SQLite is suitable for the local MVP but does not provide distributed replication or automatic failover.
- Dashboard metrics are process-local and reset after a Node restart.
- The local model is reconstructed from the seed and is not the original training artifact.
- Training subjects are used for application demonstrations; this must not be presented as generalization performance.
- The inference response contains a class and model version, without a calibrated probability.
- Password change and password recovery are not implemented.
- Clinical feedback (confirm/correct + optional note) is available after prediction (RF-11), with a patient-level prediction timeline (RF-12) and password change that revokes all sessions.
- New patient/test entry is available, while raw graphomotor acquisition is outside the web app.
- NGINX, Docker, Docker Scout, Kubernetes and `wrk` evidence remain to be integrated into the delivery workflow.
- External availability, outage duration and cloud SLA compliance are not measured by the current process.
