import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { createContext, runInContext, runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";

interface PricePage {
  data: Record<string, unknown>;
  onLoad(options: Record<string, string>): void;
  onShareAppMessage?(event: { from: "button" }): { path: string } | undefined;
}

const route = "pages/price/index";
const catalogRoute = "pages/catalog/index";
const accountRoute = "pages/account/index";
const { wxmlToJs } = createRequire(import.meta.url)("miniprogram-compiler") as {
  wxmlToJs(root: string, options: { wxmlList: string[] }): string;
};
let compiledCatalog: string | undefined;

export async function withMiniPreview(base: string, check: (preview: Awaited<ReturnType<typeof createPreview>>) => Promise<void>) {
  const registration = JSON.parse(await readFile("miniprogram/app.json", "utf8"));
  assert.ok(registration.pages.includes(route), "详情路径必须在小程序注册");
  assert.equal(registration.pages[0], catalogRoute);
  const window = new JSDOM("").window;
  const globals = { window, document: window.document, CustomEvent: window.CustomEvent };
  const descriptors = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  Object.assign(globalThis, globals);
  try {
    await check(await createPreview(base, window.document));
  } finally {
    for (const [key, descriptor] of descriptors) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    window.close();
  }
}

async function createPreview(base: string, document: Document) {
  const simulate = await import("miniprogram-simulate");
  const copied: string[] = [];
  let navigation: string | undefined;
  let redirected = false;
  let network: Promise<void> | undefined;
  let requestedUrl: string | undefined;
  let requestStatus: number | null = null;
  let requestGate: Promise<void> | null = null;
  let loginCode = "";
  let scanResult: { result: string } | { errMsg: string } = { errMsg: "scanCode:fail cancel" };
  const storage = new Map<string, unknown>();
  const modules = new Map<string, object>();
  const registration: { page?: PricePage } = {};
  const context = createContext({
    Page(definition: PricePage) { registration.page = definition; },
    getApp() { return { globalData: { apiBaseUrl: base } }; },
    wx: {
      request(options: { url: string; method?: string; header?: HeadersInit; data?: unknown;
        success(response: { statusCode: number; data: unknown }): void; fail(error: unknown): void }) {
        requestedUrl = options.url;
        network = (async () => {
          await requestGate;
          if (requestStatus !== null) {
            options.success({ statusCode: requestStatus, data: {} });
            return;
          }
          const headers = new Headers(options.header);
          if (options.data !== undefined) headers.set("Content-Type", "application/json");
          const response = await fetch(options.url, { method: options.method, headers,
            body: options.data === undefined ? undefined : JSON.stringify(options.data) });
          options.success({ statusCode: response.status, data: response.status === 204 ? null : await response.json() });
        })().catch(options.fail);
      },
      getStorageSync(key: string) { return storage.get(key); },
      setStorageSync(key: string, value: unknown) { storage.set(key, value); },
      removeStorageSync(key: string) { storage.delete(key); },
      login(options: { success(result: { code: string }): void }) { options.success({ code: loginCode }); },
      scanCode(options: { onlyFromCamera: boolean; scanType: string[];
        success(result: { result: string }): void; fail(result: { errMsg: string }): void }) {
        assert.equal(options.onlyFromCamera, true);
        assert.ok(options.scanType.includes("datamatrix"));
        if ("result" in scanResult) options.success(scanResult);
        else options.fail(scanResult);
      },
      navigateTo(options: { url: string }) { navigation = options.url; redirected = false; },
      redirectTo(options: { url: string }) { navigation = options.url; redirected = true; },
      setClipboardData(options: { data: string }) { copied.push(options.data); }
    }
  });

  function loadModule(filename: string, script: string) {
    const module = { exports: {} };
    const require = (path: string) => {
      const target = resolve(dirname(filename), path + ".js");
      if (!modules.has(target)) modules.set(target, loadModule(target, readFileSync(target, "utf8")));
      return modules.get(target);
    };
    const evaluate = runInContext(`(function(require, module) { ${script}\n })`, context, { filename });
    evaluate(require, module);
    return module.exports;
  }

  async function open(path: string, wait = true) {
    const url = new URL(path, "https://miniprogram.test");
    assert.ok(["/" + route, "/" + catalogRoute, "/" + accountRoute].includes(url.pathname));
    const root = "miniprogram" + url.pathname;
    const [script, template] = await Promise.all([readFile(root + ".js", "utf8"), readFile(root + ".wxml", "utf8")]);
    delete registration.page;
    loadModule(root + ".js", script);
    const page = registration.page as PricePage | undefined;
    assert.ok(page, "小程序路径必须注册 Page");
    const { data, onLoad, onShareAppMessage, ...methods } = page;
    let renderTemplate = template;
    if (url.pathname === "/" + catalogRoute) {
      // The JavaScript fallback skips named WXML templates. The runtime also accepts compiled functions.
      compiledCatalog ??= wxmlToJs(resolve("miniprogram"), { wxmlList: [catalogRoute + ".wxml"] });
      renderTemplate = runInNewContext(`(function () { ${compiledCatalog} })()("${catalogRoute}.wxml")`,
        { window: document.defaultView, console }) as string;
    }
    const view = simulate.render(simulate.load({
      template: renderTemplate, data: structuredClone(data), methods: methods as Record<string, (...args: never[]) => unknown>
    }));
    document.body.replaceChildren();
    view.attach(document.body);
    const setData = view.instance.setData.bind(view.instance);
    view.instance.setData = (patch: Record<string, unknown>) => setData(structuredClone(patch));
    network = undefined;
    onLoad.call(view.instance, Object.fromEntries(url.searchParams));
    if (wait) await settle();
    return { view, share: () => onShareAppMessage?.call(view.instance, { from: "button" })?.path };
  }

  async function settle() {
    await simulate.sleep(0);
    let pending: typeof network;
    do {
      pending = network;
      await pending;
      await simulate.sleep(0);
    } while (pending !== network);
  }

  return {
    open, settle, copied, requested: () => requestedUrl, navigation: () => navigation, redirected: () => redirected,
    storage,
    loginCode: (code: string) => { loginCode = code; },
    scanResult: (result: typeof scanResult) => { scanResult = result; },
    requestStatus: (status: number | null) => { requestStatus = status; },
    holdRequests() {
      let resume = () => {};
      requestGate = new Promise<void>(resolve => { resume = resolve; });
      return () => { requestGate = null; resume(); };
    },
    render: () => simulate.sleep(0)
  };
}

const noticeUrl = "https://ybj.hunan.gov.cn/ybj/first113541/firstF/f3113607/202409/t20240919_33458275.html";

export async function checkMiniPricePage(base: string, priceId: string) {
  await withMiniPreview(base, async ({ open, settle, copied, requested }) => {
    const { view, share } = await open(`/${route}?price_id=${priceId}`);
    const text = view.dom?.textContent ?? "";
    assert.match(text, /5896\.00 元\/套/);
    assert.match(text, /湖南省医疗保障局/);
    assert.doesNotMatch(text, /Sheet1\s*·\s*第 5 行\s*·\s*G5/);
    assert.ok(view.querySelector("#share-price"), "已发布价格应提供小程序分享入口");
    assert.equal(share(), `/${route}?price_id=${priceId}`);
    const notice = view.querySelector("#copy-notice");
    assert.equal(view.querySelector("#copy-attachment"), undefined);
    assert.ok(notice);
    notice.dispatchEvent("tap");
    await settle();
    assert.deepEqual(copied, [noticeUrl]);

    const missing = await open(`/${route}?price_id=missing-contract-id`);
    assert.equal(requested(), `${base}/api/v1/prices/missing-contract-id?include_correction=1`);
    assert.match(missing.view.dom?.textContent ?? "", /暂无这条已发布价格/);
    assert.equal(missing.view.querySelector("#copy-notice"), undefined);
  });
}

export async function checkMiniPriceSearch(base: string, priceId: string) {
  await withMiniPreview(base, async ({ open, settle, copied, requested, navigation, redirected }) => {
    const { view } = await open("/" + route);
    const form = view.querySelector("#keyword-search");
    assert.ok(form, "小程序首页应提供关键词搜索表单");
    form.dispatchEvent("submit", { detail: { value: { q: priceId } } });
    await settle();
    assert.equal(navigation(), `/${route}?price_id=${priceId}`, "搜索完整价格编码可直接打开详情");
    for (const q of ["合金-聚乙烯类髋关节产品系统", "天津正天", "合金对聚乙烯髋关节"]) {
      form.dispatchEvent("submit", { detail: { value: { q } } });
      await settle();
      assert.equal(new URL(requested()!).searchParams.get("q"), q);
      assert.match(view.dom?.textContent ?? "", /5896\.00 元\/套/);
    }
    for (const [id, amount, group] of [
      [priceId, "5896.00", "A"],
      ["aj_b9bc5f35d293633e492172797daf37ab", "5907.00", "A"],
      ["aj_ccae1099b7994af9d907259d7004c70e", "5610.00", "B"]
    ]) {
      const card = view.querySelector("#result-" + id)?.dom?.parentElement?.textContent ?? "";
      assert.ok(card.includes(amount + " 元/套"), id);
      assert.ok(card.includes("分组 " + group), id);
    }

    const options = {
      round_id: "GH-HD2024-1", published_group: "A", price_type: "正式中选价",
      pack_quantity: "unknown", unit: "元/套"
    };
    for (const [key, value] of Object.entries(options)) {
      const picker = view.querySelector("#filter-" + key);
      assert.ok(picker, key);
      picker.dispatchEvent("change", { detail: { value: "1" } });
      await settle();
      assert.equal(new URL(requested()!).searchParams.get(key), value);
    }
    const resultsText = view.dom?.textContent ?? "";
    for (const label of ["正式中选价", "A", "湖南省", "包装内数量未核实", "含伴随服务费", "2024-10-15"]) {
      assert.ok(resultsText.includes(label), label);
    }
    assert.match(resultsText, /天津正天/);
    assert.match(resultsText, /嘉思特/);
    assert.match(resultsText, /5907\.00 元\/套/);
    assert.doesNotMatch(resultsText, /5610\.00 元\/套/);
    const result = view.querySelector("#result-" + priceId);
    assert.ok(result);
    result.dispatchEvent("tap");
    await settle();

    const resultPath = navigation();
    assert.ok(resultPath);
    const sender = await open(resultPath);
    assert.ok(sender.view.querySelector("#share-price"));
    const sharePath = sender.share();
    assert.equal(sharePath, `/${route}?price_id=${priceId}`);

    const recipient = await open(sharePath);
    assert.equal(requested(), `${base}/api/v1/prices/${priceId}?include_correction=1`);
    const recipientText = recipient.view.dom?.textContent ?? "";
    assert.ok(recipientText.includes(priceId));
    assert.match(recipientText, /5896\.00 元\/套/);
    assert.match(recipientText, /湖南省医疗保障局/);
    assert.doesNotMatch(recipientText, /Sheet1\s*·\s*第 5 行\s*·\s*G5/);
    for (const [selector, url] of [["#copy-notice", noticeUrl]]) {
      const button = recipient.view.querySelector(selector);
      assert.ok(button);
      button.dispatchEvent("tap");
      await settle();
      assert.equal(copied.at(-1), url);
    }

    for (const [id, key, value] of [
      ["subject", "product_system", "合金-聚乙烯类髋关节产品系统"],
      ["region", "region", "湖南省"],
      ["round", "round_id", "GH-HD2024-1"]
    ]) {
      const { view } = await open(sharePath);
      const button = view.querySelector("#continue-" + id);
      assert.ok(button, id);
      button.dispatchEvent("tap");
      await settle();
      assert.equal(new URL(requested()!).searchParams.get(key), value);
      assert.ok(view.querySelector("#result-" + priceId));
      if (key === "round_id") {
        view.querySelector("#filter-round_id")?.dispatchEvent("change", { detail: { value: "1" } });
        await settle();
        assert.deepEqual(new URL(requested()!).searchParams.getAll("round_id"), [value]);
        assert.ok(view.querySelector("#result-" + priceId), "继续查询时仍可调整同一轮次");
      }
      view.querySelector("#result-" + priceId)?.dispatchEvent("tap");
      await settle();
      assert.equal(navigation(), sharePath);
      assert.equal(redirected(), true, "连续查看详情时应复用当前详情页栈位置");
    }
  });
}

export async function checkMiniCorrection(base: string, originalId: string, correctedId: string) {
  await withMiniPreview(base, async ({ open, settle, navigation }) => {
    const results = await open("/" + route);
    const card = (id: string) => results.view.querySelector("#result-" + id)?.dom?.parentElement?.textContent ?? "";
    assert.match(card(originalId), /已被官方更正.*5896\.00 元\/套/s);
    assert.match(card(correctedId), /官方更正后的价格.*5901\.00 元\/套/s);

    const originalPath = `/${route}?price_id=${originalId}`;
    const correctedPath = `/${route}?price_id=${correctedId}`;
    const original = await open(originalPath);
    assert.equal(original.share(), originalPath, "旧分享继续指向同一价格");
    assert.match(original.view.dom?.textContent ?? "", /已被官方更正.*5896\.00 元\/套/s);
    const successor = original.view.querySelector("#view-corrected-price");
    assert.ok(successor);
    successor.dispatchEvent("tap");
    await settle();
    assert.equal(navigation(), correctedPath);

    const corrected = await open(correctedPath);
    assert.match(corrected.view.dom?.textContent ?? "", /官方更正后的价格.*5901\.00 元\/套/s);
    const previous = corrected.view.querySelector("#view-previous-price");
    assert.ok(previous);
    previous.dispatchEvent("tap");
    await settle();
    assert.equal(navigation(), originalPath);
  });
}

export async function checkMiniSpecFollowup(base: string, priceId: string, specId: string) {
  await withMiniPreview(base, async ({ open, settle, requested }) => {
    const { view: list } = await open("/" + route);
    const specCard = list.querySelector("#result-" + priceId)?.dom?.parentElement?.textContent ?? "";
    for (const label of ["5896.00 元/件", "挂网价", "契约测试地区", "包装内数量 4"]) {
      assert.ok(specCard.includes(label), label);
    }
    assert.match(list.dom?.textContent ?? "", /5907\.00 元\/套/);
    const { view } = await open(`/${route}?price_id=${priceId}`);
    const button = view.querySelector("#continue-subject");
    assert.match(button?.dom?.textContent ?? "", /同品规/);
    button?.dispatchEvent("tap");
    await settle();
    assert.equal(new URL(requested()!).searchParams.get("product_spec_id"), specId);
    const results = view.querySelectorAll(".result-link");
    assert.equal(results.length, 1);
    assert.ok(view.querySelector("#result-" + priceId));
  });
}

export async function checkMiniCatalogPages(base: string, capture?: (name: string, markup: string) => void) {
  const component = "cc20e421-0a13-11ea-99e3-fa163e0a8baf";
  const accessory = "a235dd48-d9fa-11e9-953f-fa163e0a8baf";
  const spec = "7d1c8d5a-da96-11e9-953f-fa163e0a8baf";
  const awardId = "aj_f627116755ca95eb79f372547034d66a";
  const catalog = "/" + catalogRoute;
  await withMiniPreview(base, async ({ open, settle, navigation, requestStatus, holdRequests, render }) => {
    const home = (await open(catalog)).view;
    assert.match(home.querySelector("#systems-entry")?.dom?.textContent ?? "", /按系统查/);
    assert.match(home.querySelector("#products-entry")?.dom?.textContent ?? "", /按产品查/);
    capture?.("mini-home", home.dom!.outerHTML);

    const systems = (await open(catalog + "?mode=systems")).view;
    assert.ok(systems.querySelector("#quote-search"));
    const quotes = (await open("/" + route)).view;
    const keywords = quotes.querySelector("#keyword-search");
    assert.ok(keywords);
    keywords.dispatchEvent("submit", { detail: { value: { q: "天津正天" } } });
    await settle();
    const result = quotes.querySelector("#result-" + awardId);
    assert.ok(result);
    result.dispatchEvent("tap");
    await settle();
    assert.equal(navigation(), "/" + route + "?price_id=" + awardId);

    const price = await open(navigation()!);
    assert.match(price.view.dom?.textContent ?? "", /5896\.00 元\/套/);
    assert.doesNotMatch(price.view.dom?.textContent ?? "", /G2/);
    const related = price.view.querySelector("#catalog-systems");
    assert.ok(related);
    related.dispatchEvent("tap");
    await settle();
    assert.equal(navigation(), catalog + "?mode=price-systems&price_id=" + awardId);
    const reverse = (await open(navigation()!)).view;
    for (let index = 3122; index <= 3129; index++) assert.ok(reverse.querySelector("#system-GH010100" + index));
    capture?.("mini-eight-systems", reverse.dom!.outerHTML);
    reverse.querySelector("#system-GH0101003129")!.dispatchEvent("tap");
    await settle();
    const system = (await open(navigation()!)).view;
    assert.doesNotMatch(system.dom?.textContent ?? "", /第 9734 行/);
    assert.match(system.dom?.textContent ?? "", /产品系统类别计价/);
    assert.doesNotMatch(system.dom?.textContent ?? "", /报价关联依据[\s\S]*J9734/);
    capture?.("mini-system-composition", system.dom!.outerHTML);
    system.querySelector("#member-" + accessory)!.dispatchEvent("tap");
    await settle();
    const accessoryDetail = (await open(navigation()!)).view;
    assert.match(accessoryDetail.dom?.textContent ?? "", /单价未披露/);

    const resume = holdRequests();
    const { view: products } = await open(catalog + "?mode=products", false);
    try {
      await render();
      assert.match(products.querySelector("#catalog-loading")?.dom?.textContent ?? "", /正在查询目录/);
      capture?.("mini-loading", products.dom!.outerHTML);
    } finally {
      resume();
    }
    await settle();
    const search = products.querySelector("#catalog-search");
    assert.ok(search);
    search.dispatchEvent("submit", { detail: { value: { q: component } } });
    await settle();
    products.querySelector("#product-" + component)!.dispatchEvent("tap");
    await settle();
    const detail = (await open(navigation()!)).view;
    const text = detail.dom?.textContent ?? "";
    assert.match(text, /2600\.00 元/);
    assert.match(text, /计价单位未披露/);
    assert.match(text, /适用期未披露/);
    assert.doesNotMatch(text, /AA9734/);
    capture?.("mini-product-price", detail.dom!.outerHTML);
    detail.querySelector("#spec-" + spec)!.dispatchEvent("tap");
    await settle();
    const specification = (await open(navigation()!)).view;
    assert.match(specification.dom?.textContent ?? "", /GB-6 125mm/);
    assert.match(specification.dom?.textContent ?? "", /所属部件报价/);
    assert.doesNotMatch(specification.dom?.textContent ?? "", /AA9734/);

    const missing = (await open(catalog + "?mode=systems&namespace=gh-hd2024-1")).view;
    missing.querySelector("#catalog-search")!.dispatchEvent("submit", { detail: { value: { q: "不存在的系统" } } });
    await settle();
    assert.match(missing.querySelector("#catalog-empty")?.dom?.textContent ?? "", /暂无匹配的已发布系统/);
    capture?.("mini-empty", missing.dom!.outerHTML);

    requestStatus(500);
    const failed = (await open(catalog + "?mode=products")).view;
    assert.match(failed.querySelector("#catalog-error")?.dom?.textContent ?? "", /暂时无法查询目录/);
    capture?.("mini-error", failed.dom!.outerHTML);
    requestStatus(null);
    const missingPrice = (await open(catalog + "?mode=price-systems&price_id=aj_2b2651407659802984f94f371be86e04")).view;
    assert.match(missingPrice.querySelector("#catalog-empty")?.dom?.textContent ?? "", /暂无已核验的具体系统/);
  });
}
