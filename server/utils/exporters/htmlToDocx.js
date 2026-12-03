// [분석보고서 tool] 편집이 끝난 보고서 HTML → .docx.
// markdown 변환기(markdownToDocx)는 글·표만 다뤄서 이미지·수식이 빠졌다. 이 변환기는
// 화면에 보이는 HTML 을 그대로 읽어 다음을 Word 로 옮긴다:
//   - 제목/문단/목록(중첩·번호)/인용/코드, 굵게·기울임·밑줄·위/아래 첨자·링크
//   - 표 (머리글 음영, 병합 셀, 셀 안의 문단·목록·이미지)
//   - 이미지 (data: URI 또는 http(s) 주소) — 크기는 파일 헤더에서 읽는다
//   - 수식: <… data-math="TeX"> 를 Word 수식(분수·제곱근·위/아래 첨자)으로 바꾼다
// 변환하지 못한 이미지·수식은 조용히 빼지 않고, 그 자리에 "[이미지: …]" / 원문 TeX 를 남긴다.
const cheerio = require("cheerio");
const { caBundle } = require("../analysisReport/tlsCa");
const {
  Document,
  Packer,
  Paragraph,
  TextRun,
  ImageRun,
  ExternalHyperlink,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  WidthType,
  ShadingType,
  BorderStyle,
  AlignmentType,
  LevelFormat,
  Math: MathBlock,
  MathRun,
  MathFraction,
  MathSuperScript,
  MathSubScript,
  MathRadical,
} = require("docx");

const MAX_IMG_WIDTH = 560; // px, A4 본문 폭에 맞춘다
const MAX_IMG_BYTES = 12 * 1024 * 1024;
const SKIP_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "link",
  "meta",
  "head",
  "title",
]);
const SKIP_CLASS = /(^|\s)(no-print|toolbar|toc|edit-bar)(\s|$)/;

// ------------------------------------------------------------------ 이미지
function sniffImage(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return {
      type: "png",
      width: buf.readUInt32BE(16),
      height: buf.readUInt32BE(20),
    };
  }
  if (buf.length > 10 && buf.toString("ascii", 0, 3) === "GIF") {
    return {
      type: "gif",
      width: buf.readUInt16LE(6),
      height: buf.readUInt16LE(8),
    };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i += 1;
        continue;
      }
      const marker = buf[i + 1];
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        ![0xc4, 0xc8, 0xcc].includes(marker)
      )
        return {
          type: "jpg",
          width: buf.readUInt16BE(i + 7),
          height: buf.readUInt16BE(i + 5),
        };
      i += 2 + buf.readUInt16BE(i + 2);
    }
    return { type: "jpg", width: 480, height: 320 };
  }
  if (buf.length > 26 && buf.toString("ascii", 0, 2) === "BM")
    return {
      type: "bmp",
      width: buf.readInt32LE(18),
      height: Math.abs(buf.readInt32LE(22)),
    };
  return null;
}

function fetchBuffer(url, redirects = 4) {
  const https = require("https");
  const http = require("http");
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error("잘못된 주소"));
    }
    if (!/^https?:$/.test(u.protocol))
      return reject(new Error("지원하지 않는 주소"));
    (u.protocol === "https:" ? https : http)
      .get(
        u,
        {
          timeout: 12000,
          headers: { "User-Agent": "NEXUS-export/1.0" },
          ...(u.protocol === "https:" ? { ca: caBundle() } : {}),
        },
        (res) => {
          const status = res.statusCode || 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            if (redirects <= 0)
              return reject(new Error("리다이렉트가 너무 많음"));
            return resolve(
              fetchBuffer(
                new URL(res.headers.location, u).toString(),
                redirects - 1
              )
            );
          }
          if (status !== 200) {
            res.resume();
            return reject(new Error(`HTTP ${status}`));
          }
          const chunks = [];
          let size = 0;
          res.on("data", (c) => {
            size += c.length;
            if (size > MAX_IMG_BYTES)
              return res.destroy(new Error("이미지가 너무 큽니다"));
            chunks.push(c);
          });
          res.on("end", () => resolve(Buffer.concat(chunks)));
          res.on("error", reject);
        }
      )
      .on("error", reject)
      .on("timeout", function () {
        this.destroy(new Error("시간 초과"));
      });
  });
}

async function loadImage(src) {
  if (/^data:/i.test(src)) {
    const m = src.match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/i);
    if (!m) throw new Error("data URI 형식 오류");
    return m[2]
      ? Buffer.from(m[3], "base64")
      : Buffer.from(decodeURIComponent(m[3]));
  }
  return fetchBuffer(src);
}

