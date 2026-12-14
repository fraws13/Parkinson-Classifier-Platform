# Deliverable 5 — Runbook: Demo promozione Challenger (retraining)

## 1. Purpose

Procedura riproducibile per mostrare in sede (es. con il docente) il ciclo **Champion → Challenger → Promotion Gate → hot-swap**, senza fingere che “N pazienti nuovi” bastino da soli a superare il gate empirico su PaHaW.

Artefatti correlati:

| Artefatto | Ruolo |
| --- | --- |
| `scripts/demo_retraining_promote.js` | Seed pazienti `MANUAL` validati + trigger job + opzione gate didattico |
| `deploy/docker-compose.promote-demo.yml` | Override Compose: `RETRAIN_MIN_F1_DELTA=-1`, `RETRAIN_MAX_RECALL_DROP=1` |
| `py/worker/retrain_worker.py` | Gate reale: `challenger_f1 >= champion_f1 + 0.01` e recall PD entro −2% |
| Dashboard Admin (UI) | Card job: `SUCCEEDED` / `REJECTED`, metriche F1 / accuratezza, Δ |

---

## 2. Precondizioni

1. Stack Compose healthy (`docker compose -f deploy/docker-compose.yml --env-file deploy/.env ps`).
2. Login Admin e almeno un Medico funzionanti (`https://127.0.0.1`).
3. Dataset operativo in DB: tipicamente **solo soggetti `TRAIN`** seed (`PAH-*`, assessment `PAHAW_REFERENCE`). I soggetti `TEST` in DB restano esclusi da liste cliniche e dalla SQL del worker; per la demo di promozione le feature hold-out si riusano come pazienti **`MANUAL`** (nessun `sourceSubjectId` / `datasetSplit = null`).
4. Comandi dalla **root del repository**.
5. Env caricabili: `deploy/.env` + `apps/api/.env` (`DATABASE_URL`, `FIELD_ENCRYPTION_KEY`).

---

## 3. Parte A — Gate “serio” (opzionale, ~1–2 min)

Obiettivo: mostrare che il sistema **rifiuta** un Challenger insufficiente.

1. **Medico:** crea un paziente nuovo (o apri un TRAIN) → importa JSON `features` (63 misure) → consenso → salva → **Predict** → feedback obbligatorio (**Confirm** o **Correct** + nota).
2. **Admin:** dashboard governance → **Avvia retraining** (serve `newSamplesCount ≥ 1` e nessun job `PENDING`/`RUNNING`).
3. Esito tipico su PaHaW: badge **“Modello attuale mantenuto”** (`REJECTED`).
4. Narrativa: *Champion e Challenger sono valutati sulla stessa Stratified K-Fold; serve almeno **+1% F1-macro** senza peggiorare oltre il limite la sensibilità sui casi PD. Sulla stessa distribuzione i due F1 restano spesso ≈ uguali.*

---

## 4. Parte B — Promozione (pezzo da far vedere)

Obiettivo: card verde **“Modello aggiornato”**, nuovo `model_version`, hot-swap ML **senza** restart del container `ml`.

### 4.1 Perché serve `--force-promote`

Il gate di default (`RETRAIN_MIN_F1_DELTA=0.01`) **non** è garantito da un numero magico di pazienti nuovi. Con hold-out / jitter sulla stessa distribuzione PaHaW è frequente `REJECTED` anche con 10–15 casi `MANUAL`.

`--force-promote` ricrea `retraining-worker` con l’override `deploy/docker-compose.promote-demo.yml`:

- `RETRAIN_MIN_F1_DELTA=-1` → la condizione F1 è sempre soddisfatta;
- `RETRAIN_MAX_RECALL_DROP=1` → la guardia recall non blocca la demo.

**Solo uso didattico.** Non è il comportamento di produzione / valutazione “seria” del gate.

### 4.2 Comando

```powershell
node scripts/demo_retraining_promote.js --count 15 --force-promote --trigger
```

Cosa fa lo script:

1. Crea fino a N pazienti `DEMO-RT-*` con assessment `MANUAL` già validati (`clinicalLabel` H/PD, `feedbackAt` valorizzato), feature derivate dai subject hold-out in `contracts/patients_seed.json` + `dataset_split.json`.
2. Applica l’override Compose e ricrea solo `retraining-worker`.
3. Inserisce un `RetrainingJob` `PENDING` (`ADMIN_MANUAL_TRIGGER`).

### 4.3 Verifica UI (~30–60 s)

1. Admin → pannello retraining: job passa `PENDING` → `RUNNING` → **`SUCCEEDED`**.
2. Badge **“Modello aggiornato”**; compare un nuovo `newModelVersion` (hash distinto dal precedente).
3. Δ F1 / Accuratezza possono essere **≈ 0**: la promozione didattica non implica un guadagno metrico reale.
4. Inference resta disponibile: il worker chiama `POST http://ml:8000/reload` (hot-swap in RAM).

Opzioni utili dello script:

```text
node scripts/demo_retraining_promote.js --help
node scripts/demo_retraining_promote.js --cleanup          # elimina solo DEMO-RT-*
node scripts/demo_retraining_promote.js --count 15         # solo seed, senza force/trigger
```

---

## 5. Parte C — Chiudere in modo onesto (~30 s)

1. Dichiarare esplicitamente:
   - in produzione / configurazione nominale il gate chiede **+1% F1** e **recall PD** entro −2%;
   - `--force-promote` abbassa le soglie **solo** per dimostrare il percorso tecnico (publish registry + reload).
2. Ripristinare il worker con le soglie di default:

```powershell
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-deps retraining-worker
```

3. (Opzionale) Pulire i pazienti demo:

```powershell
node scripts/demo_retraining_promote.js --cleanup
```

4. Le card job in UI sono **storico**: restano i `REJECTED` precedenti e l’ultimo `SUCCEEDED`. Non sono “tre aggiornamenti contemporanei”.

---

## 6. Cosa non promettere

| Affermazione da evitare | Realtà tecnica |
| --- | --- |
| “Con N pazienti nuovi il modello si promuove sempre” | Stessa distribuzione → F1 Champion ≈ Challenger → spesso `REJECTED` |
| “Force-promote è la policy di produzione” | È un override Compose didattico |
| “I 15 subject TEST in DB addestrano il modello” | I `datasetSplit = TEST` sono **esclusi** dalla query del worker; in demo si riusano solo le **feature** come `MANUAL` |
| “Δ F1 > 0 obbligatorio sulla card verde dopo force” | Con force il job può essere `SUCCEEDED` a Δ ≈ 0 |

---

## 7. Checklist rapida (tavolo demo)

| Step | Chi | Esito atteso |
| --- | --- | --- |
| 1 paziente + feedback | Medico | Almeno 1 test `MANUAL` validato |
| Retraining senza force | Admin | Spesso **mantenuto** (`REJECTED`) |
| `node scripts/… --count 15 --force-promote --trigger` | Demo operator | **Modello aggiornato** (`SUCCEEDED`) |
| Ripristino compose worker (senza override) | Demo operator | Gate +1% di nuovo attivo |
| `--cleanup` (opz.) | Demo operator | Solo pazienti seed TRAIN operativi |

---

## 8. Traceability

- RF-17 / SD-03 asynchronous retraining + Champion–Challenger (D2 / D4 web report § retraining).
- Microtask demo dry-run: `05_remaining_microtasks.md` (blocco E / E3).
- Implementation: `apps/api/src/services/retrainingService.js`, `py/worker/retrain_worker.py`.
