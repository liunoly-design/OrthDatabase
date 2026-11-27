(async () => {
  const prefix = "/prices/";
  if (!location.pathname.startsWith(prefix)) return;
  const pricePath = location.pathname.slice(prefix.length).replace(/\/$/, "");
  if (!pricePath) return;

  const status = document.getElementById("status");
  document.getElementById("price-id").value = decodeURIComponent(pricePath);
  function showStatus(message, kind) {
    status.className = `state state-${kind}`;
    status.textContent = message;
  }
  showStatus("正在查询价格…", "info");

  const subjects = { kit_category: "产品系统类别", kit: "具体产品系统", product_spec: "品规" };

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
    const response = await fetch(`/api/v1/prices/${pricePath}`);
    if (response.status === 404) {
      showStatus("暂无这条已发布价格，请核对编码。", "info");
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
    setText("location", `${source.sheet_name} · 第 ${source.row_number} 行 · ${source.price_cell}`);
    setSourceLink("notice", source.notice_title, source.notice_url);
    setSourceLink("attachment", source.attachment_title, source.attachment_url);
    const localAward = source.local_award_reference;
    if (localAward) {
      setSourceLink("local-award-link", localAward.title, localAward.url, `page=${localAward.page}`);
      setText("local-award-location", `PDF第${localAward.page}页序号${localAward.serial_number}`);
      document.getElementById("local-award-evidence").hidden = false;
    }
    if (price.subject_kind === "kit_category" || price.subject_kind === "kit") {
      const systems = document.getElementById("catalog-systems");
      systems.firstElementChild.href = `/catalog/prices/${encodeURIComponent(price.price_id)}/systems`;
      systems.hidden = false;
    }
    document.getElementById("price-detail").hidden = false;
    status.textContent = "";
  } catch {
    showStatus("暂时无法查询，请重试。", "error");
  }
})();
