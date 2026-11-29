import type { ReactNode } from "react";

interface DossierTableItem {
  key: string;
  label: string;
  children: ReactNode;
}

export function DossierTable({ items, singleColumn = false }: {
  items: readonly DossierTableItem[];
  singleColumn?: boolean;
}) {
  const split = Math.ceil(items.length / 2);
  const columns = singleColumn || items.length < 6 ? [items] : [items.slice(0, split), items.slice(split)];
  return <div className={columns.length > 1 ? "catalog-field-grid catalog-field-grid-paired" : "catalog-field-grid"}>
    {columns.map(rows => <table className="catalog-field-table" key={rows[0]?.key}>
      <colgroup><col /><col /></colgroup>
      <tbody>{rows.map(({ key, label, children }) => <tr key={key}>
        <th scope="row">{label}</th><td>{children}</td>
      </tr>)}</tbody>
    </table>)}
  </div>;
}
