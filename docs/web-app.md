# Web app — struttura e avvio locale

## Tema grafico

Interfaccia ispirata alla presentazione del primo deliverable: fondo rosa chiarissimo (`#fff7f7`), titoli e azioni antracite (`#4d4b4b`), pannelli bianchi, bordi sottili e geometrie squadrate. Titoli in Bebas Neue (distribuzione web regular; il PDF usa anche la variante bold), testi in Open Sauce One. I font sono distribuiti localmente tramite pacchetti Fontsource, senza richieste a Google Fonts.

Gli stili sono separati in `styles/index.css` (token e regole base), `components.css`, `workspace.css` e `login.css`. I colori di errore e conferma mantengono una distinzione semantica; nessuna classe clinica è identificata esclusivamente tramite colore. Non sono state copiate immagini dal PDF.

## Aggiornamento: dashboard medico e Predict

### Feedback clinico (RF-11) e storico predizioni (RF-12)

Dopo una predizione il medico può **confermare** o **correggere** la classe (H↔PD) con nota opzionale. Il feedback è legato al report e alla `modelVersion`; una nuova predizione sullo stesso test azzera il feedback precedente. L’evento viene scritto in audit (`PREDICTION_CONFIRMED` / `PREDICTION_CORRECTED`). Nella cartella paziente la timeline elenca i test con modello, esito e stato del feedback.

### Cambio password e revoca sessioni

Da **Account** (medico e amministratore) si aggiorna la password (min. 12 caratteri). Al successo tutte le sessioni dell’account vengono eliminate e l’utente deve rieffettuare il login.

### Hard Gate consenso informato (Art. 6 GDPR)

