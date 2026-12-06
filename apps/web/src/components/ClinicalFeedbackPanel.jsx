import { useState } from 'react';
import { CheckCircle2, PencilLine } from 'lucide-react';
import { api } from '../services/api';
import ErrorNotice from './ErrorNotice';
import { date } from '../utils/format';

function classLabel(value) {
  if (value === 'PD') return 'PD · Parkinson';
  if (value === 'H') return 'H · Controllo sano';
  return value || '—';
}

export default function ClinicalFeedbackPanel({ patientId, assessment, onSaved }) {
  const [kind, setKind] = useState('CONFIRMED');
  const opposite = assessment.predictedLabel === 'PD' ? 'H' : 'PD';
  const [clinicalLabel, setClinicalLabel] = useState(opposite);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!assessment?.predictedLabel) return null;

  if (assessment.feedbackKind) {
    return (
      <section className="panel feedback-panel" aria-labelledby="feedback-title">
        <div className="panel-heading">
          <div>
            <h2 id="feedback-title">Feedback clinico</h2>
            <p>Validazione del medico collegata a questa predizione e alla versione del modello.</p>
          </div>
        </div>
        <div className="feedback-summary">
          <div>
            <span className="eyebrow">{assessment.feedbackKind === 'CONFIRMED' ? 'PREDZIONE CONFERMATA' : 'PREDZIONE CORRETTA'}</span>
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

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setError('');
    setSaving(true);
    try {
      const body = {
        kind,
        note: note.trim() || undefined,
        ...(kind === 'CORRECTED' ? { clinicalLabel } : {}),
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
    <section className="panel feedback-panel" aria-labelledby="feedback-title">
      <div className="panel-heading">
        <div>
          <h2 id="feedback-title">Feedback clinico</h2>
          <p>Conferma o correggi la classe predetta. Il feedback alimenta la metrica di errore clinico (RF-11).</p>
        </div>
      </div>
      <form className="feedback-form" onSubmit={submit}>
        <div className="feedback-choices" role="radiogroup" aria-label="Esito del feedback">
          <label className={kind === 'CONFIRMED' ? 'active' : ''}>
            <input type="radio" name="feedback-kind" checked={kind === 'CONFIRMED'} disabled={saving} onChange={() => setKind('CONFIRMED')} />
            <CheckCircle2 size={16} />
            <span>Conferma · {classLabel(assessment.predictedLabel)}</span>
          </label>
          <label className={kind === 'CORRECTED' ? 'active' : ''}>
            <input type="radio" name="feedback-kind" checked={kind === 'CORRECTED'} disabled={saving} onChange={() => { setKind('CORRECTED'); setClinicalLabel(opposite); }} />
            <PencilLine size={16} />
            <span>Correggi</span>
          </label>
        </div>
        {kind === 'CORRECTED' && (
          <label className="feedback-correct-label">
            Classe clinica corretta
            <select value={clinicalLabel} disabled={saving} onChange={event => setClinicalLabel(event.target.value)}>
              <option value="H">H · Controllo sano</option>
              <option value="PD">PD · Parkinson</option>
            </select>
          </label>
        )}
        <label>
          Nota breve (opzionale)
          <textarea
            rows={3}
            maxLength={500}
            value={note}
            disabled={saving}
            placeholder="Motivo clinico sintetico…"
            onChange={event => setNote(event.target.value)}
          />
        </label>
        <ErrorNotice title="Feedback non salvato" onClose={() => setError('')}>{error}</ErrorNotice>
        <div className="form-actions">
          <button className="button primary" disabled={saving}>
            {saving ? 'Salvataggio…' : 'Salva feedback'}
          </button>
        </div>
      </form>
    </section>
  );
}
