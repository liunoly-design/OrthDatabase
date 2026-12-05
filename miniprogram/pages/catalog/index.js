/** @typedef {import("../../../contracts/catalog-v1").CatalogKey} CatalogKey */
/** @typedef {import("../../../contracts/catalog-v1").CatalogList<CatalogSystemSummary>} SystemList */
/** @typedef {import("../../../contracts/catalog-v1").PublicCatalogSystemSummary} CatalogSystemSummary */
/** @typedef {import("../../../contracts/catalog-v1").CatalogSystemResponse} SystemResponse */
/** @typedef {import("../../../contracts/catalog-v1").CatalogProductResponse} ProductResponse */
/** @typedef {import("../../../contracts/catalog-v1").PublicCatalogProductSearchHit} ProductHit */
/** @typedef {import("../../../contracts/catalog-v1").PublicCatalogProduct} Specification */
/** @typedef {import("../../../contracts/catalog-v1").CatalogList<Specification>} SpecificationList */
/** @typedef {import("../../../contracts/catalog-v1").PublicCatalogPrice} CatalogPrice */
/** @template T @typedef {T & {itemKey: string}} Keyed */
/** @typedef {SystemResponse["system"]["members"][number]} Member */
/** @typedef {Pick<ProductResponse["systems"][number], "system"> & {members: Keyed<Member>[]}} ProductSystem */
/** @typedef {import("../../../contracts/udi-source-v1").UdiSourceLookup} UdiSourceLookup */
/** @typedef {import("../../../contracts/catalog-web-v1").WebPriceDetail} WebPriceDetail */
/** @typedef {import("../../../contracts/catalog-web-v1").WebCatalogRow} WebCatalogRow */
/** @typedef {import("../../../contracts/catalog-web-v1").WebCatalogSearch} WebCatalogSearch */
/** @typedef {import("../../../contracts/catalog-web-v1").WebCatalogArchive} WebCatalogArchive */
/** @typedef {"home" | "systems" | "products" | "price-systems" | "system" | "product" | "udi" | "udi-quote" | "quote"} Mode */

const { readData, readSession, dataError, sessionRevision } = require("../../session");
const { scannedDi } = require("../../udi-scan");
const path = "/pages/catalog/index";
const pricePath = "/pages/price/index";
const api = "/api/v1/catalog";
const productLabels = { component: "部件", product_spec: "品规" };
const priceSubjects = {
  kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规"
};
const identifierLabels = {
  registration_number: "注册证号", nhsa_27: "27 位医保码", udi_di: "UDI-DI", platform_component_code: "部件编号"
};
const statusLabels = {
  awarded: "中选", not_awarded: "未中选", not_bid: "未投标",
  outside_scope: "非招标范围", revoked: "取消资格", unknown: "待确认"
};

/** @param {Record<string, string>} params */
function queryString(params) {
  return Object.entries(params).filter(([, value]) => value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
}

/** @param {string} url */
function navigate(url) {
  wx.navigateTo({ url, fail: () => wx.showToast({ title: "暂时无法打开，请重试", icon: "none" }) });
}

/** @param {CatalogKey} key */
function keyPath({ namespace, value }) {
  return `${encodeURIComponent(namespace)}/${encodeURIComponent(value)}`;
}

/** @template T @param {string} endpoint @returns {Promise<T | null>} */
async function requestCatalog(endpoint) {
  try {
    return /** @type {T} */ (await readData(api + endpoint));
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 404) return null;
    throw error;
  }
}

/** @param {CatalogPrice} price */
function quote(price) {
  const { price_id: id, amount, unit, price_type: type, region, effective_from: from, effective_to: to } = price;
  const open = "effective_to_basis" in price && price.effective_to_basis === "open";
  const until = "effective_to_exclusive" in price && price.effective_to_exclusive || to;
  const endText = until ? `截至 ${until}（${"source" in price || "effective_to_exclusive" in price && price.effective_to_exclusive ? "不含" : "含"}当日）`
    : open ? "持续有效" : "截止日期未披露";
  const period = "effective_date_text" in price && price.effective_date_text ||
    (from || until || open ? `${from ? "自 " + from + " 起" : "起始日期未披露"} · ${endText}` : "适用期未披露");
  return { id, amount, unit, type, region, period, subject: priceSubjects[price.subject_kind],
    hasPricePage: "source" in price };

}

/** @param {Member[]} members */
function keyedMembers(members) {
  return members.map((member, index) => ({ ...member, itemKey: keyPath(member.component) + "/" + index }));
}

