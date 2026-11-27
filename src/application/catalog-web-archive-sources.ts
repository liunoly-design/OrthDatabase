import type { CatalogKey } from "../../contracts/catalog-v1.d.ts";
import type { WorkbookEvidence } from "../../contracts/price-v1.d.ts";
import type {
  WebArchiveIdentifier, WebArchiveLinkedIdentifiers, WebHospitalClue, WebManufacturerArchive, WebObjectKey
} from "../../contracts/catalog-web-v1.d.ts";

const zhengTian = "天津正天医疗器械有限公司";
const companySources: WebManufacturerArchive["links"] = [
  { kind: "group", title: "纳通科技集团官网 · 关于纳通", url: "https://www.naton.cn/walknt.html",
    location: "社会责任段落列明天津正天为集团旗下公司" }
];

export function manufacturerArchive(name: string | null, role: string | null, evidence: WorkbookEvidence[]):
  WebManufacturerArchive | null {
  if (!name) return null;
  return { name, role, evidence, links: name === zhengTian ? companySources : [] };
}

const gb6Component: CatalogKey = { namespace: "gh-hd2024-1", value: "cc20e421-0a13-11ea-99e3-fa163e0a8baf" };
const gb6Registration = "国械注准20173130995";
const matchesKey = (key: CatalogKey | null) => key?.namespace === gb6Component.namespace && key.value === gb6Component.value;

interface HospitalModelArchive extends WebObjectKey {
  parent_component: CatalogKey | null;
  model: string | null;
  identifiers: WebArchiveIdentifier[];
  related: (WebArchiveLinkedIdentifiers & { parent_component: CatalogKey })[];
}

export function hospitalModelClues(subject: HospitalModelArchive): WebHospitalClue[] {
  const matchingModel = (model: string | null, ids: WebArchiveIdentifier[]) => model === "GB-6" &&
    ids.some(id => id.scheme === "registration_number" && id.value === gb6Registration && id.evidence.length > 0);
  const direct = subject.kind === "product_spec" && matchesKey(subject.parent_component) &&
    matchingModel(subject.model, subject.identifiers);
  const related = subject.related.find(item => matchesKey(item.parent_component) && matchingModel(item.model, item.identifiers));
  if (!direct && !related) return [];
  return [{
    name: "连州市人民医院", region: "广东省清远市连州市", official_website: "https://www.lzsph.com/",
    codes: [{ scheme: "social_credit", value: "12441882455883081W", source: {
      title: "清远市生态环境局连州分局 2026 年第三季度检查公示",
      url: "https://www.lianzhou.gov.cn/xxgk/zfjd/hjbh/content/post_2203012.html",
      location: "第 1 项 · 连州市人民医院 · 企业基本情况"
    } }],
    model: "GB-6", published_on: "2022-10-14",
    source: { title: "连州市人民医院材料价格公示（202210）",
      url: "https://www.lzsph.com/tzgg/info_21.aspx?itemid=4195", location: "人工关节 · 髋关节假体股骨柄 GB-6 钴铬钼行" },
    related: related ? { kind: related.kind, key: related.key, name: related.name, role: related.role,
      evidence: related.evidence, supporting_evidence: related.supporting_evidence } : null
  }];
}
