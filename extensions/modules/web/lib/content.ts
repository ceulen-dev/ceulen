// ponytail: vendored from @bacnh85/pi-web 0.17.8
// Readable content extraction using JSDOM + Readability + Turndown.

import { createRequire } from "node:module";
import { isLocalUrl } from "./chrome";
import { signalWithTimeout } from "./retry";

const require = createRequire(import.meta.url);

export interface ReadableContentDeps {
  Readability: any;
  JSDOM: any;
  TurndownService: any;
  gfm: unknown;
}

export function loadReadableContentDependencies(): ReadableContentDeps {
  try {
    return {
      // ceulen: vendored in ./vendor/ (see AGENTS.md) — only jsdom +
      // gemini-reverse remain real dependencies (un-vendorable engines).
      Readability: require("../vendor/readability/index.js").Readability,
      JSDOM: require("jsdom").JSDOM,
      TurndownService: require("../vendor/turndown/turndown.cjs.js"),
      gfm: require("../vendor/turndown-plugin-gfm/turndown-plugin-gfm.cjs.js").gfm,
    };
  } catch (error: any) {
    throw new Error(
      `Readable content extraction dependencies are missing. Install ceulen dependencies with \`npm install\` in the ceulen package directory, or install the package with Pi so runtime dependencies are installed. Original error: ${error?.message || error}`,
    );
  }
}

export function htmlToMarkdown(html: string, deps = loadReadableContentDependencies()): string {
  const turndown = new deps.TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  turndown.use(deps.gfm as any);
  turndown.addRule("removeEmptyLinks", {
    filter: (node: any) => node.nodeName === "A" && !node.textContent?.trim(),
    replacement: () => "",
  });
  return turndown
    .turndown(html)
    .replace(/\[\\?\[\s*\\?\]\]\([^)]*\)/g, "")
    .replace(/ +/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/\s+\./g, ".")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function fetchReadableContent(
  url: string,
  timeoutMs = 15000,
  signal?: AbortSignal,
): Promise<{ title: string; markdown: string }> {
  // SSRF guard: model-supplied URLs must never reach loopback/metadata
  // endpoints, and fetch follows redirects by default — follow manually and
  // re-validate each hop (imageapi.ts downloadImage pattern).
  let current = url;
  for (let hop = 0; ; hop++) {
    if (hop > 3) throw new Error("too many content redirects");
    if (isLocalUrl(current)) throw new Error(`content host is private/loopback (SSRF-guarded): ${current}`);
    const response = await fetch(current, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      redirect: "manual",
      signal: signalWithTimeout(timeoutMs, signal),
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const loc = response.headers.get("location");
      if (!loc) throw new Error(`content redirect ${response.status} without a location header`);
      current = new URL(loc, current).toString();
      continue;
    }
    return await readExtractResponse(response, current);
  }
}

const MAX_CONTENT_BYTES = 10 * 1024 * 1024; // 10 MiB hard cap against OOM

async function readTextBounded(response: Response, maxBytes = MAX_CONTENT_BYTES): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response body exceeded ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Response body exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString("utf8");
}

async function readExtractResponse(
  response: Response,
  url: string,
): Promise<{ title: string; markdown: string }> {
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  // Raw text/JSON payloads (raw.githubusercontent.com, JSON APIs) — Readability
  // shreds them to nothing. Pass through verbatim. text/html and text/xml keep
  // the Readability path — they're ordinary web pages. Session mining: 9/40
  // static extract failures were raw-text/JSON shapes.
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if ((contentType.startsWith("text/") && contentType !== "text/html" && contentType !== "text/xml") || contentType === "application/json") {
    const body = await readTextBounded(response);
    const markdown = contentType === "application/json" ? "```json\n" + body + "\n```" : body;
    return { title: "", markdown: markdown.slice(0, 20000) };
  }
  const html = await readTextBounded(response);
  const deps = loadReadableContentDependencies();
  const dom = new deps.JSDOM(html, { url });
  try {
    const article = new deps.Readability(dom.window.document).parse();
    if (article?.content) {
      return { title: article.title || "", markdown: htmlToMarkdown(article.content, deps) };
    }
  } finally {
    dom.window.close();
  }
  // Fallback: strip non-content elements and use main/article/body
  const fallbackDoc = new deps.JSDOM(html, { url });
  try {
    const doc = fallbackDoc.window.document;
    doc.querySelectorAll("script, style, noscript, nav, header, footer, aside").forEach((el: any) => el.remove());
    const title = doc.querySelector("title")?.textContent?.trim() || "";
    const main = doc.querySelector("main, article, [role='main'], .content, #content") || doc.body;
    const fallbackHtml = main?.innerHTML || "";
    if (fallbackHtml.trim().length <= 100) throw new Error("Could not extract readable content from this page.");
    return { title, markdown: htmlToMarkdown(fallbackHtml, deps) };
  } finally {
    fallbackDoc.window.close();
  }
}
