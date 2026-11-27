export const mixedMappingVersion = "mixed-replay/1";

type Mapping = { caption: string; object: string; position: string; code?: RegExp; fields: Record<string, string> };
const registration = { 注册证编号: "注册证号", 注册证号: "注册证号" };
const award = { 采购轮次: "采购轮次", 产品系统类别: "计价对象", 申报产品类别: "计价对象",
  申报企业: "申报企业", 医疗器械注册人: "注册人", 中选价格: "原披露金额", "中选价格（元）": "原披露金额",
  "中选价格(元)": "原披露金额", "中选价（元）": "原披露金额", "申报产品系统类别 中选价格": "原披露金额", "申报产品类别 中选价格（元）": "原披露金额", 中选价: "原披露金额", 竞价单元: "竞价单元" };

export const replayMappings = {
  nhsa: { caption: "医保 20 位汇总", code: /^C\d{19}$/, object: "20 位医保汇总", position: "分类筛选／医保档案",
    fields: { 耗材代码: "医保汇总码", 一级分类: "一级分类", 二级分类: "二级分类", 三级分类: "三级分类",
      医保通用名分类: "通用名分类", 医保通用名编号: "通用名编号", 医保通用名: "通用名",
      耗材材质: "材质", "规格（特征、参数）": "规格特征", 耗材企业: "医保耗材企业" } },
  nhsa27: { caption: "湖北历史 27 位", code: /^C\d{26}$/, object: "历史品规", position: "历史编码列／医保档案",
    fields: { ...registration, 医保耗材代码: "历史医保码", 医保编码: "历史医保码", 耗材代码: "历史医保码",
      规格: "规格原值", 型号: "型号原值", 产品名称: "器械名称", 国家医用耗材代码单件产品名称: "器械名称", "国家医保编码（27位）": "历史医保码",
      "原国家医保编码（27位）": "前序医保码", 药监UDI码: "原表 DI 核验线索", 规格型号编号: "规格型号编号",
      部件编号: "部件编号", 医保通用名: "医保通用名", 医保材质: "医保材质", 医保规格: "医保规格",
      "同附件产品表 · 申报企业": "申报企业", "同附件产品表 · 医疗器械注册人": "注册人" } },
  nmpa: { caption: "药监 UDI", code: /^[a-zA-Z0-9._+/-]{1,100}$/, object: "UDI 最小销售单元", position: "UDI-DI 列／UDI 档案",
    fields: { ...registration, zxxsdycpbs: "UDI-DI", ggxh: "型号规格", cpmctymc: "产品名称", ylqxzcrbarmc: "注册人",
      zczbhhzbapzbh: "注册证号", versionNumber: "登记版本", hgbh: "厂家货号", hwhbh: "厂家货号", cphhhbh: "厂家货号", "产品货号或编号": "厂家货号",
      "型号规格/包装规格": "型号规格", "注册证编号/备案编号": "注册证号", "产品名称/通用名称": "产品名称",
      "最小销售单元中使用单元的数量": "使用单元数量", zxxsdyzsydydsl: "使用单元数量", cpbsbmtxmc: "码制",
      flbm: "器械分类", 分类编码: "器械分类", cpbsfbrq: "标识发布日期", 产品标识发布日期: "标识发布日期",
      "最小销售单元产品标识": "UDI-DI", "产品标识": "UDI-DI", "型号规格": "型号规格", "产品名称": "产品名称",
      "医疗器械注册人/备案人名称": "注册人", "产品标识编码体系名称": "码制", "版本号": "登记版本", "货号或者编号": "厂家货号" } },
  national: { caption: "国采结果", object: "轮次内中选结果", position: "国采中选价／原价详情", fields: award },
  manufacturer: { caption: "厂家", object: "原文企业角色", position: "厂家档案", fields: {
    "医疗器械注册人/备案人名称": "注册人", 医疗器械注册人: "注册人", ylqxzcrbarmc: "注册人",
    申报企业: "申报企业", 生产企业: "生产企业", 耗材企业: "医保耗材企业" } },
  file: { caption: "文件", object: "原件版本", position: "政策全文与原件", fields: { 文件标题: "政策标题", 文号: "文号", 附件名称: "文件名称" } }
} satisfies Record<string, Mapping>;
export type ReplayGroup = keyof typeof replayMappings;
