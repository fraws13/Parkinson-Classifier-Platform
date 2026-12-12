# Deliverable 5 — Remaining Microtasks

## 1. Purpose

Checklist operativa di ciò che **manca ancora** per chiudere il track D5 / Tasks E2–H rispetto a:

1. i FAIL residui della suite di Antonio;
2. il piano interno del progetto (`docs/04_fourth_deliverable/03_effort…`, RF-21–RF-23);
3. la metodologia del corso (DevSecOps empirico, CSA STAR/CCM, stress perimetro vs elasticità).

Ogni microtask è pensato come unità piccola (idealmente ≤ 1–2 h di lavoro focalizzato) con criterio di “done” verificabile.

---

## 2. Stato già chiuso (non ripetere)

| ID | Tema | Evidenza |
| --- | --- | --- |
| Done | `I-02` least-privilege DB + migrate one-shot | `01_least_privilege_db_i02_remediation.md` |
| Done | `X-05` Node PID 1 / stop graceful | stesso note + Dockerfile API |
| Done | `D-02` cifratura `feedbackNote` | `02_feedback_note_encryption_d02_remediation.md` |
| Done | `D-05.LOGIN` audit login fallito | `03_login_failed_audit_d05_login_remediation.md` |
| Done | `D-05.PREDICT` audit predizione negata | `04_prediction_denied_audit_d05_predict_remediation.md` |
| Done (D4) | Compose 6 container, NGINX TLS + rate limit (RF-22 early) | D4 reports |
| Done (D4) | Docker Scout **BEFORE** + patch P0/P1 | `docs/04_fourth_deliverable/02_docker scout…` |
| Done (D4) | Postgres primary–replica streaming (senza failover auto) | D4; decisione hot standby: `06_redundant_storage_hot_standby_decision.md` |

**Gate obbligatorio prima di ogni verifica suite:** rebuild `parkinson-api:mvp` (e immagini toccate) dopo i fix sopra, poi:

```text
python -B tests/integration/run.py run --mode manual --api-role application --strict
```

(ripetere anche `--mode automatic` se richiesto dal piano demo).

---

## 3. Microtask residui — Suite Antonio (blocco A)

| ID | Microtask | Done when |
| --- | --- | --- |
| **A1** | Allineare denial ownership a **HTTP 403** su predict “foreign” (`C-US-01.B`) | `clinicalService.predict` (e controller) restituiscono `403` con messaggio generico allowlist; suite `C-US-01.B` PASS; `S-06` resta PASS |
| **A2** | Stesso contratto **403** su read/predict post-revoca (`C-US-02.A`: `revoked_read`, `revoked_predict`) | path get/predict dopo transfer → `403`; `C-US-02.A` PASS |
| **A3** | (Opzionale ma consigliato) Estendere audit denial anche a **GET paziente** / altri verb ownership se oggi solo predict è coperto | evidenza audit coerente; non rompere `D-05.*` |
| **A4** | Report remediation `C-US-*` in questa cartella (`06_…`) | nota D5 come `01`–`04` |
| **A5** | Rebuild immagini + suite `manual` + `automatic` `--api-role application --strict` | `exit_code: 0` (o solo SKIPPED ammessi); salvare `tests/integration/results/…` |

> Se il team decide di **tenere 404** per privacy (fail-closed), allora A1–A2 diventano: aggiornare D2 / acceptance criteria e far passare `C-US-*` come contratto documentale rivisto (serve decisione esplicita in report).

---

## 4. Microtask residui — Task E2 Scout AFTER / hardening (blocco B)

Allineati al piano §6 di `02_docker scout vulnerability report.md`.

