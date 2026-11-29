// Ordered customer labels shared by the archive and the intake placement preview.
export const dossierTabs = {
  materials: "产品资料汇总", procurement: "集采档案", udi: "UDI 档案",
  insurance: "医保档案", manufacturer: "厂家档案", hospital: "医院档案"
} as const;

export const dossierFields = {
  identity: {
    id: "系统唯一 ID", kind: "对象类型", name: "产品名称", category: "分类名称", classification: "医保通用分类",
    enterprise: "企业名称", role: "企业角色", model: "型号", specification: "规格", reference: "厂家编码／REF",
    insurance: "耗材医保编码", udi: "UDI-DI"
  },
  certificate: {
    number: "注册证号", product: "注册证产品名称", registrant: "注册人", status: "证照状态", version: "证书版本",
    validity: "注册证有效期", historical: "历史证号", component: "关联部件证照"
  },
  identifiers: {
    scheme: "编码体系", code: "编码值", status: "编码状态", scope: "适用范围", version: "版本／时期", related: "关联编码"
  },
  udi: {
    di: "UDI-DI", issuer: "编码体系", name: "产品名称", model: "型号规格", level: "包装层级",
    quantity: "包装数量", uses: "最小销售单元中使用数", reference: "企业货号或编号", classification: "药监分类编码",
    registration: "注册证号", registrant: "注册人", credit: "注册人统一社会信用代码", publication: "产品标识发布日期",
    version: "公开版本", versionDate: "版本发布日期", tradeName: "商品名称", versionStatus: "版本状态",
    correction: "纠错次数", correctionDate: "纠错日期", retirement: "退市日期", source: "公开登记"
  },
  package: { di: "包装产品标识", level: "产品包装级别", quantity: "下一级包装数量", child_di: "下一级包装产品标识" },
  insurance: {
    code: "当前耗材医保编码", status: "编码状态", name: "医保通用名", classification: "医保通用分类",
    categoryCode: "医保三级分类编码", genericCode: "医保通用名编号", aggregate: "医保汇总编码",
    product: "医保产品名称", company: "医保耗材企业", registration: "注册备案号", model: "型号",
    specification: "规格", version: "发布批次", source: "来源"
  },
  insuranceClassification: {
    aggregate: "20 位汇总编码", categoryCode: "医保三级分类编码", name: "医保通用名", genericCode: "医保通用名编号",
    version: "分类来源版本", path: "医保通用分类", source: "分类来源"
  },
  history: { code: "历史医保编码", status: "编码状态", ended: "停用日", current: "关联现码" },
  prices: {
    national_price: "国采中选价", alliance_price: "联盟集采价格",
    latest_provincial_price: "最新省级价格", highest_provincial_price: "最高省级价格"
  },
  price: {
    id: "价格编号", type: "价格类型", amount: "金额", subject: "计价对象", basis: "计价口径", round: "采购轮次",
    tier: "发布层级", unit: "原计价单位", fee: "伴随服务费", region: "执行地区", from: "执行起日",
    to: "执行止日", coverage: "适用范围", categoryPrice: "系统类别价", alliance: "联盟", announcement: "公布日",
    execution: "原文执行期", pack: "包装数量", applicant: "申报企业"
  },
  enterprise: { name: "企业名称", role: "企业角色", credit: "统一社会信用代码", website: "官网", source: "公开来源" },
  hospital: {
    name: "医院名称", nhsa: "医保定点医疗机构代码", platform: "地方招采平台机构代码", credit: "统一社会信用代码",
    scope: "采购或执行范围", execution: "执行日期", publisher: "业务发布主体", subject: "医院主体码",
    event: "记录类型", purchase: "采购日期", amount: "披露金额", amountKind: "金额口径", unit: "原计价单位", source: "公开来源"
  },
  relations: { components: "对应部件", specifications: "对应品规" }
} as const;
