(() => {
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
