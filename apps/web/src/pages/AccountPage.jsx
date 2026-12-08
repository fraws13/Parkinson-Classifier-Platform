import { useState } from 'react';
import { KeyRound, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '../services/api';
import ErrorNotice from '../components/ErrorNotice';

export default function AccountPage({ user, onPasswordChanged, onUserUpdated }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const [totpBusy, setTotpBusy] = useState(false);
  const [totpError, setTotpError] = useState('');
  const [totpNotice, setTotpNotice] = useState('');
  const [enrollment, setEnrollment] = useState(null);
  const [enableCode, setEnableCode] = useState('');
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setError('');
    if (newPassword.length < 12) return setError('La nuova password deve avere almeno 12 caratteri.');
    if (newPassword !== confirmPassword) return setError('La conferma non coincide con la nuova password.');
    setSaving(true);
    try {
      await api('/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      setDone(true);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      onPasswordChanged();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function startTotpSetup() {
    if (totpBusy) return;
    setTotpError('');
    setTotpNotice('');
    setTotpBusy(true);
    try {
      const result = await api('/auth/totp/setup', { method: 'POST' });
      setEnrollment(result);
      setEnableCode('');
    } catch (err) {
      setTotpError(err.message);
    } finally {
      setTotpBusy(false);
    }
  }

  async function enableTotp(event) {
    event.preventDefault();
    if (totpBusy) return;
    setTotpError('');
    setTotpNotice('');
    setTotpBusy(true);
    try {
      const result = await api('/auth/totp/enable', {
        method: 'POST',
        body: JSON.stringify({ code: enableCode }),
      });
      setEnrollment(null);
      setEnableCode('');
      setTotpNotice('Verifica a due fattori attiva. Al prossimo accesso sarà richiesto il codice.');
      onUserUpdated?.(result.user);
    } catch (err) {
      setTotpError(err.message);
    } finally {
      setTotpBusy(false);
    }
  }

  async function disableTotp(event) {
    event.preventDefault();
    if (totpBusy) return;
    setTotpError('');
    setTotpNotice('');
    setTotpBusy(true);
    try {
      const result = await api('/auth/totp/disable', {
        method: 'POST',
        body: JSON.stringify({ password: disablePassword, code: disableCode }),
      });
      setDisablePassword('');
      setDisableCode('');
      setEnrollment(null);
      setTotpNotice('Verifica a due fattori disattivata.');
      onUserUpdated?.(result.user);
    } catch (err) {
      setTotpError(err.message);
    } finally {
      setTotpBusy(false);
    }
  }

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">SICUREZZA ACCOUNT</div>
          <h1>Credenziali</h1>
          <p>{user.name} · {user.username || user.email}. Il cambio password revoca tutte le sessioni attive.</p>
        </div>
      </div>

      <section className="panel" aria-labelledby="password-title">
        <div className="panel-heading">
          <div>
            <h2 id="password-title">Cambia password</h2>
            <p>Dopo il salvataggio dovrai accedere di nuovo: le altre sessioni vengono chiuse forzatamente.</p>
          </div>
          <KeyRound size={20} />
        </div>
        <form className="account-form" onSubmit={submit}>
          <label>
            Password attuale
            <input type="password" autoComplete="current-password" value={currentPassword} disabled={saving} onChange={e => setCurrentPassword(e.target.value)} required />
          </label>
          <label>
            Nuova password (min. 12)
            <input type="password" autoComplete="new-password" value={newPassword} disabled={saving} onChange={e => setNewPassword(e.target.value)} required minLength={12} />
          </label>
          <label>
            Conferma nuova password
            <input type="password" autoComplete="new-password" value={confirmPassword} disabled={saving} onChange={e => setConfirmPassword(e.target.value)} required minLength={12} />
          </label>
          <div className="notice info"><ShieldAlert size={18} /> Tutte le sessioni dell’account verranno invalidate immediatamente.</div>
          <ErrorNotice title="Password non aggiornata" onClose={() => setError('')}>{error}</ErrorNotice>
          {done && <div className="notice success" role="status">Password aggiornata. Reindirizzamento al login…</div>}
          <div className="form-actions">
            <button className="button primary" disabled={saving || done}>{saving ? 'Aggiornamento…' : 'Aggiorna password'}</button>
          </div>
        </form>
      </section>

      <section className="panel" aria-labelledby="totp-title">
        <div className="panel-heading">
          <div>
            <h2 id="totp-title">Verifica a due fattori (TOTP)</h2>
            <p>
              {user.totpEnabled
                ? 'Attiva sull’account. Al login, dopo password, serve il codice dall’app Authenticator.'
                : 'Opzionale per medico e amministratore. Dopo l’attivazione diventa obbligatoria a ogni accesso.'}
            </p>
          </div>
          <ShieldCheck size={20} />
        </div>

        <div className="account-form">
          <div className={`notice ${user.totpEnabled ? 'success' : 'info'}`}>
            <ShieldCheck size={18} />
            Stato: {user.totpEnabled ? '2FA attiva' : '2FA non attiva'}
          </div>

          {!user.totpEnabled && !enrollment && (
            <div className="form-actions">
              <button type="button" className="button primary" disabled={totpBusy} onClick={startTotpSetup}>
                {totpBusy ? 'Preparazione…' : 'Configura Authenticator'}
              </button>
            </div>
          )}

          {!user.totpEnabled && enrollment && (
            <form onSubmit={enableTotp} className="totp-setup">
              <p className="muted">Scansiona il QR con Google Authenticator, Microsoft Authenticator o un’app TOTP equivalente. In alternativa inserisci il secret manualmente.</p>
              <img className="totp-qr" src={enrollment.qrDataUrl} alt="QR code per configurare TOTP" width={220} height={220} />
              <label>
                Secret (backup)
                <input type="text" readOnly value={enrollment.secret} onFocus={e => e.target.select()} />
              </label>
              <label>
                Codice di conferma
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  placeholder="000000"
                  value={enableCode}
                  disabled={totpBusy}
                  onChange={e => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />
              </label>
              <div className="form-actions">
                <button className="button primary" disabled={totpBusy || enableCode.length !== 6}>
                  {totpBusy ? 'Attivazione…' : 'Attiva 2FA'}
                </button>
                <button type="button" className="button secondary" disabled={totpBusy} onClick={() => setEnrollment(null)}>
                  Annulla
                </button>
              </div>
            </form>
          )}

          {user.totpEnabled && (
            <form onSubmit={disableTotp} className="totp-setup">
              <p className="muted">Per disattivare servono password e codice TOTP correnti.</p>
              <label>
                Password
                <input type="password" autoComplete="current-password" value={disablePassword} disabled={totpBusy} onChange={e => setDisablePassword(e.target.value)} required />
              </label>
              <label>
                Codice TOTP
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  placeholder="000000"
                  value={disableCode}
                  disabled={totpBusy}
                  onChange={e => setDisableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  required
                />
              </label>
              <div className="form-actions">
                <button className="button danger" disabled={totpBusy || disableCode.length !== 6}>
                  {totpBusy ? 'Disattivazione…' : 'Disattiva 2FA'}
                </button>
              </div>
            </form>
          )}

          <ErrorNotice title="2FA" onClose={() => setTotpError('')}>{totpError}</ErrorNotice>
          {totpNotice && <div className="notice success" role="status">{totpNotice}</div>}
        </div>
      </section>
    </>
  );
}