| ID | Microtask | Done when |
| --- | --- | --- |
| **B1** | API Dockerfile: runtime `node:22-alpine` (o slim giustificato) + `apk upgrade` + `USER node` | build ok; processo non-root |
| **B2** | ML Dockerfile: `apt-get upgrade` su `python:3.12-slim` + `USER appuser` (no Alpine forzato per wheels glibc) | build + health `/health` |
| **B3** | Retraining worker: stesso upgrade + non-root + permessi `model_registry` | job/poll ok in Compose |
| **B4** | NGINX: `apk upgrade` e/o `nginx-unprivileged` (porte interne 8080/8443) | TLS + rate limit invariati dall’host |
| **B5** | **Obbligatorio:** secrets in RAM `tmpfs` `/run/secrets` (Compose) + helper `readSecretOrEnv` per `FIELD_ENCRYPTION_KEY_FILE` / `POSTGRES_PASSWORD_FILE` / `DATABASE_URL_FILE` (fallback ENV locale) | `docker inspect` non espone chiavi in chiaro nelle env tipiche; seed/migrate/API ok |
| **B5b** | (Opzionale) Postgres alpine image | Scout surface ridotta; replica/primary healthy |
| **B6** | Rieseguire `docker scout quickview` su tutte le immagini custom | screenshot/CLI in report |
| **B7** | Scrivere report Scout **AFTER** + tabella delta BEFORE→AFTER + rationale CVE residue (`RF-23`) | file in `docs/05_fifth_deliverable/` (es. `07_docker_scout_after…`) |
| **B8** | (Promosso D4) HMAC / firma artifact `.joblib` prima di `joblib.load` | worker/ml rifiutano modello non firmato; nota breve in report E2 o K8s |

> **B5** allinea Compose e K8s (**C2**): stessi file-secret montati in volume, non solo variabili d’ambiente.

---

## 5. Microtask residui — Tasks F+H Kubernetes (blocco C)

Allineati a RF-21, RNF-08 e forecast D4 (`kind` multi-node).

| ID | Microtask | Done when |
| --- | --- | --- |
| **C1** | Cluster locale multi-nodo (`kind`/`k3d`): 1 control-plane + ≥1 worker | `kubectl get nodes` Ready |
| **C1b** | Installare **metrics-server** su `kind` (patch `--kubelet-insecure-tls`) | `kubectl top nodes` / `kubectl top pods` funzionano; senza questo HPA resta `<unknown>` |
| **C2** | Namespace + Secret/ConfigMap; montare secret come file in RAM (allineato a **B5**, no secret in Git) | deploy senza `.env` committati; pod leggono `*_FILE` |
| **C3** | Manifests: Deployment API, ML, NGINX/Ingress; Service interni | pod Ready; no hostPort inutili |
| **C4** | Postgres: StatefulSet (+ PVC) primary; StatefulSet/Service replica streaming | dati persistenti a restart |
| **C4b** | **Fault injection DB primary** — scegliere **una** delle due (o entrambe): (1) `replicas=0` / stop primary → read-fallback su `REPLICA_DATABASE_URL` per SELECT, scritture errore controllato (no split-brain); (2) delete `postgres-0` su StatefulSet → PVC recovery, zero perdita dati | procedura + screenshot/log in report |
| **C5** | Model registry: PVC + mount `:ro` su ML, `:rw` su Job/worker | hot-swap demo possibile |
| **C6** | Retraining come `batch/v1 Job` (al posto del solo poll Compose) | Job completa / fallisce con log |
| **C7** | Ingress TLS + rate limit (riuso logica RF-22) | HTTPS esterno; 503 su burst login |
| **C7b** | Whitelist condizionale NGINX (`geo`/`map`) per client di carico **interno** al cluster (pod `wrk`) **oppure** target diretto sul Service backend — necessaria per **D1b** senza spegnere il rate-limit perimetrale | flood esterno ancora limitato; carico legittimo raggiunge i pod |
| **C8** | HPA su API e/o ML (dopo **C1b**) | `kubectl get hpa` con metriche reali (non `<unknown>`); scala sotto **D1b** |
| **C8b** | Sizing verticale: giustificare `requests`/`limits` CPU (e memoria) del singolo pod prima dei profili HPA | tabella sizing in report |
| **C8c** | Confronto **≥3 profili HPA** (es. Reattivo min=2 CPU 50%; Aggressivo min=2 CPU 30%; Proattivo min=4 CPU 50%) | tabella throughput, latenza media/StDev, timeout / cold-start |
| **C9** | NetworkPolicy minime (edge → api → ml/db) | traffico non autorizzato bloccato (test smoke) |
| **C10** | Demo self-healing: delete Pod **applicativo** → ripristino automatico | procedura + screenshot/log (`RNF-08` / acceptance D2 §8) |
| **C10b** | (Se non fatto in C4b) Demo persistenza: delete Pod Postgres StatefulSet → riparte dal PVC | dati clinici ancora presenti |
| **C11** | Runbook deploy K8s in `docs/05_fifth_deliverable/` | comandi riproducibili end-to-end |
| **C12** | (Stretch) mTLS East–West o nota “out of MVP locale” | o implementato o motivato come residual |
| **C13** | Osservabilità demo: **Kubernetes Dashboard** (RBAC Bearer Token + `kubectl port-forward`); opz. pgAdmin / Prisma Studio per ciphertext | utile in dry-run **E3** |