async function imageRun(el, $) {
  const src = ($(el).attr("src") || "").trim();
  const alt = $(el).attr("alt") || "";
  const fallback = () =>
    new TextRun({ text: `[이미지${alt ? `: ${alt}` : ""}]`, italics: true });
  if (!src) return fallback();
  try {
    const data = await loadImage(src);
    const info = sniffImage(data);
    if (!info) return fallback(); // svg 등 Word 가 못 읽는 형식
    const attrW = parseInt($(el).attr("width"), 10);
    const attrH = parseInt($(el).attr("height"), 10);
    let w = attrW || info.width || 480;
    let h =
      attrH ||
      (attrW && info.width
        ? Math.round((attrW * info.height) / info.width)
        : info.height) ||
      320;
    if (w > MAX_IMG_WIDTH) {
      h = Math.round((h * MAX_IMG_WIDTH) / w);
      w = MAX_IMG_WIDTH;
    }
    return new ImageRun({
      type: info.type,
      data,
      transformation: { width: Math.max(w, 8), height: Math.max(h, 8) },
      altText: {
        title: alt || "이미지",
        description: alt || "이미지",
        name: "image",
      },
    });
  } catch (e) {
    console.error("[htmlToDocx] 이미지 변환 실패:", e.message);
    return fallback();
  }
}

// ------------------------------------------------------------------ 수식 (TeX 일부 → Word 수식)
const TEX_SYMBOLS = {
  alpha: "α",
  beta: "β",
  gamma: "γ",
  delta: "δ",
  epsilon: "ε",
  theta: "θ",
  lambda: "λ",
  mu: "μ",
  pi: "π",
  rho: "ρ",
  sigma: "σ",
  tau: "τ",
  phi: "φ",
  omega: "ω",
  Delta: "Δ",
  Sigma: "Σ",
  Omega: "Ω",
  times: "×",
  cdot: "·",
  div: "÷",
  pm: "±",
  le: "≤",
  leq: "≤",
  ge: "≥",
  geq: "≥",
  ne: "≠",
  neq: "≠",
  approx: "≈",
  infty: "∞",
  rightarrow: "→",
  to: "→",
  leftarrow: "←",
  sum: "∑",
  prod: "∏",
  int: "∫",
  "%": "%",
  "&": "&",
  _: "_",
  "{": "{",
  "}": "}",
  " ": " ",
  ",": " ",
  ";": " ",
  quad: "  ",
};

/** TeX 문자열을 토큰 트리로 읽는다. 지원하지 않는 명령은 이름 그대로 글자로 둔다. */
function parseTex(src) {
  let i = 0;
  function group() {
    // 현재 위치가 "{" 라면 짝이 맞는 "}" 까지, 아니면 문자 하나
    if (src[i] === "{") {
      i += 1;
      const inner = sequence("}");
      i += 1;
      return inner;
    }
    if (i >= src.length) return [];
    if (src[i] === "\\") return [command()];
    return [{ t: "text", v: src[i++] }];
  }
  function command() {
    i += 1; // "\"
    let name = "";
    while (i < src.length && /[A-Za-z]/.test(src[i])) name += src[i++];
    if (!name) name = src[i++] || "";
    if (name === "frac" || name === "dfrac") {
      const num = group();
      const den = group();
      return { t: "frac", num, den };
    }
    if (name === "sqrt") return { t: "sqrt", body: group() };
    if (
      name === "text" ||
      name === "mathrm" ||
      name === "mathbf" ||
      name === "operatorname"
    )
      return { t: "text", v: flattenText(group()) };
    if (name === "left" || name === "right") {
      const ch = src[i] === "." ? "" : src[i];
      i += 1;
      return { t: "text", v: ch };
    }
    return { t: "text", v: TEX_SYMBOLS[name] ?? name };
  }
  function flattenText(nodes) {
    return nodes.map((n) => (n.t === "text" ? n.v : "")).join("");
  }
  function sequence(stop) {
    const out = [];
    while (i < src.length && src[i] !== stop) {
      const ch = src[i];
      if (ch === "^" || ch === "_") {
        i += 1;
        const arg = group();
        const base = out.pop() || { t: "text", v: "" };
        out.push({ t: ch === "^" ? "sup" : "sub", base, arg });
      } else if (ch === "{") {
        out.push(...group());
      } else if (ch === "\\") {
        out.push(command());
      } else {
        out.push({ t: "text", v: ch });
        i += 1;
      }
    }
    return out;
  }
  return sequence();
}

