import AlertDialog from './AlertDialog';

/** Inline banner for errors already inside another modal; otherwise a dialog window. */
export default function ErrorNotice({
  children,
  details,
  inline = false,
  title = 'Avviso',
  subtitle = 'Operazione non completata. Controlla il dettaglio e riprova.',
  onClose,
}) {
  if (!children && !(details?.length > 0)) return null;

  if (inline) {
    return (
      <div className="notice error" role="alert">
        {children}
        {details?.length > 0 && (
          <ul className="import-issues-list">
            {details.map(item => <li key={item}>{item}</li>)}
          </ul>
        )}
      </div>
    );
  }

  return (
    <AlertDialog
      title={title}
      subtitle={subtitle}
      message={children || null}
      details={details}
      onClose={onClose || (() => {})}
    />
  );
}