---

## 6. Microtask residui — Task G wrk / performance (blocco D)

**Importante:** un solo `wrk` da un IP esterno con rate-limit ON (es. 10 r/s) riempie di 503 e lascia i backend a CPU ~0% → **HPA non scala**. Servono **due esperimenti distinti**.

| ID | Microtask | Done when |
| --- | --- | --- |
| **D1a** | **Test 1 — Stress DoS perimetrale** (rate-limit ON, senza whitelist): flood su Ingress/NGINX | evidenza 503/429; HPA **non** scala su traffico malevolo (protezione costi); CPU backend ~idle |
| **D1b** | **Test 2 — Calibrazione HPA su carico legittimo**: `wrk` da pod interno e/o Service diretto + whitelist **C7b** | CPU/memorie pod salgono; HPA scale-out osservabile |
| **D1** | Script `wrk` ripetibili per D1a e D1b (parametri documentati) | repo script + README |
| **D2** | Tabella misure: throughput, latenza, errori, timeout per entrambi i test | report numerico |
| **D3** | Confronto esplicito vs SLA architetturale (es. 5 000 req/min) — **locale ≠ cloud SLA** | paragrafo gap analysis |
| **D4** | Correlare **D1b** + profili **C8c**: load ↔ replica count ↔ latenza | grafico o tabella unica |

---

## 7. Microtask residui — Report / demo / governance (blocco E)

| ID | Microtask | Done when |
| --- | --- | --- |
| **E1** | Indice D5 che elenca note `01`–`0N` + stato PASS/FAIL suite | questo file aggiornato o `00_index.md` |
| **E2** | Effort/variance D5 (ore consuntivo vs forecast D4) | `08_effort…` o sezione in relazione finale |
| **E3** | Dry-run demo 8–10 min (Compose + K8s healing + Scout before/after + Dashboard **C13** + DoS vs HPA) | checklist timing |
| **E4** | AI logs / RNF-19: sessione D5 registrata | template in `docs/ai_logs/` |
| **E5** | **Obbligatorio — CSA STAR / CCM (metodologia seminario corso)** — 4 passi: | capitolo relazione D5 completo |
| **E5.1** | Shared Responsibility Model + GDPR Art. 32 / Art. 82 (Controller medico-struttura vs Processor SaaS) | sezione SRM |
| **E5.2** | Fase 1 Threat-Informed: CSA Top Threats rilevanti per l’app (raccordo anche con tassonomia già in `02_cloud architecture.md`) | tabella minacce selezionate |
| **E5.3** | Fase 2 Risk-Based quantitativa: \(R = L \times I\) (Likelihood 6 fattori × Impact 4 fattori), matrice 5×5, soglia accettabile = 10; % mitigazione e n. minimo controlli CCM (foglio CSA / CCM del corso) | matrice + soglia documentata |
| **E5.4** | Fase 3: selezione controlli CCM ad alta copertura (es. DSP-07, IAM-03, TVM-07, AIS-04, DSP-17, IVS-03) + **rischio residuo post-trattamento ≤ 10** | mapping controllo ↔ evidenza tecnica (Scout, audit, secrets, ZAP…) |
| **E6** | **GDPR Art. 17 & Machine Unlearning** — sottosezione dedicata: conflitto cancellazione vs pesi ML; nostro vantaggio (retraining implementato, `deletePatient` controllato, zero ID in `model_registry`, riaddestramento da DB cifrato senza identificatori nel bundle) | paragrafo in relazione D5 / architettura |

