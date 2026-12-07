import { useState } from 'react';
import { CheckCircle2, PencilLine } from 'lucide-react';
import { api } from '../services/api';
import ErrorNotice from './ErrorNotice';
import Modal from './Modal';
import { date } from '../utils/format';

function classLabel(value) {
  if (value === 'PD') return 'PD · Parkinson';
  if (value === 'H') return 'H · Controllo sano';
  return value || '—';
}

export function ClinicalFeedbackModal({ patientId, assessment, onSaved, onClose }) {
  const [kind, setKind] = useState('CONFIRMED');
  const opposite = assessment.predictedLabel === 'PD' ? 'H' : 'PD';
  const [clinicalLabel, setClinicalLabel] = useState(opposite);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!assessment?.predictedLabel || assessment.feedbackKind) return null;

  const isCorrected = kind === 'CORRECTED';

  function selectKind(nextKind) {
    if (saving) return;
    setKind(nextKind);
    setError('');
    if (nextKind === 'CORRECTED') setClinicalLabel(opposite);
  }

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setError('');
    const trimmedNote = note.trim();
    if (isCorrected && !trimmedNote) {
      setError('Inserisci una nota clinica per motivare la correzione manuale della predizione.');
      return;
    }
    setSaving(true);
    try {
      const body = {
        kind,
        note: trimmedNote || undefined,
        ...(isCorrected ? { clinicalLabel } : {}),
      };
      const result = await api(`/clinical/patients/${patientId}/assessments/${assessment.id}/feedback`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      await onSaved(result.assessment);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title="Feedback clinico"
      subtitle="Conferma o correggi la classe predetta. Il feedback per questo test è univoco e non modificabile dopo il salvataggio (RF-11)."
      onClose={() => { if (!saving) onClose(); }}
    >
      <form className="feedback-modal-form" onSubmit={submit}>
        <div className="feedback-slide-group">
          <span className="feedback-slide-heading">Esito valutazione clinica</span>
          <div
            className={`feedback-segmented ${isCorrected ? 'is-corrected' : ''}`}
            role="radiogroup"
            aria-label="Esito valutazione clinica"
          >
            <span className="feedback-segmented-thumb" aria-hidden="true" />
            <button
              type="button"
              role="radio"
              aria-checked={!isCorrected}
              className={`feedback-segmented-option ${!isCorrected ? 'active' : ''}`}
              disabled={saving}
              onClick={() => selectKind('CONFIRMED')}
            >
              <CheckCircle2 size={15} />
              <span>Conferma ({assessment.predictedLabel})</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={isCorrected}
              className={`feedback-segmented-option ${isCorrected ? 'active' : ''}`}
              disabled={saving}
              onClick={() => selectKind('CORRECTED')}
            >
              <PencilLine size={15} />
              <span>Correggi manualmente</span>
            </button>
          </div>
          <p className="feedback-slide-hint">
            {isCorrected
              ? `Modalità correzione: sostituisci ${classLabel(assessment.predictedLabel)} con la classe clinica corretta e inserisci una motivazione obbligatoria.`
              : `Modalità conferma: approvi la classificazione del modello (${classLabel(assessment.predictedLabel)}).`}
          </p>
        </div>
        {isCorrected && (
          <label className="feedback-correct-label">
            Classe clinica corretta
            <select value={clinicalLabel} disabled={saving} onChange={event => setClinicalLabel(event.target.value)}>
              <option value="H">H · Controllo sano</option>
              <option value="PD">PD · Parkinson</option>
            </select>
          </label>
        )}
        <label>
          {isCorrected ? 'Motivazione clinica (obbligatoria)' : 'Nota breve (opzionale)'}
          <textarea
            rows={3}
            maxLength={500}
            required={isCorrected}
            value={note}
            disabled={saving}
            placeholder={isCorrected ? 'Spiega il motivo della correzione manuale…' : 'Motivo clinico sintetico…'}
            onChange={event => { setNote(event.target.value); if (error) setError(''); }}
          />
        </label>
        <ErrorNotice title="Feedback non salvato" onClose={() => setError('')}>{error}</ErrorNotice>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={saving} onClick={onClose}>Annulla</button>
          <button className="button primary" disabled={saving}>
            {saving ? 'Salvataggio…' : (isCorrected ? 'Salva correzione' : 'Conferma predizione')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export default function ClinicalFeedbackPanel({ assessment }) {
  if (!assessment?.predictedLabel || !assessment.feedbackKind) return null;

  return (
    <section className="panel feedback-panel" aria-labelledby="feedback-title">
      <div className="panel-heading">
        <div>
          <h2 id="feedback-title">Feedback clinico</h2>
          <p>Validazione definitiva del medico collegata a questa predizione e alla versione del modello.</p>
        </div>
      </div>
      <div className="feedback-summary">
        <div>
          <span className="eyebrow">{assessment.feedbackKind === 'CONFIRMED' ? 'PREDIZIONE CONFERMATA' : 'PREDIZIONE CORRETTA'}</span>
          <strong>{classLabel(assessment.clinicalLabel)}</strong>
          <p>
            Modello: {assessment.modelVersion || '—'} · {date(assessment.feedbackAt)}
            {assessment.feedbackKind === 'CORRECTED' && assessment.predictedLabel
              ? ` · modello aveva indicato ${classLabel(assessment.predictedLabel)}`
              : ''}
          </p>
          {assessment.feedbackNote && <p className="feedback-note">Nota: {assessment.feedbackNote}</p>}
        </div>
      </div>
    </section>
  );
}
