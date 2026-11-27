import type { DossierKind, FileKind, HospitalAmount, HospitalEvent } from "../contracts/product-materials-v1.d.ts";

export const fileKinds = {
  instructions: "说明书",
  manual: "产品手册",
  "certificate-photo": "注册证照片"
} as const satisfies Record<FileKind, string>;

export const dossierKinds = {
  ...fileKinds,
  registration: "注册证信息",
  enterprise: "厂家角色",
  hospital: "医院采购／执行"
} as const satisfies Record<DossierKind, string>;

export const enterpriseRoles = ["申报企业", "医疗器械注册人", "医保耗材企业", "生产企业"] as const;
export const hospitalEvents = { purchase: "医院采购", execution: "医院执行" } as const satisfies Record<HospitalEvent, string>;
export const hospitalAmounts = { package: "采购包总价", unit: "单价" } as const satisfies Record<HospitalAmount, string>;
