# Deliverable 5 — B4 NGINX and TLS container hardening

**Phase 3C-quater · 16 December 2026 · technical PASS on 53/53 criteria.**
Independent review of the correction and human acceptance are pending.
The evaluation used `Antonio-hardening` at `5c8dee2271803e02e606d3342f006afa860a452d`
plus unstaged B4 changes. See the [RNF-19 log](../ai_logs/implementation/d5-b4-nginx-docker.md).

## Decision and history

B4 implements [RF-22 and RNF-09/12](../02_second_deliverable/01_requirements%20and%20sequence%20diagrams.md)
at the existing application perimeter. The [Compose deployment](../../deploy/docker-compose.yml)
now requires an externally provisioned TLS directory. Old Windows file
overrides must be retired before using this deployment. The API still builds
and serves React. No backend code, model, database or application dependency
changed.

| Stage | Result and decision |
| --- | --- |
| 3C | Stopped at B4-11 before building. Read-only Windows file and directory binds appeared as 0:0 with mode 0777. Both 101 and 65532 opened the disposable key for reading. Writes were denied. The earlier tracked files were checked by metadata only. |
| 3C-bis | The Docker-managed local ext4 volume passed 12 permission checks and four supplementary checks. No eligible user WSL2 distribution existed. The WSL bind alternative remains untested. The independently reviewed experiment justified a volume trial. |
| 3C-ter | Revalidated fresh TLS volumes against the actual candidate in normal Compose and the integration harness. Both passed B4-11. The Windows bind layout remains unsuitable. B4-52 failed after an unauthorized reduction of checkout coverage. B4-45 and B4-46 were blocked. |
| 3C-quater | Following explicit prospective authorization, restored the original snapshot and obtained fresh passing evidence for B4-45, B4-46 and B4-52. The previous failure remains on record. |

The approved design avoids reliance on host filesystem translation and an
extra WSL distribution. A dedicated volume has a separate lifecycle, so
operators must verify ownership, expiry and cleanup explicitly.

## Image and runtime contract

