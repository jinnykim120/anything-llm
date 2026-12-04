// [분석보고서 tool] 편집이 끝난 보고서(iframe 안의 문서)를 Word·PPT 로 내보내기 위한 준비.
// Word 에서 이미지·수식이 빠지는 가장 큰 이유는 화면의 SVG·canvas 가 Word 가 못 읽는 형식이기
// 때문이다 — 여기서 PNG 로 바꿔 data URI 로 넣어 보낸다. 수식은 data-math(TeX) 를 그대로 보낸다.

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("이미지를 읽지 못했습니다."));
    img.src = src;
  });
}

function drawToPng(img, width, height) {
  const scale = 2; // 선명하게
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png");
}

async function svgToPng(svg) {
  const rect = svg.getBoundingClientRect();
  const width = rect.width || Number(svg.getAttribute("width")) || 480;
  const height = rect.height || Number(svg.getAttribute("height")) || 320;
  const clone = svg.cloneNode(true);
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", width);
  clone.setAttribute("height", height);
  clone.setAttribute("style", "color:#14202e"); // 화면 테마와 무관하게 흰 바탕에 진한 글씨로
  const xml = new XMLSerializer().serializeToString(clone);
  const img = await loadImage(
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`
  );
  return { src: drawToPng(img, width, height), width, height };
}

/**
 * iframe 문서를 서버로 보낼 HTML 문자열로 만든다.
 * @returns {Promise<{html:string, converted:number, failed:number}>}
 */
export async function prepareHtmlForWord(doc) {
  const live = doc.getElementById("report") || doc.body;
  const replacements = new Map(); // 원본 요소 → {src,width,height}
  let converted = 0;
  let failed = 0;

  for (const el of live.querySelectorAll("svg, canvas, img")) {
    if (el.closest(".math")) continue; // 수식은 data-math 로 보낸다
    try {
      if (el.tagName.toLowerCase() === "canvas") {
        replacements.set(el, {
          src: el.toDataURL("image/png"),
          width: el.width,
          height: el.height,
        });
      } else if (el.tagName.toLowerCase() === "svg") {
        replacements.set(el, await svgToPng(el));
      } else {
        const src = el.getAttribute("src") || "";
        // data: PNG/JPEG 와 http(s) 주소는 서버가 그대로 읽는다. SVG 나 blob: 은 PNG 로 바꾼다.
        if (/^data:image\/(png|jpe?g|gif|bmp)/i.test(src)) continue;
        if (/^https?:/i.test(src) && !/\.svg(\?|$)/i.test(src)) continue;
        const img = await loadImage(src);
        const w = el.naturalWidth || el.width || img.width;
        const h = el.naturalHeight || el.height || img.height;
        replacements.set(el, {
          src: drawToPng(img, w, h),
          width: w,
          height: h,
        });
      }
      converted += 1;
    } catch {
      failed += 1; // 서버가 "[이미지]" 표시를 남긴다
    }
  }

  const root = doc.documentElement.cloneNode(true);
  const liveAll = [...doc.documentElement.querySelectorAll("svg, canvas, img")];
  const cloneAll = [...root.querySelectorAll("svg, canvas, img")];
  liveAll.forEach((el, i) => {
    const rep = replacements.get(el);
    const target = cloneAll[i];
    if (!rep || !target) return;
    const img = doc.createElement("img");
    img.setAttribute("src", rep.src);
    img.setAttribute("width", Math.round(rep.width));
    img.setAttribute("height", Math.round(rep.height));
    const alt =
      target.getAttribute?.("alt") || target.getAttribute?.("aria-label");
    if (alt) img.setAttribute("alt", alt);
    target.replaceWith(img);
  });
  root
    .querySelectorAll(
      "script, style, link, .toolbar, .editing-hint, .toc, sup.src"
    )
    .forEach((n) => n.remove());
  root
    .querySelectorAll("[contenteditable]")
    .forEach((n) => n.removeAttribute("contenteditable"));
  return {
    html: `<html>${root.querySelector("body").outerHTML}</html>`,
    converted,
    failed,
  };
}

/** 노드의 안쪽 글을 markdown 인라인 서식(굵게·기울임·링크·수식·코드)을 살려 옮긴다. */
function inlineMd(node) {
  let out = "";
  for (const c of node.childNodes) {
    if (c.nodeType === 3) {
      out += c.textContent;
      continue;
    }
    if (c.nodeType !== 1) continue;
    const tag = c.tagName.toLowerCase();
    if (c.hasAttribute?.("data-ref")) {
      out += `[${c.getAttribute("data-ref")}]`; // 출처 태그는 원문 그대로 되돌린다
    } else if (c.hasAttribute?.("data-math")) {
      const tex = c.getAttribute("data-math");
      out += c.classList.contains("display") ? `\n$$${tex}$$\n` : `$${tex}$`;
    } else if (tag === "br") out += " ";
    else if (tag === "input") out += c.checked ? "[x] " : "[ ] ";
    else if (tag === "strong" || tag === "b")
      out += `**${inlineMd(c).trim()}**`;
    else if (tag === "em" || tag === "i") out += `*${inlineMd(c).trim()}*`;
    else if (tag === "code") out += `\`${c.textContent}\``;
    else if (tag === "a" && c.getAttribute("href"))
      out += `[${inlineMd(c).trim()}](${c.getAttribute("href")})`;
    else if (tag === "ul" || tag === "ol" || tag === "table") continue;
    else out += inlineMd(c);
  }
  return out;
}

