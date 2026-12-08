# Web Application — Technical Report

## 1. Scope and implementation boundary

Definita l’architettura logica e i modelli di riferimento nel capitolo precedente, si procede
ora alla descrizione dell’implementazione tecnica del sistema. In questa fase, i pattern
astratti (Workload Distribution, Redundant Storage e Resource Pooling) vengono tradotti in componenti software concreti.

Il branch di lavoro contiene un MVP locale containerizzato (**6 container**) per il SaaS di classificazione della malattia di Parkinson descritto nei deliverable architetturali. L’applicazione web usa un frontend React, un backend Node.js/Express, un database PostgreSQL (primary + replica) accessibile tramite Prisma, un servizio Python FastAPI per l’inferenza ML sincrona (*Online Pool*) con hot-swap in RAM da Model Registry, e un worker Python isolato per il retraining asincrono (*Batch Pool*, RF-17 / SD-03). Avvio, migrazioni e verifiche locali sono nello stesso documento (sezioni 7.5, 9 e 10).

L’applicazione implementa due ruoli:

- **System administrator**: registra i medici, monitora la dashboard operativa, governa le policy e i job di retraining asincrono (con confronto metrico *Champion vs. Challenger* senza mai accedere a nomi pazienti o feature cliniche in chiaro), gestisce ownership paziente–medico e trasferisce i pazienti.
- **Doctor**: vede solo i pazienti attualmente assegnati, crea pazienti manuali, importa misure di test da JSON, revisiona le tre sezioni grafomotorie, esegue il workflow atomico *Predict → Mandatory Feedback* (singola predizione per test accoppiata crittograficamente a feedback clinico immutabile, RF-11) e consulta la timeline delle predizioni (RF-12).

Il runtime dimostrativo gira in Docker Compose su 6 container dietro un reverse proxy NGINX con terminazione TLS (certificato locale fidato `mkcert`) e rate limiting (RF-22). Sulle immagini dello stack è stata eseguita una baseline di vulnerability assessment (`docker scout quickview` e audit SCA), seguita dall’applicazione delle patch di sicurezza P0/P1 di fine 2026 (sezione 8.1). Restano fuori dall’MVP locale (mappati alla successiva milestone di orchestrazione): deployment Kubernetes (`Ingress`, `Deployments + HPA`, `batch/v1 Job`, `PVC`, `StatefulSet`), mTLS east–west tramite service mesh, WAF gestito, rebuild completo su basi `slim` non-root, prove di carico `wrk` e failover automatico della replica PostgreSQL.

Ogni microservizio descritto nelle sezioni successive (Frontend UI, Clinical Core & Auth, ML Inference + “registry”, Clinical DB) è stato containerizzato mediante Docker. Questa scelta architetturale risponde
alla necessità di risolvere la problematica nota nell’industria come "Matrix from Hell".
Questo concetto descrive la complessità combinatoria che emerge quando si tenta di eseguire molteplici applicazioni (con le proprie dipendenze specifiche) su molteplici ambienti
hardware o sistemi operativi diversi. Senza containerizzazione, la matrice di compatibilità (N applicazioni × M ambienti) diventa ingestibile, portando a conflitti di librerie e
incongruenze. Docker risolve questo problema incapsulando l’applicazione e tutte le sue
dipendenze in un’unità standardizzata (Container). Nel progetto, per ogni servizio è stato
definito un Dockerfile (multistadio dove utile), che parte da immagini base snelle e installa esclusivamente i pacchetti necessari, riducendo la superficie
di attacco.

## 2. High-level architecture

Lo stack Docker Compose (`deploy/docker-compose.yml`) scompone il sistema in **6 container a singola responsabilità**, con limiti espliciti di CPU e RAM che separano fisicamente il traffico clinico sincrono dal retraining batch:

```text
Browser (Doctor / Admin)
   |
   | HTTPS :443 (NGINX 1.30.8-alpine + mkcert local CA, HTTP :80 -> 301, rate limit, max 64k)
   v
[1] nginx  (parkinson-nginx:mvp)  --- unico entry point esposto sull'host (:80, :443)
   |
   | HTTP interno rete Compose (X-Forwarded-For -> trust proxy 1 hop)
   v
[2] api    (parkinson-api:mvp)    --- Node/Express (NODE_ENV=production) + UI statica React (:3001)
   |                                  RBAC · Ownership · TOTP 2FA · AES-256-GCM · HMAC pending token
   |
   +--> Prisma (adapter pg) --------> [5] postgres 16.16 (127.0.0.1:5432, Primary R/W, WAL streaming)
   |                                        |
   |                                        +--> streaming --> [6] postgres-replica 16.16 (127.0.0.1:5433, RO)
   |
   +--> HTTP interno (:8000) -------> [3] ml (parkinson-ml:mvp)  [Online Pool: 1.0 CPU / 768M]
                                            |  FastAPI stateless · /predict · /reload (hot-swap in RAM)
                                            |  mount :ro (sola lettura, minimo privilegio)
                                            v
                                     [ volume: model_registry ]  (active.json + *.joblib · zero ID pazienti)
                                            ^
                                            |  mount :rw (scrittura controllata)
                                      [4] retraining-worker (parkinson-retraining:mvp) [Batch Pool: 1.0 CPU / 1G]
                                            |  polling PG16 RetrainingJob · decrypt AES-256-GCM solo in RAM
                                            |  5-Fold CV · Champion-Challenger · POST http://ml:8000/reload
                                            +--> legge solo da PG16 cifrato (zero CSV nell'immagine)
```

Confini di fiducia e isolamento a minimo privilegio:

- **Singolo punto d’ingresso applicativo**: solo `nginx` pubblica porte web sull’host (`80`, `443`); `api` (`3001`) e `ml` (`8000`) usano esclusivamente `expose` sulla rete interna Compose, mentre PostgreSQL espone `5432`/`5433` unicamente sul loopback locale (`127.0.0.1`) per il tooling amministrativo.
- **Volume condiviso `model_registry` a minimo privilegio**: montato in sola lettura (`:ro`) su `ml` e in lettura/scrittura (`:rw`) solo su `retraining-worker`; contiene esclusivamente bundle `.joblib` versionati e il puntatore `active.json`, con **zero identificativi paziente**.
- **Resource Pooling fisico**: `ml` dispone di quote dedicate (`cpus: '1.0'`, `memory: 768M`) separate da `retraining-worker` (`cpus: '1.0'`, `memory: 1G`), prevenendo fenomeni di *noisy neighbor* o contesa CPU/RAM durante la cross-validation.
- **Immagini container prive di dataset (`data-free images`)**: `X_train.csv` e `y_train.csv` sono esclusi tramite `.dockerignore` e non vengono mai copiati in `deploy/retraining/Dockerfile`; il worker legge direttamente i record cifrati da PostgreSQL decifrandoli solo in RAM.

