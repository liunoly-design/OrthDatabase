import { execFile } from "node:child_process";
import { parse, type DefaultTreeAdapterTypes as Html } from "parse5";
import { SaxesParser } from "saxes";
import { fromBuffer, type Entry, type ZipFile } from "yauzl";
import type { PolicyParagraph } from "../contracts/policy-library-v1.d.ts";

type LocatedParagraph = PolicyParagraph & { source_position: string };
type SourceLine = { text: string; position: string; heading?: boolean };
type OriginalFormat = "html" | "pdf" | "docx" | "text" | "markdown";

const maxTextBytes = 2 * 1024 * 1024;
const excluded = new Set([
  "script", "style", "noscript", "template", "iframe", "object", "embed", "canvas",
  "svg", "math", "head", "nav", "aside", "footer", "form", "button", "input", "select", "textarea"
]);
const contentBlocks = new Set(["p", "li", "pre", "blockquote", "tr", "h1", "h2", "h3", "h4", "h5", "h6"]);
const headingText = /^[一二三四五六七八九十]+、.{1,60}$/u;

export class PolicyConversionError extends Error {}

export function policyOriginalFormat(name: string): OriginalFormat | null {
  if (/\.(?:html?(?:\.raw)?)$/i.test(name)) return "html";
  if (/\.pdf$/i.test(name)) return "pdf";
  if (/\.docx$/i.test(name)) return "docx";
  if (/\.md$/i.test(name)) return "markdown";
  if (/\.txt$/i.test(name)) return "text";
  return null;
}

export function validPolicySelector(selector: string) {
  return selector === "" || /^(?:[.#][a-zA-Z_][\w-]*|[a-zA-Z][\w-]*)$/.test(selector);
}

function decode(bytes: Buffer, allowLegacyHtml = false) {
  try {
    const prefix = bytes.subarray(0, 4096).toString("latin1");
    const encoding = allowLegacyHtml && /charset\s*=\s*["']?\s*(?:gb2312|gbk|gb18030)\b/i.test(prefix)
      ? "gb18030" : "utf-8";
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw new PolicyConversionError("无法读取原件文字编码，请核对 UTF-8 或网页声明的 GB 系列编码。");
  }
}

function element(node: Html.Node): node is Html.Element {
  return "tagName" in node;
}

function hiddenAttribute(node: Html.Element) {
  return node.attrs.some(({ name, value }) =>
    name === "hidden" || (name === "aria-hidden" && value.trim().toLowerCase() === "true"));
}

function inlineHidden(node: Html.Element) {
  return node.attrs.some(({ name, value }) =>
    name === "style" && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(value));
}

function htmlLines(bytes: Buffer, selector: string): SourceLine[] {
  const document = parse(decode(bytes, true), { sourceCodeLocationInfo: true, scriptingEnabled: false });
  const candidates: Html.Element[] = [];
  function find(node: Html.ParentNode, query: string) {
    for (const child of node.childNodes) {
      if (!element(child) || excluded.has(child.tagName) || hiddenAttribute(child)) continue;
      const isHidden = inlineHidden(child);
      // An explicit locator may select a text pane behind an official site's PDF tab.
      if (!selector && isHidden) continue;
      const match = query.startsWith("#") ? child.attrs.some(a => a.name === "id" && a.value === query.slice(1))
        : query.startsWith(".") ? child.attrs.some(a => a.name === "class" && a.value.split(/\s+/).includes(query.slice(1)))
        : child.tagName === query;
      if (match && !isHidden) candidates.push(child);
      find(child, query);
    }
  }
  if (selector) find(document, selector);
  else {
    find(document, "article");
    if (!candidates.length) find(document, "main");
  }
  if (candidates.length !== 1) {
    throw new PolicyConversionError("未能唯一定位正文。请核对归档 HTML，填写唯一的正文容器 ID、类名或标签并重试。");
  }
  const lines: SourceLine[] = [];
  let text = "";
  let position = "HTML 第 1 行第 1 列";
  function flush(heading = false) {
    if (text.trim()) lines.push({ text, position, heading });
    text = "";
  }
  function visit(node: Html.Node, insideHeading = false) {
    if (node.nodeName === "#text") {
      const at = node.sourceCodeLocation;
      if (!text.trim() && at) position = `HTML 第 ${at.startLine} 行第 ${at.startCol} 列`;
      text += (node as Html.TextNode).value;
      return;
    }
    if (!element(node) || excluded.has(node.tagName) || hiddenAttribute(node) || inlineHidden(node)) return;
    const block = contentBlocks.has(node.tagName) || ["div", "section", "article", "main"].includes(node.tagName);
    const heading = insideHeading || /^h[1-6]$/.test(node.tagName);
    if (block || node.tagName === "br") flush(insideHeading);
    if (node.tagName === "br") return;
    if (["td", "th"].includes(node.tagName) && text.trim()) text += " | ";
    for (const child of node.childNodes) visit(child, heading);
    if (block) flush(heading);
  }
  visit(candidates[0]);
  flush();
  return lines;
}

function pdfText(bytes: Buffer) {
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) {
    throw new PolicyConversionError("原件没有可识别的 PDF 文件头。");
  }
  return new Promise<string>((resolve, reject) => {
    const child = execFile("pdftotext", ["-enc", "UTF-8", "-", "-"],
      { timeout: 15_000, maxBuffer: maxTextBytes }, (error, stdout) => {
        if (error) reject(new PolicyConversionError("无法读取 PDF 文字层，请核对文件、密码保护及 pdftotext 环境。"));
        else resolve(stdout);
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(bytes);
  });
}

function docxText(bytes: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    const invalid = () => reject(new PolicyConversionError("无法读取 DOCX 正文，请核对文件格式与大小。"));
    fromBuffer(bytes, { lazyEntries: true }, (error: Error | null, zip: ZipFile) => {
      if (error) return invalid();
      zip.on("error", invalid);
      zip.on("end", invalid);
      zip.on("entry", (entry: Entry) => {
        if (entry.fileName !== "word/document.xml") { zip.readEntry(); return; }
        if (entry.uncompressedSize > maxTextBytes) { zip.close(); invalid(); return; }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError || !stream) { zip.close(); invalid(); return; }
          const chunks: Buffer[] = [];
          stream.on("data", (chunk: Buffer) => chunks.push(chunk));
          stream.on("error", () => { zip.close(); invalid(); });
          stream.on("end", () => { zip.close(); resolve(Buffer.concat(chunks)); });
        });
      });
      zip.readEntry();
    });
  });
}

