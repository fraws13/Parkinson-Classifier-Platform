# Integration tests

The suite exercises the deployed clinical and identity API over HTTPS, PostgreSQL replication, model inference, retraining queue creation, and an optional Chromium session. The standalone Compose stack creates synthetic users, patients and assessments. It starts five services and omits the retraining worker. The original model and the application files are read-only inputs.

## Prerequisites

- A local Linux-container Docker Engine and Docker Compose v2 with support for JSON output from config, create with pull policy, and start with wait. The reference run used Docker Engine 29 and Docker Compose 5.8.
- Python 3.10 or later, Git, and OpenSSL 1.1.1 or later with req -addext support. There are no Python package dependencies. The checkout needs the reviewed pipeline blob in HEAD.
- Local PostgreSQL 16, API, ML and NGINX images. The defaults are postgres:16.16, parkinson-api:mvp, parkinson-ml:mvp and parkinson-nginx:mvp. Use the images from the checkout under test or compatible candidate images.
- For the browser smoke test, Node.js 22.12 or later and Chromium, Chrome or Edge with headless DevTools support. A browser binary and any required OS libraries must already be installed.

## Quick start

Run the following from the repository root. Add --openssl with the executable path if OpenSSL is outside PATH. The --docker, --context, --git and --node options also accept tool overrides. The first two go before the subcommand.

~~~sh
python -B tests/integration/run.py run --mode manual --retain
python -B tests/integration/run.py run --mode automatic --browser auto --expire-challenge --strict
~~~

The manual scenario requests a job via the administrator trigger API after the feedback threshold has been exercised. The automatic scenario reaches the configured threshold through a policy update. Each run gets a new Compose project, database and volumes. Both scenarios require one PENDING job with the corresponding trigger reason, no start or finish timestamp, no produced model, and an empty model registry.

Use --http-port and --https-port for different loopback ports when running in parallel. Use --browser with a Chromium executable path to select a browser explicitly. The smoke test uses a disposable profile and a pin scoped to the generated TLS public key. It checks the form, successful API responses for login and dashboard data, and the return to login after logout. The runner verifies the certificate and the loopback IP before the browser opens. The smoke test can be skipped independently of the HTTP suite.

The browser worker starts Chromium only after the runner creates a Windows Job Object or a dedicated POSIX process group. Its 52-second work budget leaves time for normal shutdown within the 70-second parent deadline. The parent terminates any remaining processes in that session and removes the profile on completion, managed timeouts, and handled errors. A forced termination of the entire runner or an operating-system interruption can leave the temporary profile. On POSIX, processes may also outlive a runner that cannot execute its cleanup. On Windows, the OS closes the job handles if the runner exits.

The normal MFA flow enrolls a synthetic doctor and verifies challenge completion, rejection for an incorrect code, and single use. Code generation avoids the few seconds before a TOTP rollover. The --expire-challenge option waits for the full five-minute challenge lifetime, then checks rejection and confirms that a newly issued challenge works. Only use --expire-challenge when that extra elapsed time is intended.

## Image selection and fixtures

The runner uses local images and records the image IDs and available repository digests. Build or load candidate images separately using the project's build process, then select them explicitly. The runner works with both baseline and candidate tags and performs no pulls or builds.

~~~sh
python -B tests/integration/run.py run --mode manual --api-image parkinson-api:candidate --ml-image parkinson-ml:candidate --edge-image parkinson-nginx:candidate --strict
python -B tests/integration/run.py run --config-only --strict
~~~

The API image must provide Node, the application and its production database adapter under /app/apps/api. The ML image must provide Python, Uvicorn and the project's inference module and contract under /app. The NGINX image must accept the project's proxy configuration and use the standard NGINX certificate paths. --unit-tests runs the API's existing test script using the dependencies in the supplied API image.

U-01 requires a zero npm exit code and a complete, consistent Node TAP report with a passing test. A nonzero exit with a valid TAP report is a FAIL. Unavailable or inconsistent TAP is BLOCKED. The evidence keeps the exit code and parsed counters without saving command output.

The default --api-role bootstrap uses the database bootstrap role as the application runtime login (I-02 negative case). --api-role application uses the disposable `it_application` DML login. Schema changes are not applied by the API process (Node is PID 1); the runner applies `migrate-and-grant.mjs` once as `it_bootstrap` after the stack is healthy and before the administrator fixture, matching the production migrate one-shot.

The runner stages only models/pipeline.joblib in the active model directory. It compares both the checkout and the Git blob in HEAD to a reviewed SHA-256 reference before staging the committed bytes. The ML process checks the staged file again before importing the inference service. For an approved model replacement, commit the reviewed model to the input checkout and supply its independently approved digest via --model-sha256. The test checks the digest suffix returned in the active model version. The remaining files come from the versioned feature contract, proxy configuration and PostgreSQL replication setup. The runner adapts the proxy's HTTP redirect to the selected HTTPS port.

The PostgreSQL bootstrap creates a marker in the per-run database. The administrator fixture checks the database name, host, port, generated run identity, unique marker and initial account, patient and job counts. The same transaction consumes the marker and creates the synthetic administrator. The fixture data uses reserved email addresses and constant synthetic feature values.

## Isolation and cleanup

The runner validates the resolved Compose configuration in memory. It creates containers without starting them and checks actual image IDs, port bindings, privileges, resource limits, mount targets and access modes, and network and volume ownership. The ML service runs as UID/GID 65532 with a read-only root filesystem, no Linux capabilities, no-new-privileges, bounded resources, and a restricted temporary filesystem. Its model and registry mounts are read-only. Only the proxy publishes ports, and the backend network is internal. Runtime checks confirm that ML has no default route and that HTTPS uses the new certificate.