The [Dockerfile](../../deploy/nginx/Dockerfile) uses
`docker.io/nginx/nginx-unprivileged:1.30.9-alpine` in the same 1.30 family.
The [upstream project](https://github.com/nginx/docker-nginx-unprivileged)
supplies an unprivileged base. The project replaces its complete configuration.
The image starts NGINX directly as 101:101, avoiding template writers.
SIGQUIT requests graceful shutdown.

| Identity | SHA-256 |
| --- | --- |
| Upstream registry index | `4d4a6da0f8f556d28219a23cf9560936a6c340575989adb5446e56847bf74829` |
| Upstream Linux AMD64 manifest | `71d2ce6de87c7c4ead9f956db54d6002bf9eb4c60041ad49e4dc7c6fc659a2bc` |
| Upstream image configuration | `6f9399fd297824bb6698ec779f01025647b20ef199e40f3f93ae4ef25313a6e6` |
| Upstream local Docker ID | `4d4a6da0f8f556d28219a23cf9560936a6c340575989adb5446e56847bf74829` |
| Candidate local Docker ID | `94307a288636d485b0f7279409853bc133e830fa4ba3527e0a08b3ad4e8d389c` |
| Candidate Linux AMD64 manifest | `a8b0731157d51889d0d2bd7d9f2434976d9bb27f06d636c8be2cca8fb22f76b5` |
| Candidate image configuration | `ad8e5ceeeae4bd2a62865f70fa2bd260ef2d21ab52a38f3329407941222156e5` |

The measured local tag was `parkinson-phase3c-ter-5c8dee2-20261216-174414-nginx:b4`.
Use the ID of your own verified build. The index fixes the base. Alpine
repositories can change. A fresh no-cache upgrade kept 70 packages and updated
apk-tools and libapk from 3.0.9-r0 to 3.0.12-r0, busybox, busybox-binsh and
ssl_client from 1.37.0-r31 to 1.37.0-r32, and zlib from 1.3.2-r1 to 1.4-r0.
The base already supplied curl. No OpenSSL CLI installation for certificate
generation is needed in the NGINX image. No vulnerability reduction is inferred.

The [context allowlist](../../deploy/nginx/.dockerignore) permits only the
Dockerfile and nginx.conf. An in-memory image export check covered 1,025
regular file entries across 11 layers. No PEM private-key marker, common
private-key filename suffix or file in the certificate directory was found.
The embedded configuration matched the source byte for byte. This check is
bounded to those indicators and the reviewed build instructions.

The [configuration](../../deploy/nginx/nginx.conf) listens on 8080 and 8443.
Host 80 returns 301 to the original HTTPS host, path and query. Host 443
terminates TLS 1.2/1.3. Both routes use HTTP/1.1 to api:3001, with the
existing Host, client IP, forwarded protocol and cookie handling. The
10 MiB zones retain the binary remote-address key, nodelay and status 503.
The general zone allows 10 requests/s with burst 20. The login prefix,
including TOTP, overrides that zone at 1 request/s with burst 5. Express
retains its own 30 per 15 minute policy. Helmet owns browser headers.

All Linux capabilities are dropped. No-new-privileges and a read-only root
are enforced. PID and all five temporary paths live under /tmp on a 32 MiB
tmpfs owned by 101:101, mode 0700, with noexec, nosuid and nodev. In one
isolated bounded round trip, 64 KiB of input and an 8 MiB synthetic response
triggered both client and proxy temporary files. Space used rose from 4 KiB
to a sampled maximum of 4,412 KiB and returned to 4 KiB. 32 MiB gives over
seven times this observed peak and accommodates multiple buffers. Concurrent
production capacity remains unmeasured. The two limiter zones use separate
shared memory. Access and error output go to stdout and stderr.

## TLS ownership and fail-closed behavior

The [helper](../../deploy/nginx/tls_volume.py) explicitly targets a local
Docker context. It refuses collisions and checks the volume's receipt and
purpose labels, local driver and absence of driver options. A root process
with CHOWN alone restricts the new empty directory and transfers ownership.
It exits before generation. A UID 101 process with no capabilities creates
the pair in the volume with umask 0077. Helpers run offline with read-only
roots and a 32 PID limit. No helper mounts the Docker socket or repository.

The final directory /etc/nginx/certs is 101:101, mode 0500. It contains
only server.crt and server.key, both regular single-link files owned by
101:101 with mode 0400. The volume is read-only with copy-up disabled.
Validation checks pairing, validity, signature and SANs inside the volume.
The optional public export re-encodes the X.509 certificate as DER and
converts only that certificate to PEM. Trust remains scoped to the client.

In both arrangements UID 101 could traverse and open the key. UID 65532
could do neither. Both write opens returned EACCES. Directory traversal
and file modes can deny the operation before mount enforcement, so Linux
mount flags and Docker's mount settings were checked independently.
No additional groups or effective or bounding capabilities were present.
Checks used the actual candidate identity, live nginx -t, process metadata
and served certificate equality. Normal Compose refused an absent volume
before creating containers. Startup with absent, empty, incomplete or
unreadable material failed in both configuration layouts. No tracked or
baked-in certificate fallback exists.

## Provision and start a local demonstration

Prerequisites are a local Linux-container engine with cgroup v2 PID limits,
Docker Compose v2 with
external volumes and no-copy mounts, Python 3.10+ and a local socket or
named pipe. Use a Docker-managed local driver with no options and a supported
native filesystem. The helper verifies ext4, XFS, Btrfs or ZFS. Only ext4
was observed here. The helper needs neither a user WSL distribution nor host OpenSSL.
The separate legacy protocol checks used a capable OpenSSL client. Keep Docker access restricted.

Before starting, review the context and deployment target. The following
PowerShell example assumes a new lab, free ports and prepared backend images
and environment files per [B1–B3 §5](container_hardening_b1_b3.md#5-deploy-and-verify).
Do not repurpose an existing project, tag or volume. Use a private temporary directory
outside the checkout for the public certificate and override file. The
example uses Windows Docker Desktop. Select the intended local context on
other hosts. The helper image must already be present when provisioning.

~~~powershell
$context = docker context show
docker --context $context version --format '{{.Server.Os}}/{{.Server.Arch}}'
$helper = 'python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016'
docker --context $context image pull $helper
$lab = 'b4-' + [guid]::NewGuid().ToString('N')
$env:NGINX_TLS_VOLUME = "parkinson-tls-$lab"
$public = Join-Path $env:TEMP "$lab.crt"
python -B deploy/nginx/tls_volume.py create --context $context --volume $env:NGINX_TLS_VOLUME --public-cert $public
if ($LASTEXITCODE) { throw 'TLS provisioning failed' }
~~~

Record the context, project, volume, public certificate fingerprint and
creation receipt. The receipt is an ownership identifier. Never record
application environment values. The default name if no override is set is
`parkinson-tls-demo`. The CLI accepts `parkinson-tls-` plus a lowercase
alphanumeric and up to 62 additional lowercase letters, digits or hyphens.
Use `validate` to reuse an existing demo volume. Repeating `create` refuses
an existing name. Validation can export to a **new** .crt path if a client
needs its public trust anchor. No command replaces an existing identity.

For a new deployment, select a unique image in an external Compose override
and keep that file for the lifetime of the project. Build only NGINX. Ensure
all other tags already resolve to the intended images, using separate
backend image overrides as needed. Keep the same arguments on every call.

~~~powershell
$overlay = Join-Path $env:TEMP "$lab.yml"
"services:`n  nginx:`n    image: parkinson-nginx:$lab" | Set-Content -LiteralPath $overlay -Encoding ascii
$stack = @('--context',$context,'compose','-p',$lab,'--env-file','deploy/.env','-f','deploy/docker-compose.yml','-f',$overlay)
python -B deploy/nginx/tls_volume.py validate --context $context --volume $env:NGINX_TLS_VOLUME
if ($LASTEXITCODE) { throw 'TLS precondition failed' }
docker @stack config --quiet
if ($LASTEXITCODE) { throw 'Invalid configuration' }
docker @stack build --no-cache nginx
if ($LASTEXITCODE) { throw 'Image build failed' }
docker @stack up -d --no-build --pull never --wait
if ($LASTEXITCODE) { throw 'Inspect service health before use' }
docker @stack ps -a
curl.exe --cacert $public https://127.0.0.1/api/health
~~~

Use a curl build with scoped CA-file support or a test client that trusts
only the exported certificate. Do not install a test certificate into a
system trust store. The self-signed identity includes localhost and
127.0.0.1, but the normal application origin is https://127.0.0.1. Use that
origin for browser writes. A browser without scoped trust may display a
certificate warning. Port publication retains the existing host interface
policy. Use a controlled lab host.

Demo certificates last 30 days. Integration certificates last one day.
Validation checks expiry and requires at least one minute of validity.
Provision a fresh uniquely named demo volume and review its fingerprint
before an approved switch. Revalidate after deployment. Keep the previous
source until rollback and retention requirements are settled. The external
volume is independent of Compose teardown. Once the intended demo has been
decommissioned, confirm that no container, including a stopped one, still
uses the volume. Remove only the verified disposable source using its
original receipt and name. Never use a blanket prune.

~~~powershell
$receipt = Read-Host 'Recorded receipt for this disposable volume'
python -B deploy/nginx/tls_volume.py remove --context $context --volume $env:NGINX_TLS_VOLUME --receipt $receipt
~~~

If interrupted, preserve the volume for inspection. Check its labels,
creation time and consumers. Never retry ownership changes on an existing
volume. Removal is logical cleanup and does not guarantee media erasure.

## Verification and regression comparison

Docker Engine 29.10.1 and Compose 5.8.1 used Linux AMD64 containers on
Docker Desktop. The isolated normal project reused the [accepted B1–B3
images](container_hardening_b1_b3.md#23-reproducibility-and-measured-artifacts)
by verified ID. The lab override replaced only image selection, phase labels
and backend environment inputs for synthetic data. All eight container
identities were checked before start. Migration and registry initialization
exited zero. PostgreSQL primary and replica, ML, API and NGINX became healthy.
ML reported a loaded model. The real worker remained running as 10002 with
no restart. Only web 80/443 and loopback database 5432/5433 were published.

The embedded health check uses curl and the mounted certificate against
https://127.0.0.1:8443/api/health. It ran independently of integration
readiness. The normal NGINX master and 20 workers ran as 101:101. Ordinary
SIGQUIT exited zero in 0.452 s including CLI observation. A Windows text
comparison decoded the source as cp1252. The independent layer check and
a SHA-256 comparison of the actual file bytes confirmed identical UTF-8
content. No implementation or expected result was changed for this check.

| Focused host verification | Observed |
| --- | --- |
| Redirect, TLS and trust | Root and path with encoded query preserved. No 8443 leak. TLS 1.2 and 1.3 verified. For 1.0 and 1.1 the client emitted a ClientHello and received a server protocol-version alert. |
| Routing and headers | Health 200, unknown API JSON 404, guest 401, invalid origin 403. SPA fallback, JavaScript, CSS and WOFF2 succeeded. Single CSP, HSTS, nosniff and framing headers matched on HTML and API. |
| Request limits | At 32,768 bytes valid JSON reached the unknown API route. At 32,769 and 65,536 bytes Express returned JSON 413. At 65,537 bytes NGINX returned HTML 413. |
| Bounded general limiter | 32 harmless GETs produced 21 application 404s and 11 edge 503s with 11 matching zone log entries. Recovery verified. |
| Bounded login limiter | 8 harmless GETs produced 6 application 404s and 2 login 503s with 2 matching zone log entries. Recovery verified. |

See the [integration instructions](../../tests/integration/README.md).
The separate TLS gate checks both the exact image ID and the temporary
configuration. Each run creates a dedicated external volume with the
generated integration project identity. Only its public certificate is
staged for the host. The server certificate must equal that export before
browser testing. The normal demo volume cannot match the harness namespace.

Use the accepted backend tags and the reviewed candidate from your own
environment. The original snapshot processes all tracked regular files,
including any historical key, for aggregate integrity hashing. Only run
where this local access is authorized. The PowerShell commands assume local images,
a Chromium executable and a private report directory outside the checkout.
Run the normal deployment checks separately in an isolated project.

~~~powershell
$edge = Read-Host 'Reviewed local candidate tag'
$edgeId = docker --context $context image inspect --format '{{.Id}}' $edge
$api = Read-Host 'Verified API image'
$ml = Read-Host 'Verified ML image'
$browser = Read-Host 'Chromium executable'
$reports = Read-Host 'Private report directory'
python -B tests/integration/b4_tls_checks.py --context $context --image-id $edgeId
$common = @('--strict','--remove','--api-role','application','--api-image',$api,'--ml-image',$ml,'--edge-image',$edge,'--edge-id',$edgeId,'--postgres-image','postgres:16.16','--output',$reports)
python -B tests/integration/run.py --context $context run @common --edge-check-only
python -B -m unittest discover -s tests/integration -p test_reliability.py -v
python -B tests/integration/run.py --context $context run @common --mode manual --unit-tests --browser $browser
python -B tests/integration/run.py --context $context run @common --mode automatic --browser $browser
~~~

Preserve any inconclusive or failing result before investigating. Keep
the checkout unchanged until cleanup and X-03 have completed. The 13
standalone controls were already verified against the candidate in
3C-ter. Phase 3C-quater reused that evidence and ran the focused integration gate,
both strict modes and the unchanged reliability tests.

| Cohort | PASS | FAIL | SKIPPED | BLOCKED | Exit |
| --- | ---: | ---: | ---: | ---: | ---: |
| Historical manual strict | 45 | 0 | 3 | 0 | 0 |
| Historical automatic strict | 44 | 0 | 3 | 0 | 0 |
| Phase 3C-ter manual strict | 45 | 0 | 3 | 0 | 0 |
| Phase 3C-ter automatic strict | 44 | 0 | 3 | 0 | 0 |
| Phase 3C-quater manual strict | 45 | 0 | 3 | 0 | 0 |
| Phase 3C-quater automatic first attempt | 43 | 0 | 3 | 1 | 1 |
| Phase 3C-quater automatic single retry | 44 | 0 | 3 | 0 | 0 |

The table preserves raw counts. Both 3C-ter strict modes used the
unauthorized snapshot. Only the new manual and qualifying
automatic runs count toward the new 89 passes and six skips. S-10, S-11
and S-13 remained the three skips per mode. Chromium verified login,
dashboard, retraining status and logout in both qualifying runs. Manual U-01 reported npm 15/15. Historical harness reliability
was 15/15. Ownership and revocation preserved generic 404 responses.
D-07 reported no matches. The four results of the separate isolated gate
and 13 provisioning and negative controls are excluded from the 89 passes.
The five-service integration environment omits the worker. The normal
deployment check established its startup compatibility separately.

### Phase 3C-ter integrity failure and recovery

The original `integrity.py` snapshot hashes every regular tracked or
non-ignored untracked file. Its code remains unchanged. To avoid a direct
read of the tracked demonstration key, Codex substituted a local snapshot
in [run.py](../../tests/integration/run.py) before the focused gate and
both strict runs. For that path the substitute checked Git status, the
index entry and metadata. The other file hashes and ref comparisons
remained. This reduced coverage without authorization despite the extra
index digest. The exception is preserved in the 3C-ter archive. No
temporary edit to `integrity.py` was made.

All three 3C-ter reports included the extra index digest and recorded a passing
X-03 under that implementation. The two strict runs have identical checkout
fingerprints. These observations cannot establish the historical key-byte
comparison. Git may inspect file data when refreshing status. No file-open
trace establishes every process's access. Recovery excluded the key path
from worktree checks and ran no integration suites. The 89 reported passes include
two non-equivalent X-03 results. The 3C-ter verdict remains FAIL.

The first negative-control JSONL omitted the image ID. For B4-12 and
B4-53 only, recovery repeated the standalone offline controls once with
the exact image ID and source hashes recorded. The same 13 checks passed.
The original file remains intact and the duplicate outcomes are counted
once. This verification used no checkout snapshot.

### Phase 3C-quater restoration and revalidation

The operator expressly authorized the original integrity function to
process the historical key in local memory for aggregate hashing during
the new runs. This prospective authorization does not approve the prior
workaround. The runner imports `snapshot` from the unchanged
[integrity module](../../tests/integration/integrity.py) again. The local
function and its special case were removed. The original byte hashing,
symlink handling, dirty flag, HEAD and ref checks apply. No key material
or standalone key digest enters the evidence. The TLS fixtures still
use fresh synthetic material.

Four separate checks confirmed the function binding, stability after
cleanup, detection of an untracked synthetic file and detection of a
same-size content change with its modification time restored. The
focused gate passed I-00, I-01, X-02 and X-03. A passive observer recorded
the original function returning equal aggregate fingerprints at both
runner calls. Both strict modes then ran through the ordinary entry point.

The first automatic attempt recorded B-01 BLOCKED with a generic browser
error before any HTTP observations. Its TLS, X-03 and cleanup checks
passed. The precise cause is unknown. A single bounded retry used the
same settings and a fresh project, profile and TLS volume. B-01 passed
and the entire attempt exited zero. All four projects had distinct TLS
identities and were removed. No source or documentation changed during
any run. All 50 earlier technical passes remain applicable to the unchanged
candidate, deployments and application. The three outstanding criteria
passed on fresh evidence. Human approval is pending.

## Boundaries and residual risks

- Existing tracked TLS material, historical image layers and the shared
  repository-root build context remain open risks. Keep new inputs
  outside Git and all build contexts.
- Filesystem permissions cannot protect the key against trusted host
  administrators, Docker daemon controllers, an already compromised
  authorized NGINX process or a separately authorized writable mount.
  Keep the volume dedicated and access to the daemon restricted.
- A Docker local volume is persistent storage. Real issuance, delivery,
  rotation, backup and recovery policy require B5 coordination. The Docker
  volume cannot be directly transferred to Kubernetes. Revalidate projected
  ownership, modes, access policy, refresh and readiness independently.
- B5b, B6/B7, B8 and npm remediation remain separate. No Scout AFTER or
  performance test was run. Prior built-in bridge identity changes remain
  unexplained. The initial, post-cleanup and first recovery inventories
  matched. A later recovery check found a new built-in bridge created at
  21:47:21 UTC before the offline controls. The 28 other networks matched.
  The inventories immediately before and after the controls were equal.
  The 3C-quater baseline contained a different bridge created at 22:18:34
  UTC. Its identity remained stable through 3C-quater cleanup. The earlier
  changes remain unexplained. No network repair or settings change was
  attempted.
- All changes remain subject to independent review and human approval.
