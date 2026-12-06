export default function AppShell({ header, offlineBanner, desktopNav, bottomNav, children }) {
  return (
    <main className="shell nk-app-shell">
      {header}
      {offlineBanner}
      {desktopNav}
      <div className="nk-shell-body stack">{children}</div>
      {bottomNav}
    </main>
  );
}
