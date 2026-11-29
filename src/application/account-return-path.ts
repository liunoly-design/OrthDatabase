const continuationPages = new Set([
  "/", "/account", "/account/access", "/analysis", "/catalog/search", "/catalog/systems", "/catalog/products",
  "/catalog/quotes", "/catalog/provincial-prices", "/catalog/provincial-prices/compare", "/policies", "/prices", "/procurement", "/topics"
]);
const continuationDetails = [
  /^\/catalog\/archive\/(?:system|component|product_spec|udi)\/[^/]+\/[^/]+\/?$/,
  /^\/catalog\/entities\/(?:enterprise|registration|insurance)\/[^/]+\/?$/,
  /^\/catalog\/provincial-prices\/pp_[a-f0-9]{64}\/?$/,
  /^\/catalog\/quotes\/[^/]+\/?$/,
  /^\/catalog\/systems\/[^/]+\/[^/]+\/?$/,
  /^\/catalog\/products\/(?:component|product_spec)\/[^/]+\/[^/]+\/?$/,
  /^\/catalog\/prices\/[^/]+\/systems\/?$/,
  /^\/policies\/[0-9a-f-]{36}(?:\/versions\/[0-9a-f-]{36})?\/?$/i,
  /^\/prices\/[^/]+\/?$/
];
const invalidChars = /[\\\p{Cc}\p{Cf}]/u;

export function accountReturnPath(value: unknown) {
  if (typeof value !== "string" || value.length > 4096 || !value.startsWith("/") || value.startsWith("//")
      || invalidChars.test(value)) return null;

  const path = value.split(/[?#]/, 1)[0];
  // Reject dot segments and encoded control characters before checking the destination.
  try {
    for (const segment of path.split("/")) {
      const decoded = decodeURIComponent(segment);
      if (decoded === "." || decoded === ".." || invalidChars.test(decoded)) return null;
    }
    if (invalidChars.test(decodeURIComponent(value))) return null;
  } catch {
    return null;
  }

  if (!continuationPages.has(path) && !continuationDetails.some(pattern => pattern.test(path))) return null;
  return value;
}

export function accountReturnSuffix(value: unknown) {
  const path = accountReturnPath(value);
  return path ? "?" + new URLSearchParams({ next: path }) : "";
}
