# Web Application — Technical Report

## 1. Scope and implementation boundary

Definita l’architettura logica e i modelli di riferimento nel capitolo precedente, si procede
ora alla descrizione dell’implementazione tecnica del sistema. In questa fase, i pattern
astratti (come Workload Distribution e Redundant Storage) vengono tradotti in componenti software concreti.

Il branch di lavoro contiene un MVP locale per il SaaS di classificazione della malattia di Parkinson descritto nel primo deliverable architetturale. L’applicazione web usa un frontend React, un backend Node.js/Express e un database PostgreSQL (primary + replica) accessibile tramite Prisma. Il servizio Python fornisce l’inferenza ML interna. Avvio, migrazioni e verifiche locali sono nello stesso documento (sezioni 7.5, 9 e 10).

L’applicazione implementa due ruoli:

- **System administrator**: registra i medici, monitora la dashboard, gestisce ownership paziente–medico e trasferisce i pazienti. Vede metadati delle assegnazioni, non feature né risultati clinici.
- **Doctor**: vede solo i pazienti attualmente assegnati, crea pazienti manuali, importa misure di test, revisiona le tre sezioni grafomotorie, richiede una predizione, fornisce feedback clinico (RF-11) e consulta la timeline delle predizioni (RF-12).

Il runtime dimostrativo gira in Docker Compose dietro un reverse proxy NGINX con terminazione TLS e rate limiting (RF-22). Restano fuori dall’MVP locale: deployment Kubernetes, evidenze Docker Scout, monitoring esterno di uptime, prove `wrk` e meccanismi di disponibilità di produzione (WAF gestito, mTLS east–west, failover automatico della replica).

Ogni microservizio descritto nelle sezioni successive (Frontend UI, Clinical Core & Auth, ML Inference + “registry”, Clinical DB) è stato containerizzato mediante Docker. Questa scelta architetturale risponde
alla necessità di risolvere la problematica nota nell’industria come "Matrix from Hell".
Questo concetto descrive la complessità combinatoria che emerge quando si tenta di eseguire molteplici applicazioni (con le proprie dipendenze specifiche) su molteplici ambienti
hardware o sistemi operativi diversi. Senza containerizzazione, la matrice di compatibilità (N applicazioni × M ambienti) diventa ingestibile, portando a conflitti di librerie e
incongruenze. Docker risolve questo problema incapsulando l’applicazione e tutte le sue
dipendenze in un’unità standardizzata (Container). Nel progetto, per ogni servizio è stato
definito un Dockerfile (multistadio dove utile), che parte da immagini base snelle e installa esclusivamente i pacchetti necessari, riducendo la superficie
di attacco.

## 2. High-level architecture

Runtime Compose (ingresso pubblico):

```text
Browser
   |
   | HTTPS (NGINX :443, rate limit)
   v
NGINX reverse proxy
   |
   | HTTP interno rete Compose
   v
Node.js / Express API  (+ UI statica da build Vite)
   |
   +--> Prisma (adapter pg) --> PostgreSQL primary
   |                              |
   |                              +--> streaming --> PostgreSQL replica (read-only)
   |
   +--> HTTP interno --> Python / FastAPI inference (ml:8000)
```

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
    security/                   Field crypto (AES-GCM), TOTP helpers
    validators/                 Zod request validation
    db/                         Prisma client creation (adapter pg)
    telemetry/                  Process-local latency observations
  prisma/
    schema.prisma               Database model (PostgreSQL)
    migrations/                 Versioned SQL migrations, vincoli e trigger
    seed.js                     Account iniziali e 72 soggetti demo
    configure-demo.js           Explicit local demo credential setup

py/
  api/api_predict.py            FastAPI prediction endpoint
  train.py                      ML pipeline and model bundle creation
  prepare_demo.py               Reproducible local model reconstruction

deploy/
  docker-compose.yml            NGINX + api + ml + postgres primary/replica
  nginx/                        TLS termination, rate limit, reverse proxy
  api/Dockerfile
  ml/Dockerfile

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

- **Dashboard**: conteggi medici/pazienti operativi/transfer, latenza API process-local, eventi audit recenti e target SLA della fase architetturale;
- **Doctors**: medici registrati, username, email, carico pazienti, registrazione e rimozione controllata;
- **Assignments**: ownership corrente e transfer atomici.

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
- richiedere una predizione (con Hard Gate consenso) e ottenere la classe `H` (0) oppure `PD` (1);
- confermare o correggere la predizione con nota opzionale (RF-11);
- consultare la timeline delle predizioni sul paziente (RF-12);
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

## 6. Prediction flow

Il medico richiede una predizione su un assessment salvato tramite:

```text
POST /api/clinical/patients/:patientId/assessments/:assessmentId/predict
```

Il body deve includere `informedConsent: true`. Il flusso è:

1. Node verifica sessione medico, ownership corrente e Hard Gate consenso.
2. Node carica l’assessment senza esporlo ad altri medici.
3. Node chiama l’endpoint interno Python `/predict`.
4. L’API Python valida il vettore completo a 63 feature e applica la pipeline serializzata.
5. Node valida classe e model version restituite.
6. Node rivaluta l’ownership nella stessa write transaction.
7. Node memorizza predizione numerica, label, model version e timestamp (eventuale feedback precedente sullo stesso test viene azzerato).
8. Il risultato torna al medico richiedente.

Classi restituite:

- `0` / `H` healthy control;
- `1` / `PD` Parkinson’s Disease.

Se il modello manca o il servizio non risponde, l’applicazione non inventa un risultato e non usa una classe stub: risponde con errore (503). La model version include l’hash dell’artifact, così bundle locali diversi restano distinguibili. L’artifact resta ignorato da Git.