In sviluppo senza Compose, Vite può fare proxy HTTP verso l’API locale; in dimostrazione RF-22 il browser parla solo con NGINX su `https://127.0.0.1`.

Il frontend non chiama mai direttamente il servizio Python. Node valida la sessione autenticata, verifica l’ownership medico–paziente corrente e controlla la persistenza di assessment e risultato di predizione prima di restituire dati al browser.

Il backend segue questo flusso di richiesta:

```text
Route → authentication / role middleware → controller → service → Prisma
```

Il service layer riceve il client database tramite dependency injection. Questo mantiene l’accesso ai dati testabile (database temporanei isolati) e tiene i controlli di autorizzazione vicini alle query cliniche. L’ownership non è decisa solo in UI.

Il progetto usa workspace npm: `apps/web` è React/Vite, `apps/api` è Node/Express.

## 3. Repository organization

```text
apps/web/
  src/
    main.jsx                    React entry point, CSS e font locali
    App.jsx                     Session state and page selection
    components/                 UI, AssessmentForm, ConsentGate, feedback, timeline
    layouts/                    WorkspaceLayout: sidebar, header, footer
    pages/
      LoginPage.jsx             Login + step TOTP
      AccountPage.jsx           Password change + TOTP enrollment
      admin/                    Dashboard, doctors and assignments
      doctor/                   Patient list and patient detail
    hooks/                      Live polling hook
    services/                   Frontend HTTP client
    utils/                      Formatting, feature labels and JSON import
    styles/                     Theme, components, workspace and login CSS

apps/api/
  src/
    server.js                   HTTP server, PostgreSQL, build frontend
    app.js                      Express composition root
    routes/                     Endpoint definitions
    controllers/                HTTP request and response handling
    services/                   Domain logic and transactions
    middleware/                 Session, role, origin and error handling
    security/                   Field crypto (AES-GCM), TOTP helpers, HMAC pending token
    validators/                 Zod request validation (incl. mandatory feedback rules)
    db/                         Prisma client creation (adapter pg)
    telemetry/                  Process-local latency observations
  prisma/
    schema.prisma               Database model (PostgreSQL, incl. RetrainingPolicy/Job)
    migrations/                 Versioned SQL migrations, vincoli, trigger, governance ML
    seed.js                     Account iniziali e 72 soggetti demo
    configure-demo.js           Explicit local demo credential setup
  test/                         Unit test AES-256-GCM e atomicità/immutabilità clinica

py/
  api/api_predict.py            FastAPI prediction + RAM hot-swap (/reload) da Model Registry
  worker/retrain_worker.py      Worker asincrono di retraining e gate Champion-Challenger
  train.py                      ML pipeline and model bundle creation
  prepare_demo.py               Reproducible local model reconstruction

deploy/
  docker-compose.yml            6 container: NGINX + api + ml + retraining-worker + PG primary/replica
  nginx/                        TLS termination (1.30.8-alpine), rate limit, reverse proxy
  api/Dockerfile
  ml/Dockerfile
  retraining/                   Dockerfile + requirements.txt del worker batch isolato

contracts/
  feature_schema.json           Shared 63-feature contract
  dataset_split.json            Reconstructed train/test subject split

examples/
  manual-patient-test-example.json
```

## 4. Frontend implementation

### 4.1 Authentication and workspace layout

`App.jsx` verifica la sessione corrente tramite `/api/auth/me`. Gli utenti non autenticati vedono la login. Gli autenticati ricevono un workspace la cui navigazione dipende dal ruolo, inclusa la pagina **Account**. Il login accetta username oppure email degli account esistenti.

Il frontend non memorizza password e non decide l’autorizzazione. La navigazione è solo presentazione: ogni operazione protetta è ricontrollata dal backend.

Se l’account ha TOTP attivo, dopo username/password la UI mostra lo step **Verifica 2FA** (codice a 6 cifre) prima di entrare nel workspace. `POST /api/auth/login` restituisce `requiresTotp` e `challengeToken`; la cookie di sessione nasce solo dopo `POST /api/auth/login/totp`. La sfida scade in 5 minuti.

Il workspace include:

- navigazione role-specific (inclusa Account);
- riepilogo utente autenticato;
- logout;
- layout responsive;
- etichette esplicite su dati demo e target SLA non certificati.

### 4.2 Administrator pages

L’amministratore può accedere a:

- **Dashboard**: conteggi medici/pazienti operativi/transfer, latenza API process-local, eventi audit recenti, target SLA della fase architetturale e sezione dedicata **Model Governance & Asynchronous Retraining**;
- **Doctors**: medici registrati, username, email, carico pazienti, registrazione e rimozione controllata;
- **Assignments**: ownership corrente e transfer atomici.

Il pannello **Model Governance & Asynchronous Retraining** nella dashboard (aggiornato in polling ogni 5 secondi tramite `GET /api/admin/retraining`, senza mai esporre nomi pazienti o feature cliniche in chiaro) è organizzato in due colonne:

- **Colonna sinistra (Policy & Controlli)**: badge del modello attivo in RAM (`ml:8000/health`), contatore della finestra di feedback (`N`) dall’ultimo job completato, tasso d’errore clinico validato rispetto alla soglia configurata, numero di nuovi test manuali validati (`newSamplesCount`), file bundle attivo nel registry, form di aggiornamento soglie (`PUT /api/admin/retraining/policy`) e pulsante **Avvia retraining** (`POST /api/admin/retraining/trigger`, abilitato solo in assenza di job attivi e con almeno 1 nuovo test clinico validato, altrimenti bloccato con `409 Conflict`).
- **Colonna destra (Confronto Champion vs. Challenger)**: card affiancate *Modello Precedente* vs. *Nuovo Modello Testato* (algoritmo, hash versione, **F1 Macro**, **Accuracy** con delta percentuale e dimensione del training set) accompagnate da un riquadro esplicativo sull’esito di promozione (`SUCCEEDED`) o rifiuto conservativo (`REJECTED`).