function mathChildren(nodes) {
  const out = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push(new MathRun(buf));
    buf = "";
  };
  for (const n of nodes) {
    if (n.t === "text") {
      buf += n.v;
      continue;
    }
    flush();
    if (n.t === "frac")
      out.push(
        new MathFraction({
          numerator: mathChildren(n.num),
          denominator: mathChildren(n.den),
        })
      );
    else if (n.t === "sqrt")
      out.push(new MathRadical({ children: mathChildren(n.body) }));
    else if (n.t === "sup")
      out.push(
        new MathSuperScript({
          children: mathChildren([n.base]),
          superScript: mathChildren(n.arg),
        })
      );
    else if (n.t === "sub")
      out.push(
        new MathSubScript({
          children: mathChildren([n.base]),
          subScript: mathChildren(n.arg),
        })
      );
  }
  flush();
  return out.length ? out : [new MathRun("")];
}

function mathRun(tex) {
  try {
    return new MathBlock({ children: mathChildren(parseTex(String(tex))) });
  } catch (e) {
    console.error("[htmlToDocx] 수식 변환 실패:", e.message);
    return new TextRun({ text: String(tex), italics: true });
  }
}

// ------------------------------------------------------------------ 인라인
const isText = (n) => n.type === "text";
const norm = (s) => s.replace(/\s+/g, " ");

/** 노드 목록을 인라인 런(TextRun·ImageRun·수식·링크)으로. 리스트·표 같은 블록이 섞이면 따로 돌려준다. */
async function inlineRuns($, nodes, style = {}, ctx) {
  const runs = [];
  for (const node of nodes) {
    if (isText(node)) {
      const text = norm(node.data || "");
      if (text) runs.push(new TextRun({ text, ...style }));
      continue;
    }
    if (node.type !== "tag") continue;
    const tag = node.name.toLowerCase();
    if (SKIP_TAGS.has(tag) || SKIP_CLASS.test($(node).attr("class") || ""))
      continue;
    const mathSrc = $(node).attr("data-math");
    if (mathSrc !== undefined) {
      runs.push(mathRun(mathSrc));
      continue;
    }
    if (tag === "br") {
      runs.push(new TextRun({ break: 1 }));
    } else if (tag === "img") {
      runs.push(await imageRun(node, $));
    } else if (tag === "input") {
      const type = ($(node).attr("type") || "").toLowerCase();
      if (type === "checkbox")
        runs.push(
          new TextRun({
            text: $(node).attr("checked") !== undefined ? "☑ " : "☐ ",
            ...style,
          })
        );
    } else if (tag === "a") {
      const href = $(node).attr("href") || "";
      const inner = await inlineRuns(
        $,
        node.children || [],
        { ...style, style: "Hyperlink", color: "0B5F8A", underline: {} },
        ctx
      );
      if (/^https?:/i.test(href))
        runs.push(new ExternalHyperlink({ link: href, children: inner }));
      else runs.push(...inner);
    } else {
      const next = { ...style };
      if (tag === "b" || tag === "strong") next.bold = true;
      if (tag === "i" || tag === "em") next.italics = true;
      if (tag === "u" || tag === "ins") next.underline = {};
      if (tag === "s" || tag === "del" || tag === "strike") next.strike = true;
      if (tag === "sup") next.superScript = true;
      if (tag === "sub") next.subScript = true;
      if (tag === "code" || tag === "kbd" || tag === "samp")
        next.font = "Consolas";
      if (tag === "mark")
        next.shading = { type: ShadingType.CLEAR, fill: "FFF3B0" };
      runs.push(...(await inlineRuns($, node.children || [], next, ctx)));
    }
  }
  return runs;
}

const BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "main",
  "header",
  "footer",
  "aside",
  "nav",
  "figure",
  "figcaption",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "table",
  "pre",
  "blockquote",
  "hr",
  "details",
  "summary",
  "dl",
  "dt",
  "dd",
]);

function hasBlockChild(node) {
  return (node.children || []).some(
    (c) => c.type === "tag" && BLOCK_TAGS.has(c.name.toLowerCase())
  );
}

// ------------------------------------------------------------------ 블록
const HEADINGS = {
  h1: HeadingLevel.HEADING_1,
  h2: HeadingLevel.HEADING_2,
  h3: HeadingLevel.HEADING_3,
  h4: HeadingLevel.HEADING_4,
  h5: HeadingLevel.HEADING_5,
  h6: HeadingLevel.HEADING_6,
};

