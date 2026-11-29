(() => {
  if (location.hash) {
    for (const link of document.querySelectorAll("[data-guest-auth-links] a[href]")) {
      const url = new URL(link.href);
      const next = url.searchParams.get("next");
      if (!next) continue;
      url.searchParams.set("next", next + location.hash);
      link.href = url.pathname + url.search;
    }
  }
  if (document.body.hasAttribute("data-web-access-page")) {
    window.addEventListener("pageshow", event => {
      if (event.persisted) window.location.reload();
    });
  }
  const status = document.querySelector("[data-search-status]");
  if (!status) return;
  const results = document.querySelector("[data-catalog-results]");
  const displayLoading = () => {
    status.textContent = "正在查询目录…";
    status.hidden = false;
    if (results) results.hidden = true;
  };
  document.querySelector("[data-catalog-search]")?.addEventListener("submit", displayLoading);
  window.addEventListener("pageshow", () => {
    status.hidden = true;
    if (results) results.hidden = false;
    status.textContent = "";
  });
})();
