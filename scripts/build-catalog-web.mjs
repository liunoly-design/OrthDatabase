import { readFile } from "node:fs/promises";
import { build } from "esbuild";

await build({
  entryPoints: {
    account: "src/application/web-catalog/account.tsx",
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
    name: "ant-table-scrollbar-nonce",
    setup(builder) {
      builder.onLoad({ filter: /[\\/]@rc-component[\\/]util[\\/](?:es|lib)[\\/]getScrollBarSize\.js$/ }, async ({ path }) => {
        // The Ant Design 6.7.2 scrollbar probe omits the nonce when injecting its temporary rule.
        const source = await readFile(path, "utf8");
        const call = "}`, randomId);";
        if (!source.includes(call)) throw new Error("Review the Ant Design scrollbar CSP adapter after upgrading @rc-component/util");
        const options = "{ csp: { nonce: document.getElementById('catalog-web')?.dataset.styleNonce } }";
        return { contents: source.replace(call, "}`, randomId, " + options + ");"), loader: "js" };
      });
    }
  }]
});