La dashboard effettua polling ogni cinque secondi. Le osservazioni di latenza sono misure process-local dell’API Node (campioni HTTP del processo corrente, percentuale senza 5xx, tempo dall’avvio): non certificano uptime esterno, qualità del modello o lo SLA cloud.

La registrazione medici è riservata all’amministratore. La rimozione medico richiede il **transfer obbligatorio** di tutti i pazienti assegnati. Nella stessa transazione vengono revocate sessioni e sfide TOTP. Se non c’è storico audit l’account viene eliminato; altrimenti viene soft-disattivato (`active=false`) così lo storico resta referenziabile, mentre login e API cliniche falliscono chiusi. L’account amministratore unico non è rimovibile da questa route.

### 4.3 Doctor pages

Il medico vede solo i pazienti che soddisfano entrambe le condizioni:

1. assegnazione corrente all’utente autenticato;
2. paziente operativo (`TRAIN` verificato oppure creato manualmente).

In pratica sono visibili i 57 soggetti di training e i pazienti manuali. I 15 soggetti di test, e gli importati senza split verificato, restano nel database a fini di valutazione/governance ma sono esclusi da liste operative, conteggi, accesso clinico diretto e transfer operativi. L’assegnazione al singolo medico continua a valere sui pazienti operativi.

Il medico può:

- creare un paziente manuale (assegnazione derivata dalla sessione);
- aprire la cartella paziente;
- aggiungere un assessment manuale (63 chiavi feature);
- importare valori da JSON;
- ispezionare i valori per task grafomotorio;
- richiedere una singola predizione per assessment (con Hard Gate consenso GDPR Art. 6; il salvataggio di un nuovo test avvia automaticamente la predizione e apre una modale non chiudibile accidentalmente);
- confermare o correggere obbligatoriamente la predizione (`Confirm` / `Correct manually`, con nota clinica motivazionale obbligatoria in caso di correzione) finalizzando atomicamente predizione e feedback immutabile (RF-11);
- consultare la timeline delle predizioni validate sul paziente (RF-12);
- eliminare un paziente manuale senza storico di transfer, con conferma esplicita (i test e i risultati collegati vengono eliminati e l’azione va in audit).

Per le misure sconosciute si usa `null`. Un test interamente vuoto viene rifiutato. Le frazioni `_pct` devono essere tra 0 e 1. L’imputazione di dati mancanti non garantisce un risultato attendibile: usare acquisizioni complete ove possibile.

### 4.4 Account (medico e amministratore)

Da **Account**:

- cambio password (min. 12 caratteri) con revoca forzata di tutte le sessioni; al successo l’utente deve rieffettuare il login;
- enrollment TOTP opzionale (QR Authenticator, secret in chiaro solo in quel passaggio, conferma con codice a 6 cifre); il secret è cifrato a riposo; con 2FA attiva il login è a due passi;
- disattivazione 2FA con password + codice TOTP correnti.

### 4.5 Tema grafico

L’interfaccia riprende la presentazione del primo deliverable: fondo rosa chiarissimo (`#fff7f7`), titoli e azioni antracite (`#4d4b4b`), pannelli bianchi, bordi sottili e geometrie squadrate. I titoli usano Bebas Neue (distribuzione web regular; il PDF usa anche la variante bold), i testi Open Sauce One. I font arrivano da pacchetti Fontsource in locale, senza richieste a Google Fonts.

Gli stili sono separati in `styles/index.css` (token e regole base), `components.css`, `workspace.css` e `login.css`. I colori di errore e conferma restano distinti sul piano semantico; nessuna classe clinica è identificata solo dal colore. Non sono state copiate immagini dal PDF.

## 5. JSON assessment import

Il flusso di import è nella cartella paziente e nel form condiviso. Dalla cartella di qualsiasi paziente assegnato (manuale o da dataset) il medico sceglie **Importa JSON** o **Aggiungi test**. Il file è letto nel browser; i valori validi compilano il modulo del nuovo test. Prima del salvataggio il medico conferma il consenso e può correggere i dati importati.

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

Formato accettato: un oggetto JSON con `features`:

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

I nomi feature sono validati contro `contracts/feature_schema.json`. Sono ammessi numeri finiti e `null`. La UI mappa:

- `t1_*` → Spirale;
- `t2_*` → lettera “l” ripetuta;
- `t3_*` → bigramma “le”.

Il browser rifiuta JSON malformato, campi sconosciuti, valori non finiti, percentuali fuori da `0–1` e file > 64 KB. I campi non validi sono elencati in pagina; i campi validi restano in bozza. L’import non salva automaticamente e il file sorgente non viene memorizzato. L’import JSON è disponibile per ogni paziente assegnato in fase di nuovo test, non solo per i pazienti creati a mano.

L’[example JSON](../../examples/manual-patient-test-example.json) contiene tutte le 63 feature e lascia la classificazione al modello.

### 5.1 Hard Gate per la privacy (Art. 6 GDPR)

