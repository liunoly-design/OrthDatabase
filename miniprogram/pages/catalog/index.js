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
/** @typedef {"home" | "systems" | "products" | "price-systems" | "system" | "product" | "udi" | "udi-quote"} Mode */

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
function requestCatalog(endpoint) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: getApp().globalData.apiBaseUrl + api + endpoint,
      timeout: 10000,
      success: ({ data, statusCode }) => {
        if (statusCode === 200) resolve(/** @type {T} */ (data));
        else if (statusCode === 404) resolve(null);
        else reject(Object.assign(new Error("目录查询失败"), { status: statusCode }));
      },
      fail: reject
    });
  });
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
    udiResult: /** @type {UdiSourceLookup | null} */ (null),
    priceId: "",
    udiQuote: /** @type {WebPriceDetail | null} */ (null),
    key: { namespace: "", value: "" },
    kind: /** @type {"component" | "product_spec"} */ ("component"),
    systems: /** @type {Keyed<CatalogSystemSummary>[]} */ ([]),
    products: /** @type {Keyed<ProductHit>[]} */ ([]),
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

  onLoad(options) {
    const { mode, kind, namespace, value, price_id, di, scope } = options ?? {};
    if (mode === "udi") {
      const keyword = di?.trim() ?? "";
      this.setData({ mode, keyword, udiSample: scope === "sample" });
      if (keyword) this.lookupUdi(keyword);
    } else if (mode === "udi-quote" && price_id) {
      this.setData({ mode, priceId: price_id });
      this.loadUdiQuote();
    } else if (mode === "systems" || mode === "products") {
      this.setData({ mode });
      this.loadList();
    } else if (mode === "price-systems" && price_id) {
      this.setData({ mode, priceId: price_id });
      this.loadList();
    } else if (namespace && value && (mode === "system" || mode === "product" && (kind === "component" || kind === "product_spec"))) {
      this.setData({ mode, key: { namespace, value }, kind: kind === "product_spec" ? kind : "component" });
      this.loadDetail();
    }
  },

  /** @param {WechatMiniprogram.CustomEvent<{value: {di: string}}>} event */
  submitUdi(event) {
    return this.lookupUdi(event.detail.value.di.trim());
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
      } else if (error instanceof Error && "status" in error && error.status === 401) {
        this.setData({ error: "游客档案额度已用完。请在网页版登录后继续查看。" });
      } else {
        this.setData({ error: "暂时无法查询国家 UDI。" });
      }
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadUdiQuote() {
    this.setData({ loading: true, error: "" });
    try {
      /** @type {WebPriceDetail | null} */
      const price = await requestCatalog("/quotes/" + encodeURIComponent(this.data.priceId));
      if (price?.subject_kind === "component") this.setData({ udiQuote: price });
      else this.setData({ empty: "暂无该编码对应的部件报价。" });
    } catch {
      this.setData({ error: "暂时无法读取部件报价。" });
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
    if (!append) this.setData({ systems: [], products: [], nextCursor: null });
    const suffix = queryString({ q: activeQuery, after: append ? nextCursor ?? "" : "" });
    try {
      if (mode === "products") {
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
    } catch {
      this.setData({ error: "暂时无法查询目录，请重试。" });
    } finally {
      this.setData({ loading: false });
    }
  },

  async loadDetail() {
    const { key, mode, kind, loading } = this.data;
    if (loading) return;
    this.setData({ loading: true, error: "" });
    try {
      if (mode === "system") {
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
    } catch {
      this.setData({ error: "暂时无法查询目录，请重试。" });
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
    if (mode === "udi-quote") return this.loadUdiQuote();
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
    const { namespace, value, kind } = event.currentTarget.dataset;
    navigate(path + "?" + queryString({ mode: "product", kind, namespace, value }));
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
  }
});
