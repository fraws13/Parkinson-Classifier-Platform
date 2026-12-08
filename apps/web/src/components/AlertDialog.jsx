import { AlertTriangle } from 'lucide-react';
import Modal from './Modal';

export default function AlertDialog({
  title = 'Avviso',
  subtitle = 'Operazione non completata. Controlla il dettaglio e riprova.',
  message,
  details,
  onClose,
}) {
  if (!message && !(details?.length > 0)) return null;

  return (
    <Modal title={title} subtitle={subtitle} onClose={onClose}>
      <div className="alert-dialog-body">
        <div className="alert-dialog-icon" aria-hidden="true">
          <AlertTriangle size={22} />
        </div>
        <div>
          {message && <div className="alert-dialog-message">{message}</div>}
          {details?.length > 0 && (
            <ul className="alert-dialog-details">
              {details.map(item => <li key={item}>{item}</li>)}
            </ul>
          )}
        </div>
      </div>
      <div className="modal-actions">
        <button type="button" className="button primary" onClick={onClose}>Ho capito</button>
      </div>
    </Modal>
  );
}
