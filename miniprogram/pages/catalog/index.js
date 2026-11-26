/** @typedef {import("../../../contracts/catalog-v1").CatalogKey} CatalogKey */
/** @typedef {import("../../../contracts/catalog-v1").CatalogList<CatalogSystemSummary>} SystemList */
/** @typedef {import("../../../contracts/catalog-v1").CatalogSystemSummary} CatalogSystemSummary */
/** @typedef {import("../../../contracts/catalog-v1").CatalogSystemResponse} SystemResponse */
/** @typedef {import("../../../contracts/catalog-v1").CatalogProductResponse} ProductResponse */
/** @typedef {import("../../../contracts/catalog-v1").CatalogProductSearchHit} ProductHit */
/** @typedef {import("../../../contracts/catalog-v1").CatalogSpecification} Specification */
/** @typedef {import("../../../contracts/catalog-v1").CatalogList<Specification>} SpecificationList */
/** @typedef {import("../../../contracts/catalog-v1").CatalogPrice} CatalogPrice */
/** @typedef {import("../../../contracts/price-v1").EvidenceReference} EvidenceReference */
/** @template T @typedef {T & {itemKey: string}} Keyed */
/** @typedef {SystemResponse["system"]["members"][number]} Member */
/** @typedef {Pick<ProductResponse["systems"][number], "system"> & {members: Keyed<Member>[]}} ProductSystem */
/** @typedef {"home" | "systems" | "products" | "price-systems" | "system" | "product"} Mode */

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
        else reject(new Error("目录查询失败"));
      },
      fail: reject
    });
  });
}

/** @param {EvidenceReference} ref */
function evidence(ref) {
  const location = "sheet_name" in ref
    ? [ref.sheet_name, `第 ${ref.row_number} 行`, ...new Set([...(ref.price_cell ? [ref.price_cell] : []), ...ref.cells])].join(" · ")
    : "page" in ref ? `第 ${ref.page} 页` : ref.section;
  return { title: ref.title, url: ref.url, notice: "notice_url" in ref ? ref.notice_url : "", location };
}

/** @param {CatalogPrice} price @param {import("../../../contracts/price-v1").WorkbookEvidence} [relation] */
function quote(price, relation) {
  const { price_id: id, amount, unit, price_type: type, region, effective_from: from, effective_to: to } = price;
  const open = "effective_to_basis" in price && price.effective_to_basis === "open";
  const until = "effective_to_exclusive" in price && price.effective_to_exclusive || to;
  const endText = until ? `截至 ${until}（${"source" in price || "effective_to_exclusive" in price && price.effective_to_exclusive ? "不含" : "含"}当日）`
    : open ? "持续有效" : "截止日期未披露";
  const period = "effective_date_text" in price && price.effective_date_text ||
    (from || until || open ? `${from ? "自 " + from + " 起" : "起始日期未披露"} · ${endText}` : "适用期未披露");
  const sources = "source" in price ? [{
    title: price.source.attachment_title,
    url: price.source.attachment_url,
    notice: price.source.notice_url,
    location: `${price.source.sheet_name} · 第 ${price.source.row_number} 行 · ${price.source.price_cell}`
  }] : price.evidence.map(evidence);
  return { id, amount, unit, type, region, period, sources, relation, subject: priceSubjects[price.subject_kind],
    hasPricePage: "source" in price };
}

/** @param {Member[]} members */
function keyedMembers(members) {
  return members.map(member => ({ ...member, itemKey: String(member.evidence.row_number) }));
}

Page({
  data: {
    mode: /** @type {Mode} */ ("home"),
    keyword: "",
    activeQuery: "",
    priceId: "",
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
    const { mode, kind, namespace, value, price_id } = options ?? {};
    if (mode === "systems" || mode === "products") {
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
            quotes: detail.prices.map(price => quote(price, detail.system.price_links.find(link => link.price_id === price.price_id)?.evidence))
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
  copySource(event) {
    const { url } = event.currentTarget.dataset;
    if (typeof url !== "string" || !url.startsWith("https://")) return;
    wx.setClipboardData({ data: url, fail: () => wx.showToast({ title: "复制失败，请重试", icon: "none" }) });
  }
});
