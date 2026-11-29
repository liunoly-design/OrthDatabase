import { readFile } from "node:fs/promises";
import { build } from "esbuild";

await build({
  entryPoints: {
    account: "src/application/web-catalog/account.tsx",
    access: "src/application/web-catalog/access-admin.tsx",
    catalog: "src/application/web-catalog/index.tsx",
    policies: "src/application/web-catalog/policies.tsx",
    analysis: "src/application/web-catalog/analysis.tsx"
  },
  bundle: true,
  minify: true,
  target: "es2022",
  jsx: "automatic",
  outdir: "src/application/public/catalog-web",
  logLevel: "info",
  plugins: [{
    name: "ant-csp-nonce",
    setup(builder) {
      const nonce = "{ csp: { nonce: document.getElementById('catalog-web')?.dataset.styleNonce } }";
      builder.onLoad({ filter: /[\\/]@rc-component[\\/]util[\\/](?:es|lib)[\\/]getScrollBarSize\.js$/ }, async ({ path }) => {
        // The Ant Design 6.7.2 scrollbar probe omits the nonce when injecting its temporary rule.
        const source = await readFile(path, "utf8");
        const call = "}`, randomId);";
        if (!source.includes(call)) throw new Error("Review the Ant Design scrollbar CSP adapter after upgrading @rc-component/util");
        return { contents: source.replace(call, "}`, randomId, " + nonce + ");"), loader: "js" };
      });
      builder.onLoad({ filter: /[\\/]@rc-component[\\/]portal[\\/](?:es|lib)[\\/]useScrollLocker\.js$/ }, async ({ path }) => {
        // The modal portal inserts its temporary body scroll lock outside ConfigProvider.
        const source = await readFile(path, "utf8");
        const call = "}`, id);";
        if (!source.includes(call)) throw new Error("Review the Ant Design modal CSP adapter after upgrading @rc-component/portal");
        return { contents: source.replace(call, "}`, id, " + nonce + ");"), loader: "js" };
      });
    }
  }]
});