---

## 8. Microtask residui — AppSec tooling Before → After (blocco F)

**Promossi a percorso principale** (verifica empirica dei controlli CCM di **E5.4**, tipicamente DSP-17 / AIS-04 / TVM-07). Tempo indicativo ~20 min via Docker.

| ID | Microtask | Done when |
| --- | --- | --- |
| **F1** | **Gitleaks** — Before → triage/fix → After | zero secret reali; screenshot before/after |
| **F2** | **Semgrep** (SAST OWASP su `apps/api`) — Before → triage FP → After | findings chiusi o accettati con rationale |
| **F3** | **OWASP ZAP** (DAST su `https://127.0.0.1`) — Before → fix/triage → After | headers CSP, X-Frame-Options, X-Content-Type-Options, Permissions-Policy (e affini) verificati; report after |
| **F4** | Collegare esplicitamente F1–F3 + **D1a** ai controlli CCM scelti in E5.4 | tabella “controllo CCM → evidenza tool” |

---

## 9. Ordine consigliato

```text
A (C-US 403 + suite green)
  → B (E2 slim/non-root + secrets tmpfs B5 + Scout AFTER)
    → C (K8s: C1 → C1b metrics-server → C2/B5 secrets → … → C7/C7b → C8*)
      → D (D1a DoS perimetro ≠ D1b carico legittimo + HPA profiles)
        → F (Gitleaks/Semgrep/ZAP Before→After)   // può correre in parallelo a E
          → E (STAR/CCM E5 + Art.17 E6 + demo E3)
```

Vincoli operativi:

1. Non fare **C8** senza **C1b** (metrics-server).
2. Non usare un solo flood wrk esterno per “provare” HPA: spezza **D1a** / **D1b** (+ **C7b**).
3. Secrets file (**B5**/**C2**) prima della demo “inspect env”.

---

## 10. Definition of Done (Deliverable 5 “chiuso” minimo corso)

- [ ] Suite Antonio: nessun FAIL obbligatorio (`C-US-*` risolti o contratto aggiornato).
- [ ] Scout BEFORE (D4) + AFTER (D5) con delta e rationale residue; immagini non-root.
- [ ] Secrets via file/tmpfs (Compose + K8s), non solo ENV.
- [ ] Cluster K8s + **metrics-server** + Ingress TLS; demo delete-pod app (**C10**) e evidenza PVC/DB (**C4b**/**C10b**).
- [ ] Doppio protocollo wrk (**D1a** DoS vs **D1b** HPA) + ≥1 profilo HPA documentato (ideale 3 in **C8c**).
- [ ] CSA STAR/CCM completo (**E5.1–E5.4**) + nota Art. 17 / unlearning (**E6**).
- [ ] Gitleaks + Semgrep + ZAP con ciclo Before→After (**F1–F3**).
- [ ] Note remediation in `docs/05_fifth_deliverable/` allineate allo stato reale.

---

## 11. Traceability

| Fonte | Uso |
| --- | --- |
| Suite Antonio / PR #8 | Blocco A |
| `docs/04_fourth_deliverable/02_docker scout…` §6 | Blocco B |
| `docs/04_fourth_deliverable/03_effort…` §6 | Blocchi B–E calendar |
| `docs/02_second_deliverable/01_requirements…` RF-21–23, acceptance | Blocchi C–D |
| `docs/02_second_deliverable/02_cloud architecture.md` (minacce) | raccordo **E5.2** |
| `docs/05_fifth_deliverable/07_container_compromise_blast_radius.md` | blast radius per container → **E5** / **C9** |
| Seminario corso CSA / CCM (matrice Threats vs CCM) | **E5** |
| Controlli CCM → tool | **F1–F4** |

AI assistance used to structure this checklist; human prioritization and execution remain required (**RNF-19**).
