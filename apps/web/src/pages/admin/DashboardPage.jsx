import { useEffect, useState } from 'react';
import { Activity, ArrowDownUp, Check, CircleHelp, Clock3, RefreshCw, ShieldCheck, Stethoscope, Users } from 'lucide-react';
import { api } from '../../services/api';
import { useLive } from '../../hooks/useLive';
import { date, number } from '../../utils/format';
import Badge from '../../components/Badge';
import ErrorNotice from '../../components/ErrorNotice';
import Loading from '../../components/Loading';
import StatCard from '../../components/StatCard';

const loadDashboard = () => api('/admin/dashboard');
const loadRetraining = () => api('/admin/retraining');
const eventLabels = {
  DEMO_IMPORTED: 'Dataset dimostrativo importato',
  DOCTOR_REGISTERED: 'Nuovo medico registrato',
  PATIENT_TRANSFERRED: 'Paziente riassegnato',
  RETRAINING_POLICY_UPDATED: 'Policy retraining aggiornata',
  RETRAINING_TRIGGERED: 'Retraining automatico accodato',
  RETRAINING_TRIGGERED_MANUAL: 'Retraining manuale avviato da Admin',
  RETRAINING_SUCCEEDED: 'Nuovo modello pubblicato (hot-swap)',
  RETRAINING_REJECTED: 'Retraining completato · champion mantenuto',
  RETRAINING_FAILED: 'Job di retraining fallito',
};

function jobTone(status) {
  if (status === 'SUCCEEDED') return 'green';
  if (status === 'RUNNING' || status === 'PENDING') return 'amber';
  return undefined;
}

function jobStatusLabel(status) {
  if (status === 'SUCCEEDED') return 'Modello aggiornato';
  if (status === 'REJECTED') return 'Modello attuale mantenuto';
  if (status === 'RUNNING') return 'Addestramento in corso';
  if (status === 'PENDING') return 'In attesa';
  if (status === 'FAILED') return 'Errore';
  return status;
}

function friendlyModelName(version) {
  if (!version) return '—';
  if (version.startsWith('random_forest')) return 'Random Forest';
  if (version.startsWith('linear_svm')) return 'Linear SVM';
  return version;
}

function SlaRow({ label, value, status }) {
  return <div className="sla-row"><div><span>{label}</span><small>{status}</small></div><strong>{value}</strong></div>;
}