async function tableBlock($, tableNode, ctx) {
  const rowsEl = $(tableNode).find("tr").toArray();
  const maxCols = Math.max(
    1,
    ...rowsEl.map((tr) =>
      $(tr)
        .children("th,td")
        .toArray()
        .reduce((n, c) => n + (parseInt($(c).attr("colspan"), 10) || 1), 0)
    )
  );
  const rows = [];
  for (const tr of rowsEl) {
    const cells = [];
    for (const cell of $(tr).children("th,td").toArray()) {
      const isHead = cell.name.toLowerCase() === "th";
      const children = await blocks($, cell.children || [], ctx, {
        bold: isHead ? true : undefined,
      });
      const colSpan = Math.min(
        parseInt($(cell).attr("colspan"), 10) || 1,
        maxCols
      );
      const rowSpan = parseInt($(cell).attr("rowspan"), 10) || 1;
      cells.push(
        new TableCell({
          children: children.length ? children : [new Paragraph("")],
          columnSpan: colSpan > 1 ? colSpan : undefined,
          rowSpan: rowSpan > 1 ? rowSpan : undefined,
          shading: isHead
            ? { type: ShadingType.CLEAR, fill: "EAF0F6", color: "auto" }
            : undefined,
          margins: { top: 60, bottom: 60, left: 100, right: 100 },
        })
      );
    }
    if (cells.length)
      rows.push(
        new TableRow({
          children: cells,
          tableHeader: $(tr).parent().is("thead"),
        })
      );
  }
  if (!rows.length) return [];
  return [
    new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows }),
    new Paragraph({ spacing: { after: 120 }, children: [] }),
  ];
}

async function listBlocks($, listNode, ctx, level = 0) {
  const ordered = listNode.name.toLowerCase() === "ol";
  const instance = ordered ? ++ctx.olCount : 0;
  const out = [];
  for (const li of $(listNode).children("li").toArray()) {
    const inlineNodes = (li.children || []).filter(
      (c) => !(c.type === "tag" && ["ul", "ol"].includes(c.name.toLowerCase()))
    );
    const nested = (li.children || []).filter(
      (c) => c.type === "tag" && ["ul", "ol"].includes(c.name.toLowerCase())
    );
    // li 안에 문단 등 블록이 있으면 그 블록들을 쓰고, 아니면 인라인 한 문단으로
    if (hasBlockChild({ children: inlineNodes })) {
      const inner = await blocks($, inlineNodes, ctx);
      out.push(...inner);
    } else {
      const runs = await inlineRuns($, inlineNodes, {}, ctx);
      out.push(
        new Paragraph({
          children: runs.length ? runs : [new TextRun("")],
          ...(ordered
            ? {
                numbering: {
                  reference: "nexus-ol",
                  level: Math.min(level, 4),
                  instance,
                },
              }
            : { bullet: { level: Math.min(level, 4) } }),
          spacing: { after: 60 },
        })
      );
    }
    for (const sub of nested)
      out.push(...(await listBlocks($, sub, ctx, level + 1)));
  }
  return out;
}