Temporary certificates, passwords and database initialization files are staged in a per-run temporary directory and removed at the end. The report saves redacted facts and counts. Docker retains test credentials in stopped container configuration and synthetic data in the test volumes while the resources are retained. The standalone stop and cleanup commands check the exact generated project name, both Docker ownership labels and each resource identity before acting.

~~~sh
python -B tests/integration/run.py stop parkinson-it-<run-id>
python -B tests/integration/run.py cleanup parkinson-it-<run-id>
~~~

Replace the example with the full project name printed at run completion. --retain is the default and preserves stopped containers, networks and volumes for inspection. --remove requests removal after the run. The temporary bind sources expire after orchestration, so retained resources are for offline inspection. Start a fresh run to repeat the tests.

X-05 sends the image's ordinary stop signal to PID 1 and checks for a clean exit within seven seconds. The current API image wraps Node in a shell that leaves the service running in this test. Cleanup can signal the single Node src/server.js process inside the verified test container, then use a time-bounded Docker stop if necessary. The cleanup outcome is reported independently of X-05.

## Results

Each run writes a results.json file below tests/integration/results by default. --output can select an external directory. The report includes the checkout commit, checkout and ref fingerprints, test outcomes, actual image identities, and retained resources. Each check has a functional, security, documentation, environment, or suite classification. Result meanings are as follows.

Application-derived evidence is limited to pass conditions, counts and known categorical values. Unknown audit action names are counted. The model check emits a Boolean after checking its format and approved digest suffix. Raw audit rows, event IDs, model version strings, authentication data and clinical response bodies stay outside the report.

| Result | Meaning |
|---|---|
| PASS | The observed behavior meets the assertion. |
| FAIL | The assertion was exercised and the behavior differed. |
| BLOCKED | The result was inconclusive or a prerequisite, environment, or suite error prevented the check. |
| SKIPPED | An optional or out-of-scope check was intentionally omitted. |

Exit 0 means the runner completed. In strict mode it additionally means there were no FAIL or BLOCKED results. Strict mode returns 1 for either outcome. Exit 2 indicates a setup, orchestration or cleanup failure and is independent of strict mode. The rate-limit check uses a bounded burst of harmless GET requests and verifies the edge rejection; uncertain timing or attribution produces BLOCKED.

### Mapping and current baseline

| Earlier IDs | Integrated coverage |
|---|---|
| F-01–F-12 | Account setup, patient and assessment flows, consent and validation, prediction, feedback, transfer, deletion, MFA removal, and retraining queue behavior. |
| S-01–S-09 | TLS and headers, authentication, MFA, role and patient scoping, administrative projection, clinical immutability and logout. S-06.STATE records mutation checks separately. S-06.TRANSFER exercises read and prediction after transfer. |
| S-10–S-13, B-01 | Optional natural challenge expiry, skipped follow-up cases, bounded edge rate-limit check, and Chromium smoke test. |
| C-US-01.B and C-US-02.A | D2 HTTP 403 requirements for foreign prediction and for read and prediction after transfer, evaluated by operation name. |
| I-01 and I-02 | Network layout and privileges. I-00 adds the resolved Compose check. I-02 observes the API connection's login, effective role, role attributes, schema and database creation rights, and privileged role memberships. |
| D-01–D-07 | Stored fields, authorized note round trip, replication, audit events, pending job and logging. D-05.LOGIN, D-05.PREDICT, D-05.ATTRIBUTES and D-05.OUTCOME split the audit checks. |
| X-01–X-05 | Setup status, labeled resource shutdown, unchanged checkout and refs, and ordinary API lifecycle. Historical resource comparisons are outside the portable suite. |

With `--api-role application` and the production migrate/runtime split, I-02 is expected to pass. D-02 expects `feedbackNote` at rest in the AES-256-GCM `v1.` envelope (same as name/features); `D-02.API` still checks the authorized plaintext round-trip. D-05.LOGIN expects a correlated `LOGIN_FAILED` for a known-account invalid password; D-05.PREDICT expects a correlated `PREDICTION_DENIED` on foreign predict (403/404). RF-05 requires an actor, event, timestamp and outcome. The suite accepts an outcome encoded in an explicit value or a recognized event name. The ownership documentation checks `C-US-01.B` / `C-US-02.A` still fail while the API returns 404 instead of the D2-specified 403.

The ownership tests accept denial with no fixture data on either HTTP 403 or HTTP 404. The current service returns 404, so the two separate D2 assertions fail until the team resolves the documented contract. X-05 tracks the current shutdown behavior. These failures are included in strict exit status and are useful when evaluating future images.

S-06 and S-06.STATE bracket all five out-of-scope requests with authorized clinical snapshots. Each denial is checked for its status and an exact generic error from the test allowlist. Updating a generic message requires reviewing its privacy before allowing it. D-05 correlates the failed login and denied prediction using primary database event IDs present immediately after each request and absent immediately before it. It checks the actor, target, request family and outcome without comparing host and database clocks. The assertion expects the audit event to be committed as part of the HTTP request.

### Focused harness tests

Run the following command at the repository root. The tests exercise TAP classification, ownership ordering and response privacy, audit-event correlation, evidence redaction, and managed interruption of a disposable process tree. They do not require Docker or Chromium.

~~~sh
python -B -m unittest discover -s tests/integration -p test_reliability.py -v
~~~

The suite covers the synthetic stack and a limited browser flow. It leaves out concurrent remediation cases, specialized token testing, one-hour session expiry, production failover, load testing, full clinical UI coverage and model training or promotion.

AI assistance was used to adapt the test suite. Course tracking and human review follow RNF-19.