Ogni volta che il medico inserisce un vettore di feature — a mano o tramite import JSON — è obbligatoria una checkbox di conferma dell’acquisizione del consenso informato al trattamento dei dati sanitari. La stessa conferma è richiesta prima di **Predict**. Senza la spunta, salvataggio e predizione sono bloccati in UI e rifiutati dall’API (`informedConsent: true`). Il messaggio di errore rimanda all’[Art. 6 GDPR](https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32016R0679#d1e1888-1-1) (liceità del trattamento).

### Importazione JSON dei test

Dalla cartella di **qualsiasi paziente** assegnato (manuale o da dataset) il medico può scegliere **Importa JSON** o **Aggiungi test**. Il file viene letto nel browser e i valori validi compilano il modulo del nuovo test. Le sezioni restano separate per task, quindi `t1_*` appare in Spirale, `t2_*` in Lettera “l” e `t3_*` in Bigramma “le”. Prima del salvataggio il medico conferma il consenso e può correggere i dati importati.

Formato consigliato:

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

Il file deve contenere un singolo oggetto con `features`. Sono consentiti i nomi presenti in `contracts/feature_schema.json`, numeri finiti, `null` e valori `_pct` tra 0 e 1. Campi sconosciuti o non validi vengono elencati nella pagina, mentre gli altri valori validi restano compilati. Il limite del file è 64 KB. L'importazione non salva automaticamente il test.

Le indicazioni qui sostituiscono le note precedenti sull'assenza di inferenza.

- Login con username (oppure email degli account esistenti).
- Configurazione demo esplicita: dopo seed e migrazioni, `npm run demo:configure` imposta `admin/admin` e `medic/admin`, `medic2/admin`, `medic3/admin` (eventuali medici aggiuntivi numerati). Revoca tutte le sessioni. Non eseguire su dati reali; lo script è bloccato con `NODE_ENV=production`.
- Solo i 57 soggetti di training e i pazienti manuali sono visibili nelle viste operative, conteggi e API. I 15 soggetti di test restano nel database ma non sono accessibili tramite questi percorsi. L'assegnazione al singolo medico continua a valere.
- Il medico può creare un paziente (assegnazione derivata dalla sessione), salvare nuovi test con 63 chiavi feature e ottenere la classe `H` (0) oppure `PD` (1).
- Il medico può eliminare dalla lista un paziente manuale senza storico di trasferimenti, con conferma esplicita. L'operazione elimina test e risultati collegati e registra l'audit.
- L'amministratore può eliminare un medico dalla console soltanto se non ha pazienti assegnati e non ha attività cliniche nello storico. Gli account con pazienti devono essere trasferiti prima, mentre gli eventi storici impediscono la cancellazione per mantenere la tracciabilità.
- Per le misure sconosciute si usa `null`; un test interamente vuoto viene rifiutato. Le frazioni `_pct` devono essere tra 0 e 1. L'imputazione di dati mancanti non garantisce un risultato attendibile: usare acquisizioni complete ove possibile.
- `POST /api/clinical/patients/:id/assessments/:assessmentId/predict` chiama Python internamente, valida il risultato e salva classe, versione del modello e data. Un nuovo controllo dell'ownership precede il salvataggio; un trasferimento intervenuto durante l'inferenza impedisce di restituire il risultato al vecchio medico.
- Senza servizio o modello si restituisce 503: non si usa più una classe stub.
- Predire sui soggetti di training è una dimostrazione applicativa, non una stima delle prestazioni su pazienti nuovi.

### Preparazione ML locale

```sh
python -m venv .venv
# Windows
.venv\Scripts\python.exe -m pip install -r requirements.txt
# Linux/macOS: .venv/bin/python -m pip install -r requirements.txt
npm run ml:prepare
npm run ml:dev
```

In un altro terminale eseguire `npm run dev`. Il servizio ML ascolta solo su `127.0.0.1:8000`; Node usa `ML_API_URL` (default identico). Non esporre direttamente Python.

Il modello è **ricostruito dal seed versionato**, non è l'artefatto originale del branch remoto, che manca dal repository. Lo split stratificato 70/30 con seed 42 è registrato in `contracts/dataset_split.json`; la selezione MI ha un seed esplicito. L'artefatto resta ignorato da Git e la versione include l'hash del file. Risultati della ricostruzione corrente: SVM CV ~0,567, hold-out ~0,68. Sono metriche didattiche, non validazione clinica. Le esecuzioni successive di training non devono essere usate per ottimizzare sul test hold-out.

Per i test Python: `.venv\Scripts\python.exe -m unittest discover -s py -p test_predict.py`.

## Organizzazione

Il progetto usa workspace npm: `apps/web` contiene React/Vite e `apps/api` contiene Node/Express.

```text
apps/web/src/
  main.jsx                 Avvio React e caricamento CSS
  App.jsx                  Sessione e selezione della pagina
  components/              Badge, Modal, StatCard, SearchBox, errori e caricamento
  layouts/                 WorkspaceLayout: sidebar, header e footer
  pages/
    LoginPage.jsx
    admin/                 DashboardPage, DoctorsPage, AssignmentsPage
    doctor/                PatientsPage, PatientDetailPage
  hooks/                   useLive: aggiornamento periodico dei dati
  services/                Client HTTP delle API
  utils/                   Formattazione di numeri e date
  styles/                  CSS globale e font locali

apps/api/src/
  server.js                Avvio HTTP, PostgreSQL e distribuzione build frontend
  app.js                   Configurazione Express e composizione delle dipendenze
  routes/                  URL, metodi HTTP e middleware di accesso
  controllers/             Validazione richieste e risposte HTTP
  services/                Logica applicativa, query e transazioni
  middleware/              Sessioni, ruoli, origine delle richieste ed errori
  validators/              Schemi Zod per i payload
  db/prisma.js             Creazione client Prisma con adapter PostgreSQL (pg)
  telemetry/               Campioni di latenza e middleware di osservazione

apps/api/prisma/
  schema.prisma            Modelli del database
  migrations/              Migrazioni SQL versionate, inclusi vincoli e trigger
  seed.js                  Account iniziali e 72 soggetti demo
```

Flusso backend: **route → middleware di accesso → controller → servizio → Prisma**.

I servizi ricevono il client database tramite dependency injection; i test possono quindi usare database temporanei isolati. L'ownership clinica viene filtrata nelle query del servizio, non soltanto nella UI.

## Primo avvio

Richiede Node.js >= 22.12 (verificato con Node 24.14.1).

1. Dalla radice eseguire `npm ci`.
2. Copiare `apps/api/.env.example` in `apps/api/.env` e impostare `ADMIN_PASSWORD` / `DOCTOR_PASSWORD` (differenti, ≥12 caratteri) e `FIELD_ENCRYPTION_KEY` (32 byte in base64, es. `openssl rand -base64 32`). Non versionare il file `.env`.
   Le colonne cliniche `Patient.name` e `Assessment.features` sono cifrate a riposo con **AES-256-GCM** in Node prima di Prisma; decrypt solo nel Clinical Core dopo ownership. L’admin non riceve questi campi. Dati seed già presenti in chiaro restano leggibili (compatibilità); i nuovi insert sono cifrati.
3. **Stack Docker (consigliato):** dalla root, dopo aver fermato eventuali `parkinson-api` / `parkinson-ml` avviati a mano:

```sh
docker compose -f deploy/docker-compose.yml up --build -d
```

Ordine: Postgres **primary** healthy → replica streaming + ML → API (migrate + server sul primary). UI/API: `http://127.0.0.1:3001`. ML: `http://127.0.0.1:8000/health`. Primary host `:5432`, replica read-only demo `:5433`. `DATABASE_URL` punta a `postgres` (primary); `ML_API_URL` a `ml`. Credenziali DB in `deploy/.env` (vedi `deploy/.env.example`). Failover automatico = Arch. only.

Se il volume primary esisteva già senza utente `replicator`, crea il ruolo una volta e riavvia la replica:

```sh
docker compose -f deploy/docker-compose.yml exec postgres \
  psql -U user -d parkinson -c "CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'repl_pass_change_me';"
docker compose -f deploy/docker-compose.yml exec postgres \
  bash -c 'grep -q "replication replicator" "$PGDATA/pg_hba.conf" || echo "host replication replicator 0.0.0.0/0 scram-sha-256" >> "$PGDATA/pg_hba.conf"'
docker compose -f deploy/docker-compose.yml exec postgres psql -U user -c "SELECT pg_reload_conf();"
docker compose -f deploy/docker-compose.yml up -d --force-recreate postgres-replica
```

Verifica che la replica sia in recovery: `SELECT pg_is_in_recovery();` su porta `5433` deve dare `t`.
4. Solo DB (senza API/ML): `docker compose -f deploy/docker-compose.yml up -d postgres`, poi sviluppo locale:

```sh
npm run db:generate
npm run db:deploy
npm run db:seed
npm run ml:dev
npm run dev
```

Frontend locale: `http://localhost:5173`. API locale: `http://localhost:3001/api`.
5. Dopo il primo avvio Docker (o DB vuoto), seed/demo dalla root con Postgres raggiungibile su `localhost:5432`:

```sh
npm run db:seed
npm run demo:configure
```

Account iniziali:

- `admin@parkinson.local`: password `ADMIN_PASSWORD` impostata localmente.
- `rossi@parkinson.local`, `bianchi@parkinson.local`, `verdi@parkinson.local`: password `DOCTOR_PASSWORD` impostata localmente.

Il seed distribuisce i 72 soggetti fra i tre medici. Esecuzioni successive non sovrascrivono password, assegnazioni o storico già presenti. Le password condivise fra i medici del seed sono esclusivamente una facilitazione demo: prima di un impiego reale servono credenziali individuali e cambio password.

Il frontend usa lo stesso origin delle API tramite proxy Vite. Per usare un origin diverso, aggiornare `APP_ORIGIN`; le richieste di scrittura con un'origine differente vengono rifiutate.

## Versionamento database

Le modifiche strutturali si descrivono in `schema.prisma`, poi si genera una **nuova** migrazione dalla cartella `apps/api`:

```sh
npm run db:migrate -- --name descrizione_modifica
```

Versionare schema e cartella delle migrazioni; il volume Docker conserva i dati PostgreSQL locali. Applicare le migrazioni esistenti con `npm run db:deploy` dalla radice. Il versionamento delle migrazioni non sostituisce i backup dei dati.

La migrazione iniziale PostgreSQL contiene anche CHECK e trigger PL/pgSQL per il singleton amministrativo e per l'assegnazione a medici attivi. Prisma non rappresenta questi controlli interamente nel modello: esaminare le future migrazioni che ricostruiscono queste tabelle e mantenere i vincoli SQL. Non usare `db push` in sostituzione delle migrazioni.

## Verifiche

```sh
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

I test backend e browser usano database temporanei, senza modificare il database locale dell'app. I test browser avviano servizi dedicati sulle porte 5175 e 3002 e non devono essere puntati a un deployment reale.

Per servire la build frontend dallo stesso processo Node:

```sh
npm run build
npm start
```

Impostare in questo caso `APP_ORIGIN=http://localhost:3001`. La configurazione production con cookie Secure richiede HTTPS davanti al servizio; il server locale ascolta soltanto su loopback.

## Perimetro attuale

- Due ruoli: un amministratore unico e più medici.
- Registrazione medici riservata all'amministratore.
- Trasferimento atomico con controllo dell'assegnazione attesa, storico e audit nella medesima transazione.
- L'amministratore vede metadati delle assegnazioni, non feature o risultati clinici.
- I medici vedono soltanto i pazienti attualmente assegnati e i relativi test.
- Dashboard aggiornata ogni 5 secondi: conteggi persistenti e metriche HTTP del processo corrente.
- I risultati importati sono etichette note PaHaW, **non inferenze**. Non vengono chiamati né simulati modelli Python.
- Latenza API, percentuale senza 5xx e tempo dall'avvio non certificano SLA cloud, disponibilità esterna o affidabilità clinica.
- Recupero/cambio password, inserimento di nuovi pazienti/test, inferenza, monitoraggio esterno, TLS/NGINX e deployment container restano da integrare.
