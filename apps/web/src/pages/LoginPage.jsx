import { useState } from 'react';
import { ArrowRight, CircleHelp, HeartPulse, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import Badge from '../components/Badge';
import ErrorNotice from '../components/ErrorNotice';

export default function LoginPage({ onLogin }) {
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [challengeToken, setChallengeToken] = useState('');
  const [totpCode, setTotpCode] = useState('');

  async function submitCredentials(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    const form = new FormData(event.currentTarget);
    try {
      const result = await api('/auth/login', {
        method: 'POST',
        body: JSON.stringify(Object.fromEntries(form)),
      });
      if (result.requiresTotp) {
        setChallengeToken(result.challengeToken);
        setTotpCode('');
        return;
      }
      onLogin(result.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  async function submitTotp(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    try {
      const result = await api('/auth/login/totp', {
        method: 'POST',
        body: JSON.stringify({ challengeToken, code: totpCode }),
      });
      onLogin(result.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setPending(false);
    }
  }

  function backToCredentials() {
    setChallengeToken('');
    setTotpCode('');
    setError('');
  }

  return (
    <div className="login-page">
      <section className="login-story">
        <div className="brand"><span className="brand-mark"><HeartPulse /></span><span>parkinson<span className="brand-dot">.</span></span></div>
        <div>
          <div className="eyebrow">CLINICAL DECISION SUPPORT</div>
          <h1>Parkinson’s<br />disease<br /><span>classification.</span></h1>
          <p>Un unico spazio per i tuoi pazienti, i test grafomotori e una gestione clinica consapevole.</p>
          <div className="login-project-meta"><span>TRACK 2 — CLOUD ML SAAS</span><span>GROUP 2 · SECURE CLOUD COMPUTING 26/27</span></div>
        </div>
        <div className="login-foot"><ShieldCheck size={18} /> Accesso riservato · Dati segregati per medico</div>
      </section>
      <main className="login-form">
        <div className="login-card">
          <Badge tone="green">WORKSPACE DIMOSTRATIVO</Badge>
          {challengeToken ? (
            <>
              <h2>Verifica 2FA.</h2>
              <p className="muted">Inserisci il codice a 6 cifre dall’app Authenticator.</p>
              <form onSubmit={submitTotp}>
                <label>
                  Codice TOTP
                  <input
                    name="code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    placeholder="000000"
                    value={totpCode}
                    onChange={e => setTotpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    required
                    autoFocus
                  />
                </label>
                <ErrorNotice title="Verifica non riuscita" onClose={() => setError('')}>{error}</ErrorNotice>
                <button className="button primary full" disabled={pending || totpCode.length !== 6}>
                  {pending ? 'Verifica…' : 'Conferma codice'}
                  <ArrowRight size={17} />
                </button>
                <button type="button" className="button secondary full" disabled={pending} onClick={backToCredentials}>
                  Torna al login
                </button>
              </form>
            </>
          ) : (
            <>
              <h2>Bentornato.</h2>
              <p className="muted">Accedi con il tuo account per continuare.</p>
              <form onSubmit={submitCredentials}>
                <label>Username<input name="username" autoComplete="username" placeholder="admin oppure medic" required maxLength={254} /></label>
                <label>Password<input name="password" type="password" autoComplete="current-password" placeholder="La tua password" required maxLength={128} /></label>
                <ErrorNotice title="Accesso non riuscito" onClose={() => setError('')}>{error}</ErrorNotice>
                <button className="button primary full" disabled={pending}>
                  {pending ? 'Accesso in corso…' : 'Accedi al workspace'}
                  <ArrowRight size={17} />
                </button>
              </form>
            </>
          )}
          <p className="login-disclaimer"><CircleHelp size={17} /> Gli account sono creati dall’amministratore. Questo prototipo non sostituisce una diagnosi clinica.</p>
        </div>
        <small>GROUP 2 · SECURE CLOUD COMPUTING 26/27</small>
      </main>
    </div>
  );
}
