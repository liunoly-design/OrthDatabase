import { Descriptions } from "antd";
import type { ProductMaterial } from "../contracts/product-materials-v1.d.ts";
import { fileKinds } from "./product-materials-labels.ts";
import { DossierTable } from "./web-dossier-table.tsx";

export function MaterialSlots({ files, preview, compact }: {
  files: (ProductMaterial & { href: string })[];
  preview?: boolean;
  compact?: boolean;
}) {
  const items = Object.entries(fileKinds).map(([kind, label]) => {
    const applicable = files.filter(file => file.kind === kind);
    return { key: kind, label, children: applicable.length
      ? <ul className="material-slot-list">{applicable.map(file =>
        <li key={file.id}>
          <a href={file.href} target={preview ? "_blank" : undefined} rel={preview ? "noopener noreferrer" : undefined}>{file.name}</a>
          <small>资料版本 {file.version}{file.certificate_number &&
            ` · ${file.certificate_number} · 证书版本 ${file.certificate_version}`}</small>
        </li>)}</ul>
      : <span title="暂无已发布资料">—</span> };
  });
  return compact ? <DossierTable items={items} /> : <Descriptions size="small" column={1} colon={false} items={items} />;
}