Se l’ownership cambia mentre Python elabora, il recheck finale impedisce al medico precedente di salvare o ricevere il risultato.

Dopo la predizione il medico può **confermare** o **correggere** la classe (H↔PD) con nota opzionale. Il feedback è legato al report e alla `modelVersion`; una nuova predizione sullo stesso test lo azzera. L’evento è scritto in audit (`PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`). Nella cartella paziente la timeline elenca i test con modello, esito e stato del feedback.

Il modello corrente è ricostruito in locale dallo seed versionato perché l’artifact remoto originale non è nel repository. Lo split stratificato 70/30 con seed 42 è in `contracts/dataset_split.json`; la selezione Mutual Information ha un seed esplicito. La ricostruzione è una baseline didattica (circa `0.597` accuracy CV SVM e `0.667` hold-out). Questi numeri non sono validazione clinica. Le esecuzioni successive di training non vanno usate per ottimizzare sul test hold-out. Predire sui soggetti di training è una dimostrazione applicativa, non una stima delle prestazioni su pazienti nuovi.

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
- `AuditLog`: actor, action, target e timestamp.

Il database usa PostgreSQL tramite l’adapter Prisma `pg`. Le modifiche strutturali sono versionate in `apps/api/prisma/migrations` (inclusa la migration TOTP MFA).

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
- cookie Secure in production mode (la configurazione production con cookie Secure richiede HTTPS davanti al servizio);
- middleware di ruolo admin/doctor;
- ownership check sulle query cliniche + recheck in write transaction su predict/feedback;
- request origin checks sulle chiamate API state-changing;
- limiti di size sul body JSON;
- rate limiting login (API) e rate limiting edge/login (NGINX, RF-22): 10 req/s sul bordo, 1 req/s sul login; oltre soglia NGINX risponde 503;
- Helmet security headers;
- validazione Zod;
- Hard Gate consenso informato (`informedConsent`) su creazione test e predizione (Art. 6 GDPR);
- feedback clinico confirm/correct con audit (`PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`);
- cambio password con revoca forzata di tutte le sessioni;
- TOTP MFA opzionale per medico e amministratore (QR Authenticator, secret AES-GCM, challenge di 5 minuti prima della cookie di sessione);
- rimozione medico con transfer obbligatorio e revoca sessioni (delete o soft-deactivate);
- audit su registrazioni, transfer, assessment, predizioni, feedback, eventi TOTP e cancellazioni;
- separazione tra viste metadata admin e dati clinici feature.

Il perimetro locale è approssimato da NGINX (HTTPS/TLS, rate limiting documentato in `deploy/nginx/nginx.conf`, reverse proxy verso Clinical Core & Auth). WAF gestito, mTLS east–west, monitoring esterno di uptime e deployment Kubernetes restano architetturali o pending.

Per soddisfare RF-22 l’ingresso pubblico dello stack Compose è il reverse proxy NGINX, che termina HTTPS/TLS sulla porta 443 e inoltra il traffico al Clinical Core & Auth (`api:3001`) sulla rete interna. Il certificato dimostrativo è generato con mkcert: una CA di sviluppo locale firma un certificato per `127.0.0.1` / `localhost`, così il browser mostra il lucchetto senza una CA pubblica. I file `server.crt` / `server.key` sono montati in sola lettura nel container NGINX e non sono versionati come segreti di produzione. È un meccanismo locale e didattico, non un certificato di produzione (Let’s Encrypt o PKI aziendale). HTTP sulla porta 80 risponde con redirect 301 verso HTTPS. API e ML non sono pubblicati sull’host: restano sulla rete Compose. `APP_ORIGIN=https://127.0.0.1`.

## 9. Local startup

L’applicazione richiede Node.js `>=22.12.0` (verificato con Node 24.14.1) e un virtualenv Python. Dalla root del repository: `npm ci`, copiare `apps/api/.env.example` in `apps/api/.env`, impostare `FIELD_ENCRYPTION_KEY` e password seed distinte (`ADMIN_PASSWORD`, `DOCTOR_PASSWORD`, min. 12 caratteri).

Stack Docker (percorso consigliato), dopo aver fermato eventuali `parkinson-api` / `parkinson-ml` avviati a mano. Le credenziali DB stanno in `deploy/.env`. Ordine di avvio: Postgres primary healthy, poi replica e ML, poi API, poi NGINX.

```sh
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up --build -d
```

- HTTPS edge: `https://127.0.0.1` (NGINX → `api:3001`, certificato mkcert);
- HTTP `:80` → redirect HTTPS;
- PostgreSQL primary/replica su host `5432` / `5433` per tooling admin;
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

- integration test Node;
- build React di produzione;
- workflow browser admin/doctor, transfer, pazienti manuali, predizioni;
- smoke test import JSON sulle tre sezioni task;
- validazione predizione Python e disponibilità modello;
- enrollment/login TOTP e rimozione medico con revoca sessioni;
- ingresso Compose HTTPS con rate limit NGINX.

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
- Il modello locale è ricostruito dallo seed, non è l’artifact di training originale.
- I soggetti di training servono alla demo applicativa; non vanno presentati come performance di generalizzazione.
- La risposta di inferenza contiene classe e model version, senza probabilità calibrata.
- Il password recovery non è implementato; cambio password e TOTP MFA opzionale sono disponibili.
- Feedback clinico (RF-11) e timeline predizioni (RF-12) sono disponibili; acquisizione grafomotoria raw resta fuori dalla web app.
- Docker Compose include NGINX TLS/rate limit (RF-22). Docker Scout, Kubernetes e evidenze `wrk` restano da integrare.
- Disponibilità esterna, durata outage e conformità SLA cloud non sono misurate dal processo attuale.
