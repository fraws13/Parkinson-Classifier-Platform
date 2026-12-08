const GDPR_ART6_URL = 'https://eur-lex.europa.eu/legal-content/IT/TXT/?uri=CELEX%3A32016R0679#d1e1888-1-1';

export default function ConsentGate({ id, checked, onChange, disabled }) {
  return (
    <label className="consent-gate" htmlFor={id}>
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={event => onChange(event.target.checked)}
      />
      <span>
        Confermo di aver acquisito il <strong>consenso informato</strong> del paziente al trattamento
        dei dati sanitari per questa elaborazione (base giuridica). Senza questa conferma non è
        possibile procedere.{' '}
        <a href={GDPR_ART6_URL} target="_blank" rel="noreferrer">
          Art. 6 GDPR — liceità del trattamento
        </a>
      </span>
    </label>
  );
}

export const CONSENT_REQUIRED_MESSAGE = (
  <>
    Consenso informato mancante: spunta la casella di conferma acquisizione del consenso al trattamento
    dei dati sanitari prima di continuare.{' '}
    <a href={GDPR_ART6_URL} target="_blank" rel="noreferrer">Art. 6 GDPR — liceità del trattamento</a>
  </>
);