Ogni volta che il medico inserisce un vettore di feature — a mano o importando un JSON — è presente una checkbox obbligatoria per la conferma di acquisizione del consenso informato al trattamento dei dati sanitari dal paziente. La stessa conferma è richiesta prima di **Predict**. Senza la spunta attiva, la pressione del pulsante di salvataggio o predizione mostra un messaggio di errore (come mostrato in Figura 3.8), impedendo tecnicamente l’elaborazione di dati senza base giuridica (conformità all’Art. 6 del GDPR). Il testo include un collegamento alla visualizzazione dell’[Art. 6 GDPR](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32016R0679#d1e1888-1-1). L’API rifiuta le richieste prive di `informedConsent: true`.

## 6. Atomic prediction & mandatory feedback flow

Per prevenire incoerenze di audit, sovrascritture silenziose di predizioni precedenti o valutazioni prive di validazione medica (che altererebbero il tasso d’errore per il retraining automatico), la predizione e il feedback clinico seguono un **protocollo atomico a due fasi** accoppiato tramite token firmato **HMAC-SHA256**:

```text
Doctor UI                    Node Clinical Core                     Python ML             PostgreSQL
   |                                 |                                  |                      |
   |-- POST /assessments (+GDPR) --->|---- INSERT Assessment ---------->|--------------------->|
   |                                 |                                  |                      |
   |-- POST /predict (+GDPR) ------->|---- ownership & IS NULL check -->|--------------------->|
   |                                 |---- POST /predict (63 feat) ---->|                      |
   |                                 |<--- {prediction, model_version} -|                      |
   |<-- {label, pending_token} ------|  (NON persistito su DB)          |                      |
   |                                 |                                  |                      |
   | [Modale Feedback Obbligatoria]  |                                  |                      |
   | (refresh/annulla = abort pulito)|                                  |                      |
   |                                 |                                  |                      |
   |-- POST /feedback (+token) ----->|-- verifica HMAC + ownership ---->|                      |
   |                                 |-- TX: UPDATE WHERE NULL + Audit + evaluateTrigger ----->|
   |<-- 200 Committed Assessment ----|                                  |                      |
```

1. **Fase 1 — Predizione pendente non persistita (`POST /api/clinical/patients/:patientId/assessments/:assessmentId/predict`, con `informedConsent: true`)**:
   - Node verifica sessione medico, ownership corrente, Hard Gate consenso e che `assessment.predictedLabel` sia `null` (se già classificato risponde **`409 Conflict`**, imponendo la creazione di un nuovo assessment per ulteriori valutazioni).
   - Node invoca l’endpoint interno Python `ml:8000/predict` (che valida le 63 feature e applica la pipeline in RAM; se il modello non è disponibile risponde `503` senza classi stub), rivaluta l’ownership e **non scrive ancora sul database**.
   - Restituisce `{ prediction, label, model_version, predicted_at, pending_token }`, dove `pending_token` (`apps/api/src/security/pendingPrediction.js`) è firmato con **HMAC-SHA256** (chiave da `FIELD_ENCRYPTION_KEY`, `TTL = 30 minuti`, verifica in tempo costante `timingSafeEqual`) e vincolato alla tupla `(patientId, assessmentId, doctorId, prediction, label, modelVersion, predictedAt)`. Se il medico aggiorna la pagina o annulla prima dell’invio del feedback, nessun dato incompleto resta su PostgreSQL.
2. **Fase 2 — Validazione clinica obbligatoria e commit atomico (`POST .../feedback`)**:
   - La UI apre una modale non chiudibile tramite backdrop o `Escape` (`dismissible={false}`) con controllo binario (`Conferma` / `Correggi manualmente`). In caso di `CORRECTED`, lo schema Zod (`apps/api/src/validators/clinical.js`) impone la `clinicalLabel` opposta (`H` ↔ `PD`) e una **nota clinica motivazionale obbligatoria** (non vuota, max 500 caratteri).
   - Verificata la firma HMAC, la scadenza e il binding del `pending_token`, Node apre un’unica transazione PostgreSQL in cui riesegue il controllo fail-closed di ownership, effettua un `updateMany` condizionale protetto da `predictedAt: null, feedbackAt: null` (`409 Conflict` su invii duplicati o concorrenti), salva insieme predizione e feedback immutabile, registra gli eventi audit `PREDICTION_CREATED` e `PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED` e valuta l’innesco automatico del retraining (`retraining.evaluateAndTrigger`).

Il modello iniziale è ricostruito dallo seed versionato con split stratificato 57/15 (`contracts/dataset_split.json`, `random_state=42`) e selezione Mutual Information deterministica. Si tratta di una baseline didattica sul subset PaHaW (circa `F1 ~60.7%` e `Accuracy ~62.3%` in 5-Fold CV sui 58 casi operativi), non di una validazione diagnostica clinica.

### 6.1 Asynchronous Retraining Worker, Champion–Challenger Gate e Hot-Swap in RAM (RF-17, SD-03)

Il servizio isolato `retraining-worker` (`py/worker/retrain_worker.py`) implementa il ciclo di riaddestramento asincrono senza impattare la latenza delle predizioni online:

1. **Ingestione esclusiva da DB cifrato (zero CSV nell’immagine)**: prelevato un job `PENDING` (`FOR UPDATE SKIP LOCKED`), il worker interroga PostgreSQL unendo `Assessment` e `Patient`, includendo i soggetti `TRAIN` e gli assessment manuali validati dal medico (`clinicalLabel IN ('H', 'PD')`), ed **escludendo rigorosamente tutti i soggetti `datasetSplit = 'TEST'`** per impedire data leakage sul test hold-out. I vettori `v1.<iv>.<tag>.<ciphertext>` vengono decifrati con `AESGCM` **esclusivamente in RAM**, senza mai scrivere CSV o feature in chiaro su disco o nel `model_registry`.
2. **Valutazione Champion–Challenger su fold identici**: sugli stessi split stratificati (`StratifiedKFold`, `n_splits=5`, `random_state=42`), il worker valuta il *Champion* attualmente attivo rispetto ai due candidati *Challenger* di progetto (`linear_svm` e `random_forest`, ciascuno con `SimpleImputer(median)` → `StandardScaler` → `SelectKBest(MI, k=20)`).
3. **Promotion Gate formale anti-regressione**: il miglior Challenger viene promosso solo se soddisfa contemporaneamente:
   - guadagno minimo di qualità bilanciata: `challenger_f1 >= champion_f1 + 0.01` (`+1%` su `f1_macro`);
   - guardia di sensibilità clinica sui casi Parkinson: `challenger_recall_pd >= champion_recall_pd - 0.02` (calo massimo tollerato del `2%` sulla recall della classe `PD = 1`).
4. **Esito e Hot-Swap zero-downtime**:
   - Se **promosso** (`status = 'SUCCEEDED'`, `promoted = true`), il worker riaddestra il Challenger sull’intero training set aggiornato, salva il nuovo bundle `.joblib` (privo di ID paziente) in `model_registry`, aggiorna atomicamente `active.json` (`os.replace`, preservando il bundle precedente per rollback), invoca `POST http://ml:8000/reload` e registra `RETRAINING_SUCCEEDED`. Nel servizio `ml` (`py/api/api_predict.py`), `_resolve_model_path` confina il percorso dentro `MODEL_REGISTRY_DIR`, verifica la conformità alle 63 feature del contratto e sostituisce il bundle in RAM sotto lock (`_MODEL_LOCK`) senza riavviare il container.
   - Se **rifiutato** (`status = 'REJECTED'`, `promoted = false`), `model_registry` non viene toccato e `/reload` non viene invocato: il Champion attivo continua a servire traffico senza interruzioni, mentre metriche comparative e motivazione vengono salvate in `RetrainingJob` con audit `RETRAINING_REJECTED`.

## 7. Gestione della persistenza (Database Layer)

### 7.1 PostgreSQL (primary + replica)

Il fondamento dell’infrastruttura dati è un cluster PostgreSQL, configurato per garantire
la ridondanza e la sicurezza del dato. L’architettura implementata traduce in
pratica il pattern Redundant Storage Architecture attraverso una configurazione Master–Slave Replication:

- **Nodo Primary (Master)**: unica istanza autorizzata alle scritture (INSERT, UPDATE, DELETE). Questo vincolo garantisce la consistenza e previene conflitti di aggiornamento.
- **Nodo Replica (Slave)**: copia in streaming del Master, dedicata a letture (SELECT) e dimostrazione di bilanciamento read/write. Failover/promotion automatica resta Arch. only.

Clinical & Identity DB: primary–replica PostgreSQL in streaming; l’applicazione scrive sul primary; la replica è in sola lettura.

A livello applicativo, i campi clinici sensibili (`Patient.name` e `Assessment.features`) e i secret TOTP sono cifrati con **AES-256-GCM** in Node prima della persistenza tramite Prisma (`FIELD_ENCRYPTION_KEY`, 32 byte in base64, ad esempio `openssl rand -base64 32`). Il decrypt avviene solo nel Clinical Core dopo il controllo di ownership. L’admin non riceve feature né risultati in chiaro. La scelta di questi campi limita l’impatto su query e viste admin. Ogni ulteriore colonna cifrata impedisce la ricerca SQL sul chiaro e aggiunge decrypt in lettura. I dati di seed già presenti in chiaro restano leggibili (compatibilità); i nuovi insert sono cifrati. Il file `.env` non va versionato.

È possibile visualizzare Prisma Studio / DBeaver connesso al database `parkinson`, con le tabelle cliniche popolate, a conferma della catena Backend → PostgreSQL.

`npx prisma studio` all’interno della cartella `apps/api` (con `DATABASE_URL` verso il primary).

### 7.2 Prisma models

I modelli principali sono:

- `User`: account medico o amministratore, username, email, password hash, flag `active`, campi TOTP (secret cifrati) e stato 2FA;
- `Session`: token di sessione in hash e scadenza;
- `TotpChallenge`: sfida breve in hash dopo password ok quando la 2FA è attiva;
- `Patient`: codice applicativo, eventuale subject ID dataset, nome opzionale (cifrato), split e medico corrente;
- `Assessment`: payload feature (cifrato), schema version, source, reference label, campi predizione e feedback clinico;
- `PatientTransfer`: storico transizioni di ownership;
- `RetrainingPolicy`: soglie configurabili dall’amministratore per l’innesco automatico del retraining (`minFeedbackCount`, default `10`; `errorRateThreshold`, default `0.6`);
- `RetrainingJob`: coda persistente e storico audit dei job asincroni (`PENDING`, `RUNNING`, `SUCCEEDED`, `REJECTED`, `FAILED`), motivo d’innesco, metriche comparative *Champion vs. Challenger* (`championScore`, `challengerScore`, `championAccuracy`, `cvAccuracy`), versioni modello, flag `promoted` e motivazione;
- `AuditLog`: actor, action, target e timestamp.

Il database usa PostgreSQL tramite l’adapter Prisma `pg`. Le modifiche strutturali sono versionate in `apps/api/prisma/migrations` (incluse le migrazioni TOTP MFA e le tre migrazioni additive di governance ML: `retraining_governance`, `retraining_promotion_gate`, `retraining_champion_accuracy`).

### 7.3 Ownership and transactions

L’ownership del paziente deriva dalla sessione autenticata. Identificativi medico forniti dal client non sono usati come claim di autorizzazione.

Il transfer paziente usa una transazione e un `expectedDoctorId` corrente: l’update riesce solo se l’assegnazione attesa è ancora valida. Storico e audit stanno nella stessa transazione. Così una schermata admin stale non sovrascrive un transfer concorrente.

L’eliminazione di un paziente manuale verifica ownership e storico transfer in transazione. Gli assessment cascano con il paziente; l’azione è registrata in audit.

La rimozione medico richiede migrazione pazienti, poi revoca immediata delle sessioni. Account senza storico audit: delete fisico. Account con audit: soft-deactivate in place, così le FK dell’audit restano valide e l’autenticazione successiva è bloccata.

### 7.4 Singleton administrator

La migration iniziale aggiunge vincoli per lo slot amministratore e le regole di ruolo (CHECK e trigger PL/pgSQL per il singleton amministrativo e per l’assegnazione a medici attivi). Prisma non rappresenta questi controlli per intero nel modello: le migrazioni che ricostruiscono queste tabelle devono mantenere i vincoli SQL.

Il seed crea l’amministratore e tre medici demo con password da `.env` locale e distribuisce i 72 soggetti fra i tre medici. Esecuzioni successive non sovrascrivono password, assegnazioni o storico già presenti. Le password sono hashed con bcrypt. `.env` e i volumi DB locali non sono versionati.

Account iniziali (password solo locali, non nel repository):

- `admin@parkinson.local` — `ADMIN_PASSWORD`;
- `rossi@parkinson.local`, `bianchi@parkinson.local`, `verdi@parkinson.local` — `DOCTOR_PASSWORD`.

Le password condivise fra i medici del seed sono una facilitazione demo. Prima di un impiego reale servono credenziali individuali e cambio password.

Il comando `npm run demo:configure`, dopo seed e migrazioni, imposta gli username `admin`, `medic`, `medic2`, `medic3` (ed eventuali medici aggiuntivi numerati) con password demo condivisa e revoca tutte le sessioni. Non va eseguito su dati reali: lo script è bloccato con `NODE_ENV=production`.

### 7.5 Versionamento del database

Le modifiche strutturali si descrivono in `schema.prisma`, poi si genera una nuova migrazione da `apps/api`:

```sh
npm run db:migrate -- --name descrizione_modifica
```

Si versionano schema e cartella delle migrazioni. Il volume Docker conserva i dati PostgreSQL locali. Le migrazioni già presenti si applicano con `npm run db:deploy` dalla radice. Non usare `db push` al posto delle migrazioni. Il versionamento non sostituisce i backup dei dati.

## 8. Security controls in the MVP

I controlli locali implementati includono:

- bcrypt password hashing;
- session token hashed;
- cookie HttpOnly e SameSite;
- cookie Secure in production mode (`NODE_ENV=production` abilitato nello stack Compose dietro terminazione HTTPS di NGINX);
- configurazione `trust proxy` a 1 hop su Express dietro NGINX per preservare l’IP client reale nel rate limiting applicativo;
- middleware di ruolo admin/doctor;
- ownership check sulle query cliniche + recheck in write transaction su predict/feedback;
- request origin checks sulle chiamate API state-changing;
- limiti di size sul body HTTP/JSON (`64kb` sul bordo TLS NGINX e `32kb` sul parser Express);
- rate limiting login (API) e rate limiting edge/login (NGINX, RF-22): 10 req/s sul bordo, 1 req/s sul login; oltre soglia NGINX risponde 503;
- Helmet security headers;
- validazione Zod;
- Hard Gate consenso informato (`informedConsent`) su creazione test e predizione (Art. 6 GDPR);
- workflow clinico atomico a 2 fasi con token pendente firmato **HMAC-SHA256** (`timingSafeEqual`, TTL 30m), singola predizione per assessment (`409 Conflict`) e feedback clinico immutabile con nota obbligatoria sulle correzioni (`PREDICTION_CREATED` + `PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`);
- Resource Pooling fisico tra pool online (`ml`: `1.0 CPU / 768M`, mount `model_registry:ro`) e pool batch (`retraining-worker`: `1.0 CPU / 1G`, mount `model_registry:rw`, immagini prive di CSV e decrypt AES-256-GCM solo in RAM) con Promotion Gate anti-regressione *Champion–Challenger*;
- cambio password con revoca forzata di tutte le sessioni;
- TOTP MFA opzionale per medico e amministratore (QR Authenticator, secret AES-GCM, challenge di 5 minuti prima della cookie di sessione);
- rimozione medico con transfer obbligatorio e revoca sessioni (delete o soft-deactivate);
- audit su registrazioni, transfer, assessment, predizioni, feedback, job di retraining, eventi TOTP e cancellazioni;
- separazione rigorosa tra viste di governance/metadata admin (zero nomi pazienti o feature cliniche in chiaro) e dati clinici del medico assegnato.

Il perimetro locale è approssimato da NGINX (HTTPS/TLS, rate limiting documentato in `deploy/nginx/nginx.conf`, reverse proxy verso Clinical Core & Auth). WAF gestito, mTLS east–west, monitoring esterno di uptime e deployment Kubernetes restano architetturali o pending.

Per soddisfare RF-22 l’ingresso pubblico dello stack Compose è il reverse proxy NGINX, che termina HTTPS/TLS sulla porta 443 e inoltra il traffico al Clinical Core & Auth (`api:3001`) sulla rete interna. Il certificato dimostrativo è generato con mkcert: una CA di sviluppo locale firma un certificato per `127.0.0.1` / `localhost`, così il browser mostra il lucchetto senza una CA pubblica. I file `server.crt` / `server.key` sono montati in sola lettura nel container NGINX e non sono versionati come segreti di produzione. È un meccanismo locale e didattico, non un certificato di produzione (Let’s Encrypt o PKI aziendale). HTTP sulla porta 80 risponde con redirect 301 verso HTTPS. API e ML non sono pubblicati sull’host: restano sulla rete Compose. `APP_ORIGIN=https://127.0.0.1`.

### 8.1 Hardening dello stack e patch di sicurezza (allineamento CVE fine 2026)

A seguito dell’introduzione dell’architettura a **6 container** (incluso `retraining-worker` e Model Registry condiviso) e di una prima scansione di baseline eseguita con **`docker scout quickview`** sulle immagini locali (`parkinson-api:mvp`, `parkinson-ml:mvp`, `parkinson-retraining:mvp`, `parkinson-nginx:mvp`, `postgres:16`), è stata condotta un’analisi approfondita di *Software Composition Analysis* (SCA), verifica del ciclo di vita (EOL) e revisione delle configurazioni runtime rispetto ai bollettini CVE pubblicati nell’autunno–dicembre 2026.

L’analisi ha evidenziato come il rischio residuo principale non risiedesse nella logica di dominio Node/React, bensì nello **strato infrastrutturale perimetrale e database**, nell’**accoppiamento runtime tra reverse proxy ed Express** e nell’**igiene delle dipendenze Python e del repository**. Sono state quindi applicate le seguenti patch immediate (**P0** critiche/alte e **P1** di hardening dipendenze e repository):

| Priorità | Componente / File modificati | Stato precedente (Baseline) | Patch applicata | Razionale tecnico rispetto allo stato dell’arte e ai CVE H2 2026 |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | **Edge Proxy NGINX**<br>`deploy/nginx/Dockerfile`<br>`deploy/nginx/nginx.conf` | `FROM nginx:1.27-alpine`; nessun cap body sul proxy TLS | `FROM nginx:1.30.8-alpine` + `client_max_body_size 64k;` | Il ramo mainline `1.27` è **End-of-Life (EOL)** e non riceve patch per le vulnerabilità critiche di memory corruption/RCE divulgate a novembre 2026 (`CVE-2026-123007`, `CVE-2026-123633`, `CVE-2026-121810`, `CVE-2026-123634`, oltre a `CVE-2025-23419`). Pur non abilitando HTTP/2 o HTTP/3 in `nginx.conf`, l’unico servizio esposto sul perimetro pubblico (`:80`/`:443`, RF-22) deve poggiare su un ramo Stable supportato (`1.30.8`), filtrando già sul bordo TLS payload superiori a 64 KB prima del forwarding verso Node.js. |
| **P0** | **PostgreSQL & isolamento porte**<br>`deploy/docker-compose.yml` | Tag mobile `postgres:16` con porte `0.0.0.0:5432` e `0.0.0.0:5433` | Pin a `postgres:16.16` (primary e replica) e binding `127.0.0.1:5432` / `127.0.0.1:5433` | Il security release PostgreSQL del 12 novembre 2026 (`16.16`) risolve **52 CVE** (38 High, inclusi `CVE-2026-6460` CVSS 8.8 RCE per *type confusion* e `CVE-2026-6467` su `search_path`). Il tag generico `postgres:16` consentiva l’uso involontario di immagini locali pre-patch in cache, mentre il binding predefinito su `0.0.0.0` esponeva il DBMS sulla rete locale dell’host. Il vincolo esplicito a `127.0.0.1` chiude la superficie di rete esterna mantenendo operativi `db:seed`, `demo:configure` e Prisma Studio in locale. |
| **P0** | **Modalità produzione Compose, cookie `Secure` e `trust proxy`**<br>`deploy/docker-compose.yml`<br>`apps/api/src/app.js` | `NODE_ENV: development` nel servizio `api` di Compose; `trust proxy` assente | `NODE_ENV: production` + `TRUST_PROXY: '1'` e `app.set('trust proxy', 1)` | In precedenza `docker-compose.yml` sovrascriveva `ENV NODE_ENV=production` del `Dockerfile` con `development`: ciò disabilitava l’attributo `Secure` sul cookie di sessione nonostante l’accesso avvenisse in HTTPS via NGINX (`https://127.0.0.1`) e disattivava la guardia di blocco in `configure-demo.js`. Inoltre, senza `trust proxy` a 1 hop, `express-rate-limit` v8 ignorava `X-Forwarded-For` attribuendo a tutti i client l’IP interno del container `nginx`, con rischio di *lockout* collettivo (DoS applicativo su tutti i medici) dopo 30 login errati da un singolo attaccante. |
| **P1** | **Dipendenze Python ML / Worker**<br>`deploy/retraining/requirements.txt`<br>`requirements.txt` | `cryptography==44.0.2` nel worker; `starlette` non fissata esplicitamente | `cryptography==51.0.1` nel worker; pin esplicito `starlette==1.10.0` nell’API ML | `cryptography 44.0.2` rientra nelle versioni affette da `CVE-2026-69247` (High, Bleichenbacher oracle su PKCS#7/S/MIME), `CVE-2026-69249` (DoS validazione catene X.509) e `CVE-2026-69248`. Nel progetto il worker invoca esclusivamente la primitiva AEAD `AESGCM` sui payload del DB (nessun vettore di exploit runtime su PKCS#7 o X.509), ma l’aggiornamento a `51.0.1` rimuove le vulnerabilità dagli scanner SCA/container senza impatti sull’API crittografica su Python 3.12. Analogamente, bloccare `starlette==1.10.0` garantisce in modo deterministico l’immunità a `CVE-2026-48710` (*"BadHost"*, `< 1.0.1`) e `CVE-2026-48817` (`< 1.1.0`). |
| **P1** | **Igiene repository Git**<br>`.gitignore` + indice Git | `apps/api/prisma/dev.db` tracciato in Git | Regole `*.db`, `*.db-shm`, `*.db-wal` in `.gitignore` e `git rm --cached` | Impedisce che file SQLite di sviluppo locale — potenzialmente popolati con hash password, segreti TOTP o record clinici simulati durante i test — vengano committati o diffusi nella cronologia del repository. |

#### Valutazione dei componenti già conformi (nessun aggiornamento invasivo necessario)

Per evitare modifiche ridondanti o rischi di regressione su dipendenze già sicure (*principio di intervento minimo motivato*), l’audit ha confermato che lo stack applicativo JavaScript/Python bloccato nei lockfile è **già protetto** rispetto alle principali campagne di vulnerabilità del 2026:

- **React (`19.3.1` risolto in `package-lock.json`)**: non richiede interventi rispetto alla vulnerabilità critica `CVE-2026-126187` (CVSS 9.5, RCE su React Server Components, novembre 2026) per doppia ragione: l’architettura frontend è una SPA puramente client-side priva di pacchetti RSC (`react-server-dom-*`) e `npm ci` installa già la release patchata `19.3.1`.
- **Vite (`7.3.8` risolto in `package-lock.json`)**: già superiore alla versione `7.3.7` che chiude i CVE 2026 del dev server (`CVE-2026-39365`, `CVE-2026-112946`, `CVE-2026-112945`); inoltre in sviluppo è vincolato a `--host 127.0.0.1` e nel container di produzione non è presente (build statica multistadio servita da Express/NGINX).
- **Express `5.3.0`, Helmet `8.3.0`, Prisma `7.10.1`, `pg` `8.23.1`, Zod `4.6.7`, `bcryptjs` `3.0.3`**: versioni allineate allo stato dell’arte corrente nel lockfile, accompagnate da validazione strutturale degli schemi e assenza di query SQL concatenate.

## 9. Local startup

L’applicazione richiede Node.js `>=22.12.0` (verificato con Node 24.14.1) e un virtualenv Python. Dalla root del repository: `npm ci`, copiare `apps/api/.env.example` in `apps/api/.env`, impostare `FIELD_ENCRYPTION_KEY` e password seed distinte (`ADMIN_PASSWORD`, `DOCTOR_PASSWORD`, min. 12 caratteri).

Stack Docker a 6 container (percorso consigliato), dopo aver fermato eventuali `parkinson-api` / `parkinson-ml` avviati a mano. Le credenziali DB stanno in `deploy/.env`. Ordine di avvio orchestrato tramite healthcheck: Postgres primary healthy, poi `postgres-replica` e `ml`, poi `retraining-worker` e `api`, infine `nginx`.

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up --build -d
```

- HTTPS edge: `https://127.0.0.1` (NGINX `1.30.8-alpine` → `api:3001` in `NODE_ENV=production`, certificato mkcert / self-signed);
- HTTP `:80` → redirect HTTPS;
- PostgreSQL `16.16` primary/replica vincolati al solo loopback host `127.0.0.1:5432` / `127.0.0.1:5433` per tooling admin;
- API e ML non pubblicati sull’host.

Dopo il primo avvio Docker, o con il database ancora vuoto, seed e demo dalla root con Postgres raggiungibile su `localhost:5432`:

```sh
npm run db:seed
npm run demo:configure
```

Se il volume primary esisteva già senza utente `replicator`, il ruolo si crea una volta e la replica si riavvia:

```sh
docker compose -f deploy/docker-compose.yml exec postgres \
  psql -U user -d parkinson -c "CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'repl_pass_change_me';"
docker compose -f deploy/docker-compose.yml exec postgres \
  bash -c 'grep -q "replication replicator" "$PGDATA/pg_hba.conf" || echo "host replication replicator 0.0.0.0/0 scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose -f deploy/docker-compose.yml exec postgres psql -U user -c "SELECT pg_reload_conf();"
docker compose -f deploy/docker-compose.yml up -d --force-recreate postgres-replica
```

La replica è in recovery se `SELECT pg_is_in_recovery();` sulla porta `5433` restituisce `t`.

Solo database, senza API e ML nel Compose: `docker compose -f deploy/docker-compose.yml up -d postgres`, poi sviluppo locale.

```sh
npm run db:generate
npm run db:deploy
npm run db:seed
```

Preparare il modello e avviare l’inferenza (PowerShell; su Linux/macOS usare `.venv/bin/python`):

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
npm run ml:prepare
npm run ml:dev
```

Avvio web in un secondo terminale:

```sh
npm run dev
```

Dev senza Compose: frontend `http://127.0.0.1:5173` (anche `http://localhost:5173`), Node `http://127.0.0.1:3001` (`/api`), Python ML `http://127.0.0.1:8000`. Il servizio Python ascolta solo in loopback; Node usa `ML_API_URL` (default lo stesso indirizzo) ed è l’unico caller. Il frontend usa lo stesso origin delle API tramite il proxy Vite. Per un origin diverso si aggiorna `APP_ORIGIN`: le richieste di scrittura con origine differente vengono rifiutate.

## 10. Verification status

Il repository può contenere test backend/browser locali esclusi dai commit secondo il workflow di progetto. L’implementazione è stata verificata localmente con:

- unit e integration test Node (`7/7` passati in `fieldCrypto.test.js` e `clinicalImmutability.test.js`: round-trip AES-256-GCM, protocollo atomico a 2 fasi con `pendingToken` HMAC-SHA256, rifiuto `400` su token manomessi o correzioni prive di nota clinica, blocco `409 Conflict` su doppie predizioni o doppi feedback e verifica di `trust proxy` in modalità sviluppo/produzione);
- build React di produzione;
- verifica end-to-end sui **6 container** Docker Compose `healthy` dietro `https://127.0.0.1`:
  - flusso Medico: import JSON a 63 feature → consenso GDPR Art. 6 → salvataggio e auto-predict → modale obbligatoria di feedback → abort pulito su refresh senza scritture pendenti → commit atomico e aggiornamento timeline;
  - flusso Admin: trigger manuale di retraining → 5-Fold CV isolata in `retraining-worker` su 58 casi cifrati letti da PostgreSQL → valutazione *Champion vs. Challenger* (`F1 60.7% vs. 60.7%`, `Accuracy 62.3% vs. 62.3%`) → esito conservativo `REJECTED` con mantenimento del Champion in RAM senza downtime;
- enrollment/login TOTP e rimozione medico con revoca sessioni;
- baseline di scansione vulnerabilità (`docker scout quickview`) seguita dall’applicazione e verifica delle patch P0/P1 di fine 2026 (sezione 8.1).

Comandi:

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

I test backend e browser usano database temporanei e non modificano il database locale dell’app. I test browser avviano servizi dedicati sulle porte 5175 e 3002 e non vanno puntati a un deployment reale.

Test Python del servizio di predizione:

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s py -p test_predict.py
```

Per servire la build frontend dallo stesso processo Node:

```sh
npm run build
npm start
```

In quel caso `APP_ORIGIN=http://localhost:3001`. Il server locale ascolta soltanto su loopback.

Eventuali file di test solo-locali non fanno parte del deliverable versionato.

## 11. Current limitations and next integration points

- La replica PostgreSQL è dimostrativa (streaming read-only); failover automatico non è implementato.
- Le metriche dashboard sono process-local e si azzerano al restart di Node. Latenza API, percentuale senza 5xx e tempo dall’avvio non certificano SLA cloud, disponibilità esterna o affidabilità clinica.
- Il modello locale è ricostruito dallo seed ed evoluto tramite retraining controllato: le metriche di cross-validation (`F1 ~60.7%`, `Accuracy ~62.3%` sui 58 casi operativi) riflettono il ridotto subset didattico PaHaW e non costituiscono validazione diagnostica clinica.
- I soggetti di training servono alla demo applicativa; i 15 soggetti `TEST` sono rigorosamente esclusi sia dalle viste cliniche sia dalle query SQL del `retraining-worker`.
- La risposta di inferenza contiene classe e model version, senza probabilità calibrata.
- Il password recovery non è implementato; cambio password e TOTP MFA opzionale sono disponibili.
- Workflow atomico di feedback clinico obbligatorio (RF-11), retraining asincrono con gate *Champion–Challenger* (RF-17) e timeline predizioni (RF-12) sono operativi; l’acquisizione grafomotoria raw da tavoletta resta fuori dalla web app.
- Nel runtime locale Compose il `retraining-worker` effettua polling su PostgreSQL ogni 5 secondi (`RETRAIN_POLL_SECONDS=5`); nel target Kubernetes tale componente si mappa 1-a-1 su pod effimeri `batch/v1 Job` on-demand, eliminando l’overhead a riposo.
- Lo stack Docker Compose a 6 container include NGINX TLS (`mkcert`) + rate limit (RF-22) ed è già stato allineato alle patch P0/P1 sui CVE critici di fine 2026 (`nginx:1.30.8-alpine`, `postgres:16.16` confinato su `127.0.0.1`, `NODE_ENV=production` + `trust proxy`, `cryptography==51.0.1`, `starlette==1.10.0`). Il successivo passaggio di hardening P2/orchestrazione comprenderà: migrazione degli stage runtime a basi `slim` con direttive `USER` non-root e riesecuzione di Docker Scout, firma HMAC dei bundle `.joblib` prima di `joblib.load()`, manifest Kubernetes (`Ingress`, `Deployments + HPA`, `batch/v1 Job`, `PVC`, `StatefulSet`, `NetworkPolicy`, mTLS east–west), benchmark `wrk` e aggiornamento pianificato da Node.js 22 Maintenance LTS (EOL 30 aprile 2027) a Node.js 24 LTS.
- Disponibilità esterna, durata outage e conformità SLA cloud non sono misurate dal processo attuale.
