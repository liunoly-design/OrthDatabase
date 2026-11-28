import { escapeHtml as h } from "../http.ts";

export function operationsPage(title: string, content: string, script?: string) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${h(title)} · 骨科集采</title>
<style>
  /* JieLabVI 3.0.0 · 80b8c697dc222e0de09b91055b076944e602e73f · light */
  :root { color-scheme: light; color: #1e293b; background: #f8fafc; font: 16px/1.55 system-ui, sans-serif }
  body { margin: 0 } header { background: #fff; border-bottom: 1px solid #ccd8e7 }
  header div { max-width: 72rem; margin: auto; display: flex; align-items: center; gap: .75rem }
  header img { width: 84px; height: auto; padding: 14px; display: block }
  main { max-width: 72rem; margin: auto; padding: 1.5rem 1rem 3rem; box-sizing: border-box }
  h1, h2 { line-height: 1.25 } h1 { margin-block: .85rem 1.25rem } h2 { font-size: 1.2rem }
  a { color: #286bcc; text-underline-offset: .18em } a:hover { color: #1c58b0 }
  section { background: #fff; border: 1px solid #ccd8e7; border-radius: .7rem; padding: 1rem; margin-block: 1rem }
  section > :first-child { margin-top: 0 }
  dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .4rem 1.2rem }
  dt { font-weight: 600 } dd { margin: 0; overflow-wrap: anywhere }
  button, input, select { font: inherit; border-radius: .4rem; padding: .45rem .7rem }
  button { background: #286bcc; color: #fff; border: 1px solid #286bcc; cursor: pointer }
  button:hover { background: #1c58b0 } button:active { background: #15468e } button:disabled { opacity: .7; cursor: wait }
  select, input { color: inherit; background: #fff; border: 1px solid #71839b; box-sizing: border-box; max-width: 100% }
  :focus-visible { outline: 2px solid #286bcc; outline-offset: 3px }
  .muted, small { color: #5a6a7f } .failure { color: #b42332 }
  .table { overflow: auto } table { width: 100%; min-width: 33rem; border-collapse: collapse }
  th, td { padding: .65rem .5rem; border-bottom: 1px solid #ccd8e7; vertical-align: top; text-align: start }
  th:first-child, td:first-child { white-space: nowrap } code { overflow-wrap: anywhere }
  form label:not([hidden]) { display: block; margin-bottom: .75rem } label span { display: block; font-weight: 600 }
  form button { margin-top: .25rem } [role="status"]:empty { display: none }
  @media (max-width: 37rem) { dl { grid-template-columns: 1fr; gap: .2rem } dd { margin-bottom: .35rem } }
</style>${script ? `<script src="${h(script)}" defer></script>` : ""}</head><body>
<header><div><img src="/ops/monitor/wordmark.svg" alt="Jie Lab"><strong>骨科集采运营</strong></div></header>
<main>${content}</main></body></html>`;
}
