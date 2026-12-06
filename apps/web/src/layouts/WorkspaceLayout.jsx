import { ArrowDownUp, ChevronRight, HeartPulse, KeyRound, LayoutDashboard, LogOut, ShieldCheck, Stethoscope, Users } from 'lucide-react';

export default function WorkspaceLayout({ user, page, onNavigate, onLogout, children }) {
  const isAdmin = user.role === 'ADMIN';
  const nav = isAdmin
    ? [
      { id: 'dashboard', label: 'Panoramica', icon: LayoutDashboard },
      { id: 'doctors', label: 'Medici', icon: Stethoscope },
      { id: 'assignments', label: 'Assegnazioni', icon: ArrowDownUp },
      { id: 'account', label: 'Account', icon: KeyRound },
    ]
    : [
      { id: 'patients', label: 'I miei pazienti', icon: Users },
      { id: 'account', label: 'Account', icon: KeyRound },
    ];

  const activeLabel = nav.find(item => item.id === page)?.label
    || (isAdmin ? 'Panoramica' : 'Area clinica');

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark"><HeartPulse /></span><span>parkinson<span className="brand-dot">.</span></span></div>
        <div className="workspace-label">CLINICAL WORKSPACE</div>
        <div className="role-tag"><ShieldCheck size={14} /> {isAdmin ? 'Amministrazione' : 'Area medico'}</div>
        <nav aria-label="Navigazione principale">
          {nav.map(({ id, label, icon: Icon }, index) => (
            <button key={id} className={page === id ? 'active' : ''} onClick={() => onNavigate(id)}>
              <span className="nav-number" aria-hidden="true">0{index + 1}</span><Icon size={19} />{label}
              {page === id && <span className="nav-indicator" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-note"><span className="live-dot" /><strong>Ambiente dimostrativo</strong><p>Dati PaHaW · baseline didattica<br />SLA cloud come obiettivi.</p></div>
        <div className="profile">
          <span className="avatar">{user.name.split(' ').slice(-2).map(s => s[0]).join('')}</span>
          <div><strong>{user.name}</strong><small>{isAdmin ? 'Amministratore unico' : 'Medico'}</small></div>
          <button className="icon-button" onClick={onLogout} title="Esci" aria-label="Esci dal workspace"><LogOut size={18} /></button>
        </div>
      </aside>
      <div className="main-area">
        <header className="topbar">
          <div><span>Workspace</span><ChevronRight size={14} /><strong>{activeLabel}</strong></div>
          <div className="topbar-meta"><span className="secure-label"><ShieldCheck size={15} /> Sessione autenticata</span><span className="group-label">GROUP 2</span></div>
        </header>
        <main className="content">
          {children}
          <footer className="page-footer"><span>Parkinson Clinical Workspace</span><span>Group 2 · Secure Cloud Computing 26/27</span></footer>
        </main>
      </div>
    </div>
  );
}
