import { useCallback, useRef, useState } from 'react';
import { CircleHelp, FileHeart, Plus, ShieldCheck, Upload } from 'lucide-react';
import { api } from '../../services/api';
import { useLive } from '../../hooks/useLive';
import { date, number } from '../../utils/format';
import Badge from '../../components/Badge';
import ErrorNotice from '../../components/ErrorNotice';
import Loading from '../../components/Loading';
import Modal from '../../components/Modal';
import AssessmentForm from '../../components/AssessmentForm';
import ClinicalFeedbackPanel, { ClinicalFeedbackModal } from '../../components/ClinicalFeedbackPanel';
import ConsentGate, { CONSENT_REQUIRED_MESSAGE } from '../../components/ConsentGate';
import PredictionTimeline from '../../components/PredictionTimeline';
import { featureLabels } from '../../utils/features';
import { readAssessmentJson } from '../../utils/assessmentImport';

export default function PatientDetailPage({ id, onBack }) {
  const load = useCallback(() => api(`/clinical/patients/${id}`), [id]);
  const { data, error, refresh } = useLive(load);
  const [task, setTask] = useState(1);
  const [assessmentId, setAssessmentId] = useState('');
  const fileInput = useRef(null);
  const [draft, setDraft] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importFeedback, setImportFeedback] = useState(null);
  const [savingAssessment, setSavingAssessment] = useState(false);
  const [predicting, setPredicting] = useState(false);
  const [predictionError, setPredictionError] = useState('');
  const [result, setResult] = useState(null);
  const [predictConsent, setPredictConsent] = useState(false);
  const [predictModalOpen, setPredictModalOpen] = useState(false);
  const [pendingPrediction, setPendingPrediction] = useState(null);
  const [feedbackModalOpen, setFeedbackModalOpen] = useState(false);

  function closeDraft() {
    setDraft(null);
    setImportFeedback(null);
  }

  function selectAssessment(nextId) {
    setAssessmentId(nextId);
    setResult(null);
    setPredictionError('');
    setPredictConsent(false);
    setPredictModalOpen(false);
    setPendingPrediction(null);
    setFeedbackModalOpen(false);
  }

  async function importJson(event) {
    const file = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (!file || importing || savingAssessment) return;

    setImporting(true);
    setImportFeedback(null);
    try {
      const { importedValues, issues } = await readAssessmentJson(file, data.featureSchema.feature_names);
      const count = Object.keys(importedValues).length;
      if (count) {
        setDraft(current => ({ ...(current || {}), ...importedValues }));
        setResult(null);
      } else if (draft === null) {
        setDraft({});
      }
      setImportFeedback({ count, issues, alertClosed: false });
    } catch (err) {
      setImportFeedback({ error: err.message, alertClosed: false });
      if (draft === null) setDraft({});
    } finally {
      setImporting(false);
    }
  }

  async function runPrediction(assessmentIdToPredict) {
    setPredictionError('');
    setResult(null);
    setPredicting(true);
    try {
      const response = await api(`/clinical/patients/${id}/assessments/${assessmentIdToPredict}/predict`, {
        method: 'POST',
        body: JSON.stringify({ informedConsent: true }),
      });
      setPredictModalOpen(false);
      setPredictConsent(false);
      setPendingPrediction({ ...response, assessmentId: assessmentIdToPredict });
      setFeedbackModalOpen(true);
    } catch (err) {
      setPredictionError(err.message);
    } finally {
      setPredicting(false);
    }
  }

  async function predict(assessment) {
    if (!assessment || assessment.predictedLabel || predicting) return;
    if (!predictConsent) {
      setPredictionError(CONSENT_REQUIRED_MESSAGE);
      return;
    }
    await runPrediction(assessment.id);
  }

  if (error) {
    return (
      <>
        <button className="text-button" onClick={onBack}>← Torna ai pazienti</button>
        <ErrorNotice title="Cartella non disponibile" onClose={onBack}>{error}</ErrorNotice>
      </>
    );
  }
  if (!data) return <Loading />;
  const { patient } = data;
  const assessment = patient.assessments.find(a => a.id === assessmentId) || patient.assessments[0];
  const isPredicted = Boolean(assessment?.predictedLabel);
  const hasFeedback = Boolean(assessment?.feedbackKind);

  return (
    <>
      <button className="text-button back-button" onClick={onBack}>← Tutti i pazienti</button>
      <div className="page-heading">
        <div><div className="eyebrow">CARTELLA CLINICA · {patient.datasetSplit === 'TRAIN' ? 'DATASET TRAINING' : 'PAZIENTE MANUALE'}</div><h1>{patient.name || patient.code}</h1><p>{patient.code} · Test grafomotori del paziente assegnato.</p></div>
        <div className="assessment-actions">
          <button type="button" className="button secondary" onClick={() => { setDraft({}); setImportFeedback(null); setResult(null); }} disabled={draft !== null || importing}><Plus size={16} /> Aggiungi test</button>
          <button type="button" className="button secondary" onClick={() => fileInput.current?.click()} disabled={importing || savingAssessment}><Upload size={16} /> {importing ? 'Lettura JSON…' : 'Importa JSON'}</button>
          <input ref={fileInput} type="file" accept=".json,application/json" aria-label="File JSON del test" hidden onChange={importJson} />
        </div>
      </div>
      <Badge tone="green"><ShieldCheck size={13} /> Accesso autorizzato</Badge>
      {importFeedback?.count > 0 && <div className="notice success" role="status">{importFeedback.count} misure importate. Controlla le tre sezioni, conferma il consenso e premi Salva test.</div>}
      <ErrorNotice
        title="Importazione JSON"
        subtitle="Il file non può essere usato così com’è. Correggi i punti sotto e riprova."
        details={!importFeedback?.alertClosed ? importFeedback?.issues : undefined}
        onClose={() => setImportFeedback(current => (current ? { ...current, alertClosed: true } : null))}
      >
        {!importFeedback || importFeedback.alertClosed
          ? null
          : (importFeedback.error
            || (importFeedback.count === 0 && !(importFeedback.issues?.length)
              ? 'Il file non contiene misure numeriche da importare.'
              : (importFeedback.issues?.length ? 'Alcuni campi del JSON non rispettano lo schema delle feature.' : null)))}
      </ErrorNotice>
      {draft !== null && (
        <AssessmentForm
          patientId={id}
          featureSchema={data.featureSchema}
          values={draft}
          onChange={(name, value) => setDraft(current => ({ ...current, [name]: value }))}
          importing={importing}
          saving={savingAssessment}
          onSavingChange={setSavingAssessment}
          onCancel={closeDraft}
          onSaved={async saved => {
            closeDraft();
            selectAssessment(saved.id);
            await refresh();
            await runPrediction(saved.id);
          }}
        />
      )}
      {!predictModalOpen && <ErrorNotice title="Predizione non eseguita" onClose={() => setPredictionError('')}>{predictionError}</ErrorNotice>}
      {result && result.assessmentId === assessment?.id && <div className="notice success" role="status">Classe di appartenenza predetta: <strong>{result.label === 'PD' ? 'PD · Parkinson' : 'H · Controllo sano'}</strong></div>}
      {!assessment ? draft === null && <div className="empty">Nessun test disponibile. Aggiungi le misurazioni o importa un JSON per usare Predict.</div> : (
        <>
          <PredictionTimeline
            assessments={patient.assessments}
            selectedId={assessment.id}
            onSelect={selectAssessment}
          />
          <div className="result-banner">
            <span className="result-icon"><FileHeart size={28} /></span>
            <div>
              <span className="eyebrow">
                {isPredicted
                  ? 'CLASSE PREDETTA DAL MODELLO'
                  : assessment.referenceLabel
                    ? 'ETICHETTA NOTA DEL DATASET'
                    : 'CLASSIFICAZIONE NON ESEGUITA'}
              </span>
              <h2>
                {(assessment.predictedLabel || assessment.referenceLabel) === 'PD'
                  ? 'PD · Parkinson'
                  : (assessment.predictedLabel || assessment.referenceLabel) === 'H'
                    ? 'H · Controllo sano'
                    : 'Da classificare'}
              </h2>
              <p>
                {isPredicted
                  ? `Modello: ${assessment.modelVersion} · ${date(assessment.predictedAt)} · Test già classificato (per una nuova valutazione crea un nuovo test).`
                  : assessment.referenceLabel
                    ? 'Riferimento importato: premi Predict per confermare il consenso GDPR e ottenere la classe dal modello.'
                    : 'Premi Predict per confermare il consenso GDPR e classificare questo test.'}
              </p>
              {isPredicted && assessment.referenceLabel && <p>Etichetta di riferimento (training): {assessment.referenceLabel}</p>}
              {hasFeedback && (
                <p>
                  Feedback: {assessment.feedbackKind === 'CONFIRMED' ? 'confermata' : 'corretta'}
                  {assessment.clinicalLabel ? ` → ${assessment.clinicalLabel}` : ''}
                  {assessment.feedbackAt ? ` · ${date(assessment.feedbackAt)}` : ''}
                </p>
              )}
            </div>
            {!isPredicted ? (
              <button
                type="button"
                className="button primary"
                disabled={predicting}
                onClick={() => { setPredictConsent(false); setPredictionError(''); setPredictModalOpen(true); }}
              >
                {predicting ? 'Classificazione…' : 'Predict · classifica'}
              </button>
            ) : !hasFeedback ? (
              <button
                type="button"
                className="button primary"
                onClick={() => setFeedbackModalOpen(true)}
              >
                Invia feedback clinico
              </button>
            ) : (
              <Badge tone="green">Feedback registrato</Badge>
            )}
          </div>
          <ClinicalFeedbackPanel key={assessment.id} assessment={assessment} />
          {predictModalOpen && !isPredicted && (
            <Modal
              title="Conferma classificazione"
              subtitle="La classificazione può essere eseguita una sola volta per questo test. Per rivalutare il paziente dovrai creare un nuovo test."
              onClose={() => { if (!predicting) setPredictModalOpen(false); }}
            >
              <ConsentGate
                id="predict-informed-consent"
                checked={predictConsent}
                disabled={predicting}
                onChange={value => { setPredictConsent(value); setPredictionError(''); }}
              />
              <ErrorNotice title="Predizione non eseguita" onClose={() => setPredictionError('')}>{predictionError}</ErrorNotice>
              <div className="modal-actions">
                <button type="button" className="button secondary" disabled={predicting} onClick={() => setPredictModalOpen(false)}>Annulla</button>
                <button type="button" className="button primary" disabled={predicting} onClick={() => predict(assessment)}>
                  {predicting ? 'Classificazione…' : 'Conferma e classifica'}
                </button>
              </div>
            </Modal>
          )}
          {feedbackModalOpen && ((pendingPrediction && pendingPrediction.assessmentId === assessment.id) || (isPredicted && !hasFeedback)) && (
            <ClinicalFeedbackModal
              key={`${assessment.id}-${pendingPrediction?.pending_token || 'saved'}`}
              patientId={id}
              assessment={assessment}
              pendingPrediction={pendingPrediction?.assessmentId === assessment.id ? pendingPrediction : null}
              onCancel={() => {
                setFeedbackModalOpen(false);
                setPendingPrediction(null);
              }}
              onSaved={async saved => {
                setFeedbackModalOpen(false);
                setPendingPrediction(null);
                setAssessmentId(saved.id);
                setResult({ label: saved.predictedLabel, assessmentId: saved.id });
                await refresh();
              }}
            />
          )}
          <section className="panel">
            <div className="panel-heading">
              <div><h2>Misurazioni grafomotorie</h2><p>Valori originali · nessuna imputazione nel frontend</p></div>
              <label className="test-select">
                <span className="sr-only">Test da visualizzare</span>
                <select
                  value={assessment.id}
                  disabled={predicting}
                  onChange={e => selectAssessment(e.target.value)}
                >
                  {patient.assessments.map((a, i) => (
                    <option value={a.id} key={a.id}>Test {patient.assessments.length - i} · {date(a.createdAt)}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="task-tabs" role="tablist" aria-label="Task grafomotorio">
              {['Spirale', 'Lettera “l”', 'Bigramma “le”'].map((label, i) => (
                <button key={label} role="tab" aria-selected={task === i + 1} onClick={() => setTask(i + 1)} className={task === i + 1 ? 'active' : ''}>
                  <span>0{i + 1}</span>{label}
                </button>
              ))}
            </div>
            <div className="features-grid" role="tabpanel" aria-label={`Misurazioni task ${task}`}>
              {data.featureSchema.feature_names.filter(k => k.startsWith(`t${task}_`)).map(key => {
                const value = assessment.features[key];
                const name = key.slice(3);
                const display = value == null ? 'Non disponibile' : name.endsWith('_pct') ? `${number(value * 100)}%` : `${number(value)}${name.endsWith('_ms') ? ' ms' : ''}`;
                return <div className="feature" key={key}><span>{featureLabels[name] || name}</span><strong>{display}</strong><small>{key}</small></div>;
              })}
            </div>
          </section>
          <div className="notice info"><CircleHelp size={18} /> Strumento didattico di supporto: i risultati non sostituiscono la valutazione del medico. Nessuna probabilità calibrata è disponibile.</div>
        </>
      )}
    </>
  );
}