/** 노드 목록을 블록(문단·표)들로. 인라인만 이어지는 구간은 한 문단으로 묶는다. */
async function blocks($, nodes, ctx, baseStyle = {}) {
  const out = [];
  let pending = [];
  const flush = async () => {
    if (!pending.length) return;
    const nodesNow = pending;
    pending = [];
    const visible = nodesNow.some(
      (n) =>
        (isText(n) && /\S/.test(n.data || "")) ||
        (n.type === "tag" &&
          (/\S/.test($(n).text()) ||
            n.name.toLowerCase() === "img" ||
            $(n).find("img").length > 0 ||
            $(n).attr("data-math") !== undefined ||
            $(n).find("[data-math]").length > 0))
    );
    if (!visible) return;
    const runs = await inlineRuns($, nodesNow, baseStyle, ctx);
    if (runs.length)
      out.push(new Paragraph({ children: runs, spacing: { after: 120 } }));
  };

  for (const node of nodes) {
    if (node.type !== "tag") {
      if (isText(node)) pending.push(node);
      continue;
    }
    const tag = node.name.toLowerCase();
    if (SKIP_TAGS.has(tag) || SKIP_CLASS.test($(node).attr("class") || ""))
      continue;
    const isBlock = BLOCK_TAGS.has(tag) || tag === "svg";
    if (!isBlock) {
      pending.push(node);
      continue;
    }
    await flush();

    if (HEADINGS[tag]) {
      const runs = await inlineRuns($, node.children || [], baseStyle, ctx);
      if (runs.length)
        out.push(
          new Paragraph({
            heading: HEADINGS[tag],
            children: runs,
            spacing: { before: 200, after: 100 },
          })
        );
    } else if (tag === "table") {
      out.push(...(await tableBlock($, node, ctx)));
    } else if (tag === "ul" || tag === "ol") {
      out.push(...(await listBlocks($, node, ctx)));
    } else if (tag === "hr") {
      out.push(
        new Paragraph({
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 6,
              color: "CCCCCC",
              space: 1,
            },
          },
          children: [],
        })
      );
    } else if (tag === "pre") {
      const text = $(node).text().replace(/\n$/, "");
      for (const line of text.split("\n"))
        out.push(
          new Paragraph({
            children: [
              new TextRun({ text: line || " ", font: "Consolas", size: 20 }),
            ],
            shading: { type: ShadingType.CLEAR, fill: "F3F4F6", color: "auto" },
          })
        );
    } else if (tag === "blockquote") {
      // 인용은 왼쪽 선과 들여쓰기를 가진 문단 하나로 만든다 (안의 문단은 줄바꿈으로 잇는다)
      const runs = await inlineRuns(
        $,
        flattenInline($, node),
        { ...baseStyle, italics: true },
        ctx
      );
      if (runs.length)
        out.push(
          new Paragraph({
            children: runs,
            indent: { left: 360 },
            border: {
              left: {
                style: BorderStyle.SINGLE,
                size: 12,
                color: "9FB6C9",
                space: 8,
              },
            },
            spacing: { after: 120 },
          })
        );
    } else if (tag === "svg") {
      out.push(
        new Paragraph({
          children: [
            new TextRun({
              text: "[도표: 이미지로 바꾸지 못해 생략됨 — 원본 HTML 참조]",
              italics: true,
            }),
          ],
        })
      );
    } else if (
      tag === "p" ||
      tag === "figcaption" ||
      tag === "dt" ||
      tag === "dd" ||
      tag === "summary"
    ) {
      if (hasBlockChild(node))
        out.push(...(await blocks($, node.children || [], ctx, baseStyle)));
      else {
        const runs = await inlineRuns(
          $,
          node.children || [],
          tag === "figcaption" ? { ...baseStyle, italics: true } : baseStyle,
          ctx
        );
        if (runs.length)
          out.push(new Paragraph({ children: runs, spacing: { after: 120 } }));
      }
    } else {
      // div / section / main / header / footer / li 등 컨테이너: 안으로 들어간다
      out.push(...(await blocks($, node.children || [], ctx, baseStyle)));
    }
  }
  await flush();
  return out;
}

function flattenInline($, node) {
  const out = [];
  for (const c of node.children || []) {
    if (c.type === "tag" && ["p", "div"].includes(c.name.toLowerCase())) {
      if (out.length)
        out.push({ type: "tag", name: "br", children: [], attribs: {} });
      out.push(...flattenInline($, c));
    } else out.push(c);
  }
  return out;
}

// ------------------------------------------------------------------ 진입점
/**
 * @param {{title?:string, html:string}} params
 * @returns {Promise<Buffer>}
 */
async function htmlToDocx({ title = "문서", html = "" }) {
  const $ = cheerio.load(String(html), { decodeEntities: true });
  const root = $("body").length ? $("body").get(0) : $.root().get(0);
  const ctx = { olCount: 0 };
  const children = await blocks($, root.children || [], ctx);
  if (!children.length) throw new Error("내려받을 내용이 없습니다.");

  const doc = new Document({
    title: String(title),
    styles: {
      default: { document: { run: { font: "맑은 고딕", size: 21 } } },
      paragraphStyles: [
        {
          id: "Heading1",
          name: "Heading 1",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { size: 36, bold: true, color: "0F2A40" },
        },
        {
          id: "Heading2",
          name: "Heading 2",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { size: 28, bold: true, color: "0B5F8A" },
        },
        {
          id: "Heading3",
          name: "Heading 3",
          basedOn: "Normal",
          next: "Normal",
          quickFormat: true,
          run: { size: 24, bold: true },
        },
      ],
    },
    numbering: {
      config: [
        {
          reference: "nexus-ol",
          levels: [0, 1, 2, 3, 4].map((level) => ({
            level,
            format: LevelFormat.DECIMAL,
            text: `%${level + 1}.`,
            alignment: AlignmentType.START,
            style: {
              paragraph: { indent: { left: 540 + level * 360, hanging: 360 } },
            },
          })),
        },
      ],
    },
    sections: [{ properties: {}, children }],
  });
  return Packer.toBuffer(doc);
}

module.exports = { htmlToDocx, parseTex, sniffImage };
