import { useState } from 'react';
import { KeyRound, ShieldAlert } from 'lucide-react';
import { api } from '../services/api';
import ErrorNotice from '../components/ErrorNotice';

export default function AccountPage({ user, onPasswordChanged }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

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
          <ErrorNotice>{error}</ErrorNotice>
          {done && <div className="notice success" role="status">Password aggiornata. Reindirizzamento al login…</div>}
          <div className="form-actions">
            <button className="button primary" disabled={saving || done}>{saving ? 'Aggiornamento…' : 'Aggiorna password'}</button>
          </div>
        </form>
      </section>
    </>
  );
}
