import { date } from '../utils/format';
import Badge from './Badge';

function classLabel(value) {
  if (value === 'PD') return 'PD';
  if (value === 'H') return 'H';
  return null;
}

export default function PredictionTimeline({ assessments, selectedId, onSelect }) {
  if (!assessments?.length) return null;

  return (
    <section className="panel timeline-panel" aria-labelledby="timeline-title">
      <div className="panel-heading">
        <div>
          <h2 id="timeline-title">Storico predizioni</h2>
          <p>Timeline dei test: modello, esito e feedback clinico (RF-12).</p>
        </div>
      </div>
      <ol className="prediction-timeline">
        {assessments.map((item, index) => {
          const predicted = classLabel(item.predictedLabel);
          const clinical = classLabel(item.clinicalLabel);
          const active = item.id === selectedId;
          return (
            <li key={item.id} className={active ? 'active' : ''}>
              <button type="button" className="timeline-item" onClick={() => onSelect(item.id)}>
                <span className="timeline-index">#{assessments.length - index}</span>
                <div className="timeline-body">
                  <strong>Test · {date(item.createdAt)}</strong>
                  <p>
                    {predicted
                      ? `Predizione ${predicted}${item.modelVersion ? ` · ${item.modelVersion}` : ''}${item.predictedAt ? ` · ${date(item.predictedAt)}` : ''}`
                      : 'Classificazione non eseguita'}
                  </p>
                  <div className="timeline-badges">
                    {predicted && <Badge tone="green">Modello: {predicted}</Badge>}
                    {item.feedbackKind === 'CONFIRMED' && <Badge tone="green">Confermata</Badge>}
                    {item.feedbackKind === 'CORRECTED' && <Badge>Corretta → {clinical}</Badge>}
                    {!item.predictedLabel && item.referenceLabel && <Badge>Rif. dataset: {item.referenceLabel}</Badge>}
                    {item.predictedLabel && !item.feedbackKind && <Badge>Feedback assente</Badge>}
                  </div>
                </div>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