Page({
  data: {
    mode: /** @type {Mode} */ ("home"),
    keyword: "",
    activeQuery: "",
    udiSample: false,
    scanning: false,
    scanMessage: "",
    udiResult: /** @type {UdiSourceLookup | null} */ (null),
    priceId: "",
    udiQuote: /** @type {WebPriceDetail | null} */ (null),
    key: { namespace: "", value: "" },
    currentView: false,
    kind: /** @type {"component" | "product_spec"} */ ("component"),
    systems: /** @type {Keyed<CatalogSystemSummary>[]} */ ([]),
    products: /** @type {Keyed<ProductHit>[]} */ ([]),
    currentRows: /** @type {Keyed<WebCatalogRow>[]} */ ([]),
    archive: /** @type {WebCatalogArchive | null} */ (null),
    specifications: /** @type {Keyed<Specification>[]} */ ([]),
    system: /** @type {(Omit<SystemResponse["system"], "members"> & {members: Keyed<Member>[]}) | null} */ (null),
    product: /** @type {ProductResponse["product"] | null} */ (null),
    productSystems: /** @type {Keyed<ProductSystem>[]} */ ([]),
    quotes: /** @type {ReturnType<typeof quote>[]} */ ([]),
    componentQuotes: /** @type {ReturnType<typeof quote>[]} */ ([]),
    nextCursor: /** @type {string | null} */ (null),
    loading: false,
    empty: "",
    error: "",
    statusLabels,
    productLabels,
    identifierLabels
  },

  accountRevision: 0,

  onLoad(options) {
    this.accountRevision = sessionRevision();
    const { mode, kind, namespace, value, price_id, di, scope, q, current } = options ?? {};
    if (mode === "udi") {
      const keyword = di?.trim() ?? "";
      this.setData({ mode, keyword, udiSample: scope === "sample" });
      if (keyword) this.lookupUdi(keyword);
    } else if ((mode === "udi-quote" || mode === "quote") && price_id) {
      this.setData({ mode, priceId: price_id, key: { namespace: namespace ?? "", value: value ?? "" } });
      this.loadQuote();
    } else if (mode === "systems" || mode === "products") {
      this.setData({ mode, keyword: q ?? "", activeQuery: q ?? "" });
      this.loadList();
    } else if (mode === "price-systems" && price_id) {
      this.setData({ mode, priceId: price_id });
      this.loadList();
    } else if (namespace && value && (mode === "system" || mode === "product" && (kind === "component" || kind === "product_spec"))) {
      this.setData({ mode, key: { namespace, value }, kind: kind === "product_spec" ? kind : "component", currentView: current === "1" });
      this.loadDetail();
    }
  },

  onShow() {
    if (this.accountRevision === sessionRevision()) return;
    this.accountRevision = sessionRevision();
    const { mode, keyword } = this.data;
    this.setData({ system: null, product: null, archive: null,
      currentRows: [], systems: [], products: [], quotes: [], componentQuotes: [],
      specifications: [], productSystems: [], nextCursor: null, udiResult: null, udiQuote: null });
    if (mode !== "home" && (mode !== "udi" || keyword)) this.retry();
  },

  /** @param {WechatMiniprogram.CustomEvent<{value: {di: string}}>} event */
  submitUdi(event) {
    this.setData({ scanMessage: "" });
    return this.lookupUdi(event.detail.value.di.trim());
  },

  scanUdi() {
    if (this.data.loading || this.data.scanning) return;
    this.setData({ scanning: true, scanMessage: "" });
    wx.scanCode({
      onlyFromCamera: true,
      scanType: ["barCode", "qrCode", "datamatrix"],
      success: ({ result }) => {
        this.setData({ scanning: false });
        const di = scannedDi(result);
        if (di) this.lookupUdi(di);
        else this.setData({ scanMessage: "无法识别包装 DI。请重扫或手动输入完整 DI。" });
      },
      fail: ({ errMsg }) => {
        this.setData({ scanning: false, scanMessage: /cancel/i.test(errMsg ?? "") ? ""
          : "无法使用相机扫码。请检查相机权限，或手动输入完整 DI。" });
      }
    });
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  lookupPrimaryDi(event) {
    return this.lookupUdi(event.currentTarget.dataset.di);
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openUdi(event) {
    navigate(path + "?" + queryString({ mode: "udi", di: event.currentTarget.dataset.di }));
  },

  /** @param {string} di */
  async lookupUdi(di) {
    if (this.data.loading) return;
    this.setData({ keyword: di, udiResult: null, empty: "", error: "" });
    if (!di) {
      this.setData({ empty: "请输入完整 DI。" });
      return;
    }
    this.setData({ loading: true });
    try {
      /** @type {UdiSourceLookup | null} */
      const result = await requestCatalog("/udi/lookup?" + queryString(this.data.udiSample ? { scope: "sample", di } : { di }));
      if (!result) throw new Error("UDI 查询不可用");
      this.setData({ udiResult: result });
    } catch (error) {
      if (error instanceof Error && "status" in error && error.status === 400) {
        this.setData({ empty: "DI 格式有误。请输入完整的器械主 DI 或包装 DI。" });
      } else {
        this.setData({ error: dataError(error, "暂时无法查询国家 UDI。") });
      }
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadQuote() {
    this.setData({ loading: true, error: "" });
    try {
      const { priceId, key, mode } = this.data;
      const query = key.namespace && key.value ? "?" + queryString({ object_namespace: key.namespace, object_value: key.value }) : "";
      /** @type {WebPriceDetail | null} */
      const price = await requestCatalog("/quotes/" + encodeURIComponent(priceId) + query);
      if (price && (mode === "quote" || price.subject_kind === "component")) this.setData({ udiQuote: price });
      else this.setData({ empty: "暂无该编码对应的已发布报价。" });
    } catch (error) {
      this.setData({ error: dataError(error, "暂时无法读取报价。") });
    } finally {
      this.setData({ loading: false });
    }
  },

  /** @param {WechatMiniprogram.CustomEvent<{value: {q: string}}>} event */
  submitSearch(event) {
    if (this.data.loading) return;
    const keyword = event.detail.value.q.trim();
    this.setData({ keyword, activeQuery: keyword });
    this.loadList();
  },

  /** @param {boolean} [append] */
  async loadList(append = false) {
    const { loading, mode, activeQuery, nextCursor, priceId } = this.data;
    if (loading) return;
    this.setData({ loading: true, empty: "", error: "" });
    if (!append) this.setData({ systems: [], products: [], currentRows: [], nextCursor: null });
    const suffix = queryString({ q: activeQuery, after: append ? nextCursor ?? "" : "" });
    try {
      const { access } = await readSession();
      if (access && !access.permissions?.price_history && mode !== "price-systems") {
        const query = queryString({ kind: mode === "systems" ? "system" : "products", q: activeQuery,
          after: append ? nextCursor ?? "" : "" });
        /** @type {WebCatalogSearch | null} */
        const results = await requestCatalog("/search?" + query);
        const incoming = (results?.items ?? []).map(item => ({ ...item, itemKey: item.kind + "/" + keyPath(item.key) }));
        const currentRows = [...(append ? this.data.currentRows : []), ...incoming];
        this.setData({ currentRows, nextCursor: access.group ? results?.next ?? null : null,
          empty: currentRows.length ? "" : "暂无匹配的已发布目录。" });
      } else if (mode === "products") {
        /** @type {import("../../../contracts/catalog-v1").CatalogList<ProductHit> | null} */
        const results = await requestCatalog("/products?" + suffix);
        const incoming = (results?.items ?? []).map(hit => ({
          ...hit, itemKey: hit.product.kind + "/" + keyPath(hit.product.key)
        }));
        const products = [...(append ? this.data.products : []), ...incoming];
        this.setData({ products, nextCursor: results?.next_cursor ?? null,
          empty: products.length ? "" : "暂无匹配的已发布产品。" });
      } else {
        const endpoint = mode === "price-systems" ? `/prices/${encodeURIComponent(priceId)}/systems` : "/systems";
        /** @type {SystemList | null} */
        const results = await requestCatalog(endpoint + "?" + suffix);
        const incoming = (results?.items ?? []).map(system => ({ ...system, itemKey: keyPath(system.key) }));
        const systems = [...(append ? this.data.systems : []), ...incoming];
        const empty = mode === "price-systems" ? "暂无已核验的具体系统。" : "暂无匹配的已发布系统。";
        this.setData({ systems, nextCursor: results?.next_cursor ?? null,
          empty: results ? (systems.length ? "" : empty) : "暂无这条已发布价格。" });
      }
    } catch (error) {
      this.setData({ error: dataError(error, "暂时无法查询目录，请重试。") });
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadDetail() {
    const { key, mode, kind, loading } = this.data;
    if (loading) return;
    this.setData({ loading: true, error: "" });
    try {
      const { access } = await readSession();
      if (this.data.currentView || access && !access.permissions?.price_history) {
        /** @type {WebCatalogArchive | null} */
        const archive = await requestCatalog(`/archive/${mode === "system" ? "system" : kind}/${keyPath(key)}`);
        this.setData({ archive, empty: archive ? "" : "暂无该编号对应的已发布档案。" });
      } else if (mode === "system") {
        /** @type {SystemResponse | null} */
        const detail = await requestCatalog("/systems/" + keyPath(key));
        if (detail) {
          const members = keyedMembers(detail.system.members);
          this.setData({
            system: { ...detail.system, members },
            quotes: detail.prices.map(quote)
          });
        }
        else this.setData({ empty: "暂无这条已发布系统。" });
      } else {
        /** @type {ProductResponse | null} */
        const detail = await requestCatalog(`/products/${kind}/${keyPath(key)}`);
        if (detail) {
          const specs = kind === "component" ? await this.fetchSpecifications() : null;
          this.setData({
            product: detail.product,
            productSystems: detail.systems.map(relation => ({
              ...relation, itemKey: keyPath(relation.system.key), members: keyedMembers(relation.members)
            })),
            quotes: detail.prices.map(price => quote(price)),
            componentQuotes: detail.component_prices.map(price => quote(price)),
            specifications: specs?.items ?? [], nextCursor: specs?.next_cursor ?? null
          });
        } else this.setData({ empty: "暂无该编号对应的已发布产品。" });
      }
    } catch (error) {
      this.setData({ error: dataError(error, "暂时无法查询目录，请重试。") });
    } finally {
      this.setData({ loading: false });
    }
  },

  /** @param {string} [after] */
  async fetchSpecifications(after) {
    /** @type {SpecificationList | null} */
    const results = await requestCatalog(`/products/component/${keyPath(this.data.key)}/specifications?${queryString({ after: after ?? "" })}`);
    return results && { ...results, items: results.items.map(spec => ({ ...spec, itemKey: keyPath(spec.key) })) };
  },

  async more() {
    const { loading, mode, nextCursor, specifications } = this.data;
    if (loading || !nextCursor) return;
    if (mode !== "product") return this.loadList(true);
    this.setData({ loading: true, error: "" });
    try {
      const results = await this.fetchSpecifications(nextCursor);
      if (!results) throw new Error("已发布部件不可用");
      this.setData({ specifications: [...specifications, ...results.items], nextCursor: results.next_cursor });
    } catch {
      this.setData({ error: "暂时无法查询目录，请重试。" });
    } finally {
      this.setData({ loading: false });
    }
  },

  retry() {
    const { mode, nextCursor } = this.data;
    if (mode === "udi") return this.lookupUdi(this.data.keyword);
    if (mode === "udi-quote" || mode === "quote") return this.loadQuote();
    if (nextCursor) return this.more();
    if (mode === "system" || mode === "product") return this.loadDetail();
    return this.loadList();
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openSystem(event) {
    const { namespace, value } = event.currentTarget.dataset;
    navigate(path + "?" + queryString({ mode: "system", namespace, value }));
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openProduct(event) {
    const { namespace, value, kind, current } = event.currentTarget.dataset;
    navigate(path + "?" + queryString({ mode: "product", kind, namespace, value, current }));
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openCurrentQuote(event) {
    const { namespace, value, priceId } = event.currentTarget.dataset;
    navigate(path + "?" + queryString({ mode: "quote", namespace, value, price_id: priceId }));
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openPrice(event) {
    navigate(pricePath + "?" + queryString({ price_id: event.currentTarget.dataset.priceId }));
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  openUdiQuote(event) {
    navigate(path + "?" + queryString({ mode: "udi-quote", price_id: event.currentTarget.dataset.priceId }));
  },

  /** @param {WechatMiniprogram.TouchEvent} event */
  copyUdiSource(event) {
    wx.setClipboardData({ data: event.currentTarget.dataset.url });
  },

  onShareAppMessage() {
    const { mode, kind, key, keyword, udiResult, udiSample, udiQuote, product, system, archive, currentView } = this.data;
    if (mode === "udi" && udiResult?.status === "matched") {
      return { title: udiResult.items[0].device.product_name,
        path: path + "?" + queryString({ mode, di: keyword, scope: udiSample ? "sample" : "" }) };
    }
    if ((mode === "udi-quote" || mode === "quote") && udiQuote) {
      return { title: udiQuote.subject, path: path + "?" + queryString({ mode, price_id: udiQuote.price_id, ...key }) };
    }
    if (product || system || archive) {
      return { title: product?.name ?? system?.name ?? archive?.object.name ?? "耗材档案",
        path: path + "?" + queryString({ mode, kind, ...key, current: currentView ? "1" : "" }) };
    }
    return { title: "骨科集采查价", path };
  }
});
