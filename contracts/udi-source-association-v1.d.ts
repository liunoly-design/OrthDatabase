import type { CatalogKey } from "./catalog-v1.d.ts";
import type { PublicTracePriceDetail } from "./specification-v1.d.ts";
import type { UdiSourceScope } from "./udi-source-v1.d.ts";

export type UdiSourceComponentQuote = Extract<PublicTracePriceDetail, { subject_kind: "component" }> & {
  href: string;
  api_href: string;
};

export interface UdiSourceAssociation {
  record_key: string;
  di: string;
  nhsa_27: string[];
  specification: { key: CatalogKey; href: string };
  component_prices: UdiSourceComponentQuote[];
}

/** GET /api/v1/catalog/udi/associations?di={DI} */
export interface UdiSourceAssociationLookup {
  contract_version: 1;
  scope: UdiSourceScope;
  release_id: string | null;
  associations: UdiSourceAssociation[];
}
