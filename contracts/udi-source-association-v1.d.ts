import type { CatalogKey } from "./catalog-v1.d.ts";
import type { PublicTracePriceDetail } from "./specification-v1.d.ts";

type ComponentQuote = Extract<PublicTracePriceDetail, { subject_kind: "component" }>;

/** GET /api/v1/catalog/udi/associations?scope=sample&di={DI}
 * The release and its approved associations are read together. Check release_id
 * when combining this response with the independent T1 device lookup.
 */
export interface UdiSourceAssociationLookup {
  contract_version: 1;
  scope: "sample";
  release_id: string | null;
  associations: {
    record_key: string;
    di: string;
    nhsa_27: string[];
    specification: { key: CatalogKey; href: string };
    component_prices: (ComponentQuote & { href: string; api_href: string })[];
  }[];
}
