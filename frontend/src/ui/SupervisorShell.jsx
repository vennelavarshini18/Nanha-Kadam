export default function SupervisorShell({ header, offlineBanner, children }) {
  return (
    <main className="shell shell-supervisor nk-supervisor-shell">
      {header}
      {offlineBanner}
      <div className="nk-shell-body stack">{children}</div>
    </main>
  );
}