const wordNamespaces = new Set([
  "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  "http://purl.oclc.org/ooxml/wordprocessingml/main"
]);

async function docxLines(bytes: Buffer): Promise<SourceLine[]> {
  const parser = new SaxesParser({ xmlns: true });
  const lines: SourceLine[] = [];
  let text = "";
  let inText = false;
  let paragraph = 0;
  parser.on("doctype", () => { throw new PolicyConversionError("DOCX 正文含不支持的文档类型声明。"); });
  parser.on("opentag", tag => {
    if (!wordNamespaces.has(tag.uri)) return;
    if (tag.local === "t") inText = true;
    if (tag.local === "br" || tag.local === "tab") text += " ";
  });
  parser.on("text", value => { if (inText) text += value; });
  parser.on("closetag", tag => {
    if (!wordNamespaces.has(tag.uri)) return;
    if (tag.local === "t") inText = false;
    if (tag.local === "p") {
      lines.push({ text, position: `DOCX 第 ${++paragraph} 段` });
      text = "";
    }
  });
  try {
    parser.write(decode(await docxText(bytes))).close();
  } catch (error) {
    if (error instanceof PolicyConversionError) throw error;
    throw new PolicyConversionError("DOCX 正文 XML 无效。");
  }
  return lines;
}

function plainLines(text: string, page?: number) {
  return text.split(/\r?\n/).map((value, index): SourceLine => ({
    text: value, position: page === undefined ? `文本第 ${index + 1} 行` : `PDF 第 ${page} 页第 ${index + 1} 行`
  }));
}

function markdownLines(text: string) {
  return plainLines(text).map(part => {
    const heading = /^ {0,3}#{1,6}[ \t]+(.+)$/.exec(part.text);
    return heading ? { ...part, text: heading[1], heading: true } : part;
  });
}

function markdownText(value: string) {
  return value.replace(/[\\<>`*_{}\[\]|]/g, "\\$&").replace(/^(?:[#+-]|\d+[.)])(?=\s)/, "\\$&");
}

export async function convertPolicy(name: string, content: Buffer, selector: string, title: string) {
  const format = policyOriginalFormat(name);
  const parts = format === "html" ? htmlLines(content, selector)
    : format === "pdf" ? (await pdfText(content)).split("\f").flatMap((page, i) => plainLines(page, i + 1))
        : format === "docx" ? await docxLines(content)
    : format === "markdown" ? markdownLines(decode(content)) : plainLines(decode(content));
  const paragraphs: LocatedParagraph[] = [];
  for (const part of parts) {
    const value = part.text.replace(/\s+/gu, " ").replace(/[\u0000-\u001f\u007f]/g, "").trim();
    if (!value || value === title) continue;
    if (paragraphs.length >= 5000) throw new PolicyConversionError("正文段落超出上限，请核对正文容器或精简原件。");
    paragraphs.push({ id: `p-${paragraphs.length + 1}`, heading: !!part.heading || headingText.test(value),
      text: value, source_position: part.position });
  }
  if (!paragraphs.length) throw new PolicyConversionError("原件未提取到可读正文，扫描件需要先提供文字层。");
  const markdown = ["# " + markdownText(title), ...paragraphs.map(p =>
    (p.heading ? "## " : "") + markdownText(p.text)
  )].join("\n\n") + "\n";
  if (Buffer.byteLength(markdown) > maxTextBytes) throw new PolicyConversionError("转换正文超出 2 MiB，请核对原件。");
  return { paragraphs, markdown, converter: `policy-${format}-v1` };
}
