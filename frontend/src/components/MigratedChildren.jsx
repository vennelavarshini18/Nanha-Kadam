import { useLang } from "../lib/i18n.js";

export default function MigratedChildren({ detailsMap, onSelectChild, wardId }) {
  const { tr, pickName } = useLang();
  const children = Object.values(detailsMap).map(({ child }) => child).filter((child) =>
    child.status === "MIGRATED_OUT" && (!wardId || child.ward_id === wardId));
  if (!children.length) return null;
  return <details className="card">
    <summary className="cursor-pointer font-semibold">{tr("गाँव से बाहर चले गए बच्चे", "Migrated children")} ({children.length})</summary>
    <ul className="mt-2">
      {children.map((child) => <li key={child.child_id}>
        <button type="button" className="text-link-btn min-h-11" onClick={() => onSelectChild(child.child_id)}>
          {pickName(child)} {child.migrated_on && `· ${child.migrated_on}`}
        </button>
      </li>)}
    </ul>
  </details>;
}