/**
 * 화면(iframe 문서)에서 손으로 고친 내용까지 반영해 보고서를 markdown 으로 되돌린다.
 * 대화로 이어서 고칠 때와 PPT 만들 때 쓴다.
 */
export function documentToMarkdown(doc) {
  const out = [];
  const title = doc.getElementById("report-title")?.textContent?.trim();
  if (title) out.push(`# ${title}`, "");
  const flat = (el) => inlineMd(el).replace(/\s+/g, " ").trim();

  function table(el) {
    const rows = [...el.querySelectorAll("tr")].map((tr) =>
      [...tr.children].map((c) => flat(c).replace(/\|/g, "\\|"))
    );
    if (!rows.length) return;
    const width = Math.max(...rows.map((r) => r.length));
    const pad = (r) => [...r, ...Array(width - r.length).fill("")];
    out.push(`| ${pad(rows[0]).join(" | ")} |`);
    out.push(`| ${Array(width).fill("---").join(" | ")} |`);
    rows.slice(1).forEach((r) => out.push(`| ${pad(r).join(" | ")} |`));
    out.push("");
  }

  function walk(node, listDepth = 0) {
    for (const el of node.children) {
      const tag = el.tagName.toLowerCase();
      if (el.hasAttribute("data-chart")) {
        // 그래프는 다시 그릴 수 있게 원래 JSON 코드 블록으로 되돌린다.
        out.push("```chart", el.getAttribute("data-chart"), "```", "");
      } else if (/^h[1-6]$/.test(tag)) {
        out.push(`${"#".repeat(Math.min(Number(tag[1]), 4))} ${flat(el)}`, "");
      } else if (tag === "p") {
        const t = inlineMd(el)
          .replace(/[ \t]+/g, " ")
          .trim();
        if (t) out.push(t, "");
      } else if (tag === "ul" || tag === "ol") {
        [...el.children].forEach((li, i) => {
          out.push(
            `${"  ".repeat(listDepth)}${tag === "ol" ? `${i + 1}.` : "-"} ${flat(li)}`
          );
          walk(li, listDepth + 1);
        });
        out.push("");
      } else if (tag === "table") {
        table(el);
      } else if (tag === "blockquote") {
        out.push(`> ${flat(el)}`, "");
      } else if (el.hasAttribute("data-math")) {
        out.push(inlineMd({ childNodes: [el] }), "");
      } else {
        walk(el, listDepth);
      }
    }
  }
  walk(doc.getElementById("report") || doc.body);
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 출처 태그([N3] 등)를 지운 markdown — PPT 처럼 출처를 보이지 않을 산출물에 쓴다. */
export const stripRefTags = (markdown = "") =>
  String(markdown)
    .replace(/\s?\[[NOIWP]\d{1,4}\]/g, "")
    .replace(/[ \t]+\n/g, "\n");

/** 편집 상태를 지운, 저장용 HTML 전체 문자열. */
export function documentToHtml(doc) {
  const root = doc.documentElement.cloneNode(true);
  // 내려받는 파일에는 출처 표시를 넣지 않는다.
  root.querySelectorAll("sup.src, #btn-src").forEach((n) => n.remove());
  root
    .querySelectorAll("[contenteditable]")
    .forEach((n) => n.removeAttribute("contenteditable"));
  root.querySelector("body")?.classList.remove("editing");
  root.querySelector("#btn-edit")?.classList.remove("on");
  const btn = root.querySelector("#btn-edit");
  if (btn) btn.textContent = "편집하기";
  return `<!doctype html>\n${root.outerHTML}`;
}