export default function DashboardPage() {
  const { data, error, refresh } = useLive(loadDashboard);
  const { data: retraining, refresh: refreshRetraining } = useLive(loadRetraining);
  const [errorHidden, setErrorHidden] = useState(false);
  const [minFeedback, setMinFeedback] = useState('');
  const [errorPct, setErrorPct] = useState('');
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [triggeringRetrain, setTriggeringRetrain] = useState(false);
  const [policyNotice, setPolicyNotice] = useState('');
  const [policyError, setPolicyError] = useState('');
  useEffect(() => { setErrorHidden(false); }, [error]);
  useEffect(() => {
    if (retraining?.policy && minFeedback === '' && errorPct === '') {
      setMinFeedback(String(retraining.policy.minFeedbackCount));
      setErrorPct(String(Math.round(retraining.policy.errorRateThreshold * 100)));
    }
  }, [retraining, minFeedback, errorPct]);

  async function savePolicy(event) {
    event.preventDefault();
    if (savingPolicy) return;
    setPolicyError('');
    setPolicyNotice('');
    const parsedMin = Number(minFeedback);
    const parsedPct = Number(errorPct);
    if (!Number.isInteger(parsedMin) || parsedMin < 1 || parsedMin > 1000) {
      setPolicyError('Il campione minimo N deve essere un intero tra 1 e 1000.');
      return;
    }
    if (!Number.isFinite(parsedPct) || parsedPct < 5 || parsedPct > 100) {
      setPolicyError('La soglia di errore deve essere compresa tra 5% e 100%.');
      return;
    }
    setSavingPolicy(true);
    try {
      const res = await api('/admin/retraining/policy', {
        method: 'PUT',
        body: JSON.stringify({
          minFeedbackCount: parsedMin,
          errorRateThreshold: parsedPct / 100,
        }),
      });
      setPolicyNotice(
        res.triggeredJob
          ? 'Policy salvata: soglia già superata, job di retraining automatico accodato nel batch pool.'
          : 'Policy di retraining aggiornata.',
      );
      await Promise.all([refreshRetraining(), refresh()]);
    } catch (err) {
      setPolicyError(err.message);
    } finally {
      setSavingPolicy(false);
    }
  }

  async function triggerManualRetraining() {
    if (triggeringRetrain) return;
    setPolicyError('');
    setPolicyNotice('');
    setTriggeringRetrain(true);
    try {
      await api('/admin/retraining/trigger', { method: 'POST' });
      setPolicyNotice('Retraining manuale accodato nel batch pool: il worker valuterà il nuovo modello con il gate Champion–Challenger.');
      await Promise.all([refreshRetraining(), refresh()]);
    } catch (err) {
      setPolicyError(err.message);
    } finally {
      setTriggeringRetrain(false);
    }
  }
  if (!data) {
    return error
      ? <ErrorNotice title="Dashboard non disponibile" onClose={() => refresh()}>{error}</ErrorNotice>
      : <Loading />;
  }
  const { counts, doctors, telemetry: t, targets } = data;
  const maxPatients = Math.max(...doctors.map(d => d.patientCount), 1);

  return (
    <>
      <div className="page-heading">
        <div><div className="eyebrow">PANORAMICA DEL SISTEMA</div><h1>Ogni dato, al suo posto.</h1><p>Persone, assegnazioni e salute del servizio in un’unica vista.</p></div>
        <button className="button secondary" onClick={refresh}><RefreshCw size={16} /> Aggiorna</button>
      </div>
      <ErrorNotice title="Dashboard" onClose={() => setErrorHidden(true)}>{!errorHidden && error}</ErrorNotice>
      <div className="live-line"><span className="live-dot" /> {error ? 'Connessione da verificare' : 'Aggiornamento automatico ogni 5 secondi'}<span>Ultima lettura: {date(data.generatedAt)}</span></div>
      <div className="stats">
        <StatCard icon={Users} title="Pazienti assegnati" value={counts.patients} note="Training e inserimenti manuali" accent="featured" />
        <StatCard icon={Stethoscope} title="Medici nel workspace" value={counts.doctors} note="Accesso clinico segregato" />
        <StatCard icon={Clock3} title="Latenza API · p95" value={t.p95LatencyMs === null ? '—' : `${number(t.p95LatencyMs)} ms`} note="Misura server · ultimi 60 secondi" />
        <StatCard icon={ArrowDownUp} title="Trasferimenti" value={counts.transfers} note="Riassegnazioni registrate" />
      </div>
      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-heading"><div><h2>Pazienti per medico</h2><p>Distribuzione attuale delle assegnazioni</p></div><Badge>{doctors.length} medici</Badge></div>
          <div className="doctor-bars">
            {doctors.map((d, i) => (
              <div className="doctor-bar" key={d.id}>
                <span className={`avatar shade-${i % 3}`}>{d.name.split(' ').slice(-2).map(s => s[0]).join('')}</span>
                <div><div className="bar-label"><span>{d.name}</span><strong>{d.patientCount} <small>pazienti</small></strong></div><div className="bar-track"><span style={{ width: `${d.patientCount / maxPatients * 100}%` }} /></div></div>
              </div>
            ))}
          </div>
          {!doctors.length && <p className="empty">Nessun medico registrato.</p>}
          <div className="panel-footer"><ShieldCheck size={15} /> Ogni paziente ha un solo medico assegnato.</div>
        </section>
        <section className="panel service-panel">
          <div className="panel-heading"><div><h2>Stato del servizio</h2><p>Osservazioni del processo corrente</p></div><Activity size={20} /></div>
          <div className="service-number">{number(t.requestsLastMinute)}<span>richieste / ultimo minuto</span></div>
          <div className="service-row"><span>Latenza media / p99</span><strong>{t.meanLatencyMs === null ? '—' : `${number(t.meanLatencyMs)} / ${number(t.p99LatencyMs)} ms`}</strong></div>
          <div className="service-row"><span>Risposte senza errori 5xx</span><strong>{t.successfulServerResponsesPct === null ? '—' : `${number(t.successfulServerResponsesPct)}%`}</strong></div>
          <div className="service-row"><span>Tempo dall’avvio</span><strong>{number(Math.floor(t.uptimeSeconds / 60))} min</strong></div>
          <p className="micro-note">Metriche in memoria, azzerate al riavvio. Non misurano l’uptime esterno o l’accuratezza del modello.</p>
        </section>
        <section className="panel sla-panel">
          <div className="panel-heading"><div><h2>Obiettivi di progetto</h2><p>SLA target cloud · non certificati dall’MVP locale</p></div><Badge tone="amber">TARGET</Badge></div>
          <div className="sla-list">
            <SlaRow label="Tempo di risposta end-to-end" value="≤ 1 secondo" status={t.p95LatencyMs === null ? 'In attesa di misure API' : `API p95: ${number(t.p95LatencyMs)} ms · rete esclusa`} />
            <SlaRow label="Carico di picco" value={`${number(targets.requestsPerMinute)} req/min`} status="Capacità da verificare con stress test" />
            <SlaRow label="Disponibilità / affidabilità" value="≥ 99,5%" status="Monitoraggio esterno e storico non collegati" />
            <SlaRow label="Interruzioni · massima / media" value="30 / 3 minuti" status="Non misurate da questo processo" />
            <SlaRow label="Finestra operativa" value="Lun–Ven · 08–18" status="Fuso operativo da configurare" />
            <SlaRow label="Base utenti target" value="50.000" status="Non equivale agli account attualmente registrati" />
          </div>
        </section>
        <section className="panel">
          <div className="panel-heading"><div><h2>Attività recenti</h2><p>Registro delle operazioni amministrative</p></div><ShieldCheck size={20} /></div>
          <div className="events">{data.events.map(e => <div className="event" key={e.id}><span className="event-icon"><Check size={14} /></span><div><strong>{eventLabels[e.action] || e.action}</strong><p>{e.actor.name}</p><small>{date(e.createdAt)}</small></div></div>)}</div>
        </section>
      </div>
      {retraining && (
        <section className="panel governance-panel">
          <div className="panel-heading">
            <div>
              <h2>Governance modello &amp; Retraining asincrono</h2>
              <p>Trigger automatico sul batch pool isolato (RF-17 / SD-03). Nessun dato clinico in chiaro esposto all’Admin.</p>
            </div>
            <Badge tone={retraining.activeModel?.modelLoaded ? 'green' : 'amber'}>
              {retraining.activeModel?.modelVersion || 'Modello non rilevato'}
            </Badge>
          </div>
          <div className="governance-grid">
            <div className="governance-block">
              <div className="service-row">
                <span>Feedback validati nella finestra</span>
                <strong>{retraining.window.feedbackCount} / {retraining.policy.minFeedbackCount} min</strong>
              </div>
              <div className="service-row">
                <span>Correzioni cliniche (error rate)</span>
                <strong>
                  {retraining.window.correctedCount} ({Math.round(retraining.window.errorRate * 100)}% vs soglia {Math.round(retraining.policy.errorRateThreshold * 100)}%)
                </strong>
              </div>
              <div className="service-row">
                <span>Nuovi test validati per retraining</span>
                <strong>{retraining.window.newSamplesCount} {retraining.window.newSamplesCount === 1 ? 'nuovo test' : 'nuovi test'}</strong>
              </div>
              <div className="service-row">
                <span>Bundle attivo (Model Registry)</span>
                <strong>{retraining.activeModel?.modelFile || '—'}</strong>
              </div>
              <div className="retrain-manual-row">
                <div>
                  <strong>Avvio manuale retraining (solo Admin)</strong>
                  <p className="micro-note" style={{ margin: '4px 0 0' }}>
                    {retraining.hasActiveJob
                      ? 'Un job di retraining è già in coda o in esecuzione.'
                      : retraining.window.newSamplesCount > 0
                        ? `Disponibili ${retraining.window.newSamplesCount} nuovi test validati (pazienti nuovi o già registrati).`
                        : 'Richiede almeno 1 nuovo test con feedback clinico su un paziente nuovo o già registrato.'}
                  </p>
                </div>
                <button
                  type="button"
                  className="button primary"
                  disabled={triggeringRetrain || retraining.hasActiveJob || retraining.window.newSamplesCount < 1}
                  onClick={triggerManualRetraining}
                >
                  <RefreshCw size={15} /> {triggeringRetrain ? 'Avvio…' : 'Avvia retraining'}
                </button>
              </div>
              <form className="policy-form" onSubmit={savePolicy}>
                <label>
                  Campione minimo (N)
                  <input type="number" min={1} max={1000} value={minFeedback} disabled={savingPolicy} onChange={e => setMinFeedback(e.target.value)} />
                </label>
                <label>
                  Soglia errore (%)
                  <input type="number" min={5} max={100} value={errorPct} disabled={savingPolicy} onChange={e => setErrorPct(e.target.value)} />
                </label>
                <button className="button primary" disabled={savingPolicy}>
                  {savingPolicy ? 'Salvataggio…' : 'Aggiorna policy'}
                </button>
              </form>
              {policyNotice && <div className="notice success" role="status">{policyNotice}</div>}
              <ErrorNotice title="Policy non salvata" onClose={() => setPolicyError('')}>{policyError}</ErrorNotice>
            </div>
            <div className="governance-block governance-jobs-col">
              <div className="events governance-jobs">
                {retraining.jobs.length ? retraining.jobs.map(job => {
                  const hasF1 = job.championScore != null && job.challengerScore != null;
                  const deltaF1 = hasF1 ? (job.challengerScore - job.championScore) * 100 : null;
                  const hasAcc = job.championAccuracy != null && job.cvAccuracy != null;
                  const deltaAcc = hasAcc ? (job.cvAccuracy - job.championAccuracy) * 100 : null;
                  const f1Improved = deltaF1 != null && deltaF1 >= 1;
                  const explanation = job.status === 'SUCCEEDED'
                    ? (f1Improved
                      ? 'Il nuovo modello ha ottenuto prestazioni migliori rispetto a quello precedente ed è stato attivato automaticamente senza interruzioni del servizio.'
                      : 'Il nuovo modello è stato attivato (hot-swap senza interruzioni). F1 e accuratezza risultano sostanzialmente invariate rispetto al modello precedente (delta ≈ 0).')
                    : job.status === 'REJECTED'
                      ? 'Il nuovo modello testato non ha superato il modello attuale (serve almeno +1% su F1 senza peggiorare la sensibilità sui casi Parkinson). Per sicurezza il modello attuale è rimasto attivo.'
                      : job.status === 'PENDING' || job.status === 'RUNNING'
                        ? 'Valutazione del nuovo modello in corso nel worker dedicato.'
                        : (job.errorMessage || 'Si è verificato un errore durante il ri-addestramento.');
                  return (
                    <div className="retrain-job-card" key={job.id}>
                      <div className="retrain-job-head">
                        <Badge tone={jobTone(job.status)}>{jobStatusLabel(job.status)}</Badge>
                        <small>{date(job.createdAt)}</small>
                      </div>
                      <div className="retrain-compare">
                        <div className="retrain-compare-col">
                          <span className="eyebrow">MODELLO PRECEDENTE</span>
                          <strong className="retrain-model-id">{friendlyModelName(job.previousModelVersion)}</strong>
                          {job.previousModelVersion && <span className="retrain-model-code">{job.previousModelVersion}</span>}
                          <div className="retrain-metric">
                            <span>Qualità bilanciata (F1)</span>
                            <strong>{job.championScore != null ? `${(job.championScore * 100).toFixed(1)}%` : '—'}</strong>
                          </div>
                          <div className="retrain-metric">
                            <span>Accuratezza</span>
                            <strong>{job.championAccuracy != null ? `${(job.championAccuracy * 100).toFixed(1)}%` : '—'}</strong>
                          </div>
                        </div>
                        <div className={`retrain-compare-col ${job.promoted ? 'is-promoted' : ''}`}>
                          <span className="eyebrow">NUOVO MODELLO TESTATO</span>
                          <strong className="retrain-model-id">
                            {job.newModelVersion ? friendlyModelName(job.newModelVersion) : (job.status === 'REJECTED' ? 'Non attivato' : 'In valutazione')}
                          </strong>
                          <span className="retrain-model-code">
                            {job.newModelVersion || (job.status === 'REJECTED' ? 'Scartato dal controllo qualità' : 'Attendere completamento')}
                          </span>
                          <div className="retrain-metric">
                            <span>Qualità bilanciata (F1)</span>
                            <strong>
                              {job.challengerScore != null ? `${(job.challengerScore * 100).toFixed(1)}%` : '—'}
                            </strong>
                          </div>
                          <div className="retrain-metric">
                            <span>Accuratezza</span>
                            <strong>
                              {job.cvAccuracy != null ? `${(job.cvAccuracy * 100).toFixed(1)}%` : '—'}
                            </strong>
                          </div>
                        </div>
                      </div>
                      {(deltaF1 !== null || deltaAcc !== null) && (
                        <div className="retrain-deltas" aria-label="Differenza rispetto al modello precedente">
                          {deltaF1 !== null && (
                            <span className={`retrain-delta-chip ${deltaF1 > 0 ? 'pos' : deltaF1 < 0 ? 'neg' : 'flat'}`}>
                              Δ F1 {deltaF1 >= 0 ? '+' : ''}{deltaF1.toFixed(1)} pt
                            </span>
                          )}
                          {deltaAcc !== null && (
                            <span className={`retrain-delta-chip ${deltaAcc > 0 ? 'pos' : deltaAcc < 0 ? 'neg' : 'flat'}`}>
                              Δ Accuratezza {deltaAcc >= 0 ? '+' : ''}{deltaAcc.toFixed(1)} pt
                            </span>
                          )}
                        </div>
                      )}
                      <div className="retrain-job-meta">
                        <span>Addestrato su <strong>{job.datasetSize ?? '—'}</strong> casi</span>
                        <span>Feedback analizzati: <strong>{job.feedbackCount}</strong></span>
                        <span>Tasso errori: <strong>{Math.round(job.errorRate * 100)}%</strong></span>
                      </div>
                      <div className={`retrain-explanation ${job.status === 'SUCCEEDED' ? 'is-ok' : job.status === 'FAILED' ? 'is-err' : ''}`}>
                        <strong>Perché questo esito:</strong> {explanation}
                      </div>
                    </div>
                  );
                }) : (
                  <p className="empty">Nessun job di retraining eseguito: il trigger parte automaticamente al superamento della policy oppure manualmente dall’Admin quando ci sono nuovi test validati.</p>
                )}
              </div>
            </div>
          </div>
        </section>
      )}
      <div className="notice info"><CircleHelp size={18} /><span><strong>Confini della versione.</strong> {data.limitations.inference} La latenza osservata è server-side; non include rete e rendering browser.</span></div>
    </>
  );
}
