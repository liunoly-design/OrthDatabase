(async () => {
  if (document.body.hasAttribute("data-web-access-page")) {
    window.addEventListener("pageshow", event => {
      if (event.persisted) window.location.reload();
    });
  }
  const prefix = "/prices/";
  if (!location.pathname.startsWith(prefix)) return;
  const pricePath = location.pathname.slice(prefix.length).replace(/\/$/, "");
  if (!pricePath) return;

  const status = document.getElementById("status");
  const code = decodeURIComponent(pricePath);
  document.getElementById("price-id").value = code;
  function showFeedback(source, id) {
    const container = document.getElementById("price-feedback");
    container.firstElementChild.href = "/feedback?" + new URLSearchParams({ source, price_id: id });
    container.hidden = false;
  }
  function showStatus(message, kind) {
    status.className = `state state-${kind}`;
    status.textContent = message;
  }
  showStatus("正在查询价格…", "info");

  const subjects = { kit_category: "产品系统类别", kit: "具体产品系统", component: "部件", product_spec: "品规" };

  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  function setSourceLink(id, title, url, hash) {
    const link = document.getElementById(id);
    try {
      const destination = new URL(url);
      if (destination.protocol === "https:" && !destination.username && !destination.password) {
        if (hash) destination.hash = hash;
        link.textContent = title;
        link.href = destination.href;
        link.hidden = false;
        return;
      }
    } catch {
      // Keep the title readable when the source URL is malformed.
    }
    link.replaceWith(document.createTextNode(title));
  }

  try {
    const response = await fetch(`/api/v1/prices/${pricePath}?include_correction=1`);
    if (response.status === 404) {
      showStatus("暂无这条已发布价格，请核对编码。", "info");
      showFeedback("price-code", code);
      return;
    }
    if (!response.ok) throw new Error("Price query failed");
    const price = await response.json();
    const { source } = price;
    const from = price.effective_from ? `自 ${price.effective_from} 起` : "起始日期未确认";
    const until = price.effective_to ? `，截至 ${price.effective_to}（不含当日）` : "";

    setText("original-price-code", price.price_id);
    setText("price-type", price.price_type);
    setText("amount", `${price.amount} ${price.unit}`);
    setText("product", price.product_system);
    setText("applicant", price.applicant);
    setText("subject-kind", subjects[price.subject_kind] ?? "未披露");
    const nationalAward = price.region === "全国" && price.price_type === "正式中选价";
    if (nationalAward) {
      setText("region-label", "发布范围");
      document.getElementById("national-execution").hidden = false;
      if (price.round_id) {
        const link = document.getElementById("local-execution-link");
        link.href = "/procurement?" + new URLSearchParams({ round_id: price.round_id });
        link.hidden = false;
      }
    } else if (price.round_id && price.region) {
      const policy = document.getElementById("regional-policy");
      policy.firstElementChild.href = "/procurement?" + new URLSearchParams({ round_id: price.round_id, region: price.region });
      policy.hidden = false;
    }
    setText("region", nationalAward ? "全国（国采中选结果）" : (price.region || "未披露"));
    setText("effective-period", from + until);
    setText("service-fee", price.service_fee_basis);
    setText("publisher", source.publisher);
    setSourceLink("notice", source.notice_title, source.notice_url);
    const provenance = document.getElementById("quote-provenance");
    provenance.href = "/catalog/quotes/" + encodeURIComponent(price.price_id);
    provenance.hidden = false;
    setText("round", price.round_id || "未披露");
    if (price.supersedes_price_id || price.superseded_by_price_id) {
      const previous = document.getElementById("previous-price");
      const next = document.getElementById("corrected-price");
      if (price.supersedes_price_id) {
        previous.href = "/prices/" + encodeURIComponent(price.supersedes_price_id);
        previous.hidden = false;
      }
      if (price.superseded_by_price_id) {
        next.href = "/prices/" + encodeURIComponent(price.superseded_by_price_id);
        next.hidden = false;
        setText("price-business-status", "已被官方更正");
      }
    }
    if (price.subject_kind === "kit" && price.kit_version_id) {
      const systemCode = document.getElementById("price-system-code");
      systemCode.textContent = "产品系统编码 " + price.kit_version_id;
      systemCode.hidden = false;
    }
    if (price.subject_kind === "kit_category" && price.round_id !== "GH-HD2022-1") {
      const systems = document.getElementById("catalog-systems");
      systems.firstElementChild.href = `/catalog/prices/${encodeURIComponent(price.price_id)}/systems`;
      systems.hidden = false;
    }
    document.getElementById("price-detail").hidden = false;
    status.textContent = "";
    showFeedback("price", price.price_id);
  } catch {
    showStatus("暂时无法查询，请重试。", "error");
  }
})();
