// [분석보고서 tool] 보고서 markdown → 단일 HTML 파일.
// 목차(섹션 링크) · 카드형 섹션 · 가로로 스크롤되는 표 · 상단 "내부 분석 자료" 배너 ·
// 편집하기 / PDF 저장 / HTML 저장 버튼을 한 파일에 담는다 (인터넷 없이도 편집·저장 가능).
// 모바일 폭에서는 목차가 본문 위로 올라온다.
import MarkdownIt from "markdown-it";
import katex from "katex";
import { chartToSvg } from "./chartSvg";

const md = new MarkdownIt({ html: false, linkify: true, breaks: false });

// ```chart 코드 블록은 그래프로 그린다. JSON 이 어긋나면 일반 코드 블록으로 둔다.
const defaultFence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (token.info.trim() === "chart") {
    try {
      const spec = JSON.parse(token.content);
      const svg = chartToSvg(spec);
      if (svg)
        return `<figure class="chart" data-chart="${esc(JSON.stringify(spec))}">${svg}${
          spec.title ? `<figcaption>${esc(spec.title)}</figcaption>` : ""
        }</figure>\n`;
    } catch {
      /* 아래에서 코드 블록으로 보여 준다 */
    }
  }
  return defaultFence(tokens, idx, options, env, self);
};

const KATEX_CSS =
  "https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css";

function esc(text = "") {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function plain(html = "") {
  return String(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// $$…$$ 와 $…$ 수식을 KaTeX 로 그리되, 금액("$5")과 헷갈리지 않도록 수식 기호가 든 것만 바꾼다.
const MATH_HINT = /[\\^_=]|\\frac|\\sqrt/;
function extractMath(markdown) {
  const store = [];
  const keep = (tex, display) => {
    store.push({ tex: tex.trim(), display });
    return `@@MATH${store.length - 1}@@`;
  };
  let text = String(markdown || "").replace(/\$\$([\s\S]+?)\$\$/g, (_, t) =>
    keep(t, true)
  );
  text = text.replace(/\$([^$\n]+?)\$/g, (m, t) =>
    MATH_HINT.test(t) ? keep(t, false) : m
  );
  return { text, store };
}

function restoreMath(html, store) {
  return html.replace(/@@MATH(\d+)@@/g, (_, i) => {
    const m = store[Number(i)];
    if (!m) return "";
    let rendered;
    try {
      rendered = katex.renderToString(m.tex, {
        throwOnError: false,
        displayMode: m.display,
      });
    } catch {
      rendered = esc(m.tex);
    }
    return `<span class="math${m.display ? " display" : ""}" data-math="${esc(m.tex)}">${rendered}</span>`;
  });
}

// [N3] 같은 출처 태그를 작은 위첨자로 바꾼다. 마우스를 올리면(또는 눌러 보면) 출처가 뜬다.
// 태그 바깥(속성 안)은 건드리지 않도록 HTML 태그 사이의 글에서만 바꾼다.
const REF_TAG = /\[([NOIWP]\d{1,4})\]/g;
function refTip(id, ref) {
  if (!ref)
    return `<span class="tip"><span class="tipbox"><b>${id}</b> 출처 정보를 찾을 수 없습니다</span></span>`;
  const head = [ref.side, ref.t, ref.org, ref.date]
    .filter(Boolean)
    .map(esc)
    .join(" · ");
  const link = ref.link
    ? `<a href="${esc(ref.link)}" target="_blank" rel="noopener noreferrer">${esc(ref.link.length > 70 ? ref.link.slice(0, 70) + "…" : ref.link)}</a>`
    : "";
  return `<span class="tip"><span class="tipbox"><span class="tip-head">${head}</span><span class="tip-title">${esc(ref.title || "")}</span>${link}</span></span>`;
}
function withSources(html, refs = {}) {
  return html
    .split(/(<[^>]*>)/)
    .map((part) =>
      part.startsWith("<")
        ? part
        : part.replace(
            REF_TAG,
            (_, id) =>
              `<sup class="src${refs[id]?.side === "자사" ? " own" : ""}" data-ref="${id}" contenteditable="false" tabindex="0">${id.slice(1)}${refTip(id, refs[id])}</sup>`
          )
    )
    .join("");
}

function decorate(html) {
  return html
    .replace(/<table>/g, '<div class="tbl"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .replace(
      /<li>\[ \] /g,
      '<li class="task"><input type="checkbox" disabled /> '
    )
    .replace(
      /<li>\[x\] /gi,
      '<li class="task"><input type="checkbox" checked disabled /> '
    );
}

const CSS = `
  :root {
    --bg:#f4f6f9; --surface:#fff; --ink:#14202e; --ink-2:#44556a; --ink-3:#75869a; --line:#dde3ea;
    --soft:#eaf0f6; --accent:#0b5f8a; --accent-ink:#fff; --hero-bg:#0f2a40; --hero-ink:#f1f6fa; --hero-sub:#9fb6c9;
    --warn-bg:#7a1f14; --warn-ink:#fff4f1;
    --font:"Noto Sans KR","Malgun Gothic","Apple SD Gothic Neo",system-ui,sans-serif;
  }
  @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) {
    --bg:#0d151e; --surface:#141f2b; --ink:#e6edf4; --ink-2:#a9b8c8; --ink-3:#7b8ca0; --line:#263444;
    --soft:#1b2938; --accent:#5db6e8; --accent-ink:#08202f; --hero-bg:#0a1823; --warn-bg:#5a1710; color-scheme: dark; } }
  * { box-sizing: border-box; }
  html { scroll-behavior: smooth; }
  body { margin:0; background:var(--bg); color:var(--ink); font-family:var(--font); font-size:15px; line-height:1.7; }
  .banner { position:sticky; top:0; z-index:30; background:var(--warn-bg); color:var(--warn-ink); text-align:center;
    font-size:13px; font-weight:700; letter-spacing:.02em; padding:7px 12px; }
  .toolbar { position:fixed; right:16px; bottom:16px; z-index:40; display:flex; gap:8px; flex-wrap:wrap; justify-content:flex-end; }
  .toolbar button { font:inherit; font-size:13px; font-weight:700; border:1px solid var(--line); background:var(--surface);
    color:var(--ink); padding:9px 14px; border-radius:99px; cursor:pointer; box-shadow:0 6px 18px -8px rgba(8,24,40,.45); }
  .toolbar button:hover { border-color:var(--accent); color:var(--accent); }
  .toolbar button.on { background:var(--accent); color:var(--accent-ink); border-color:var(--accent); }
  .hero { background:var(--hero-bg); color:var(--hero-ink); padding:44px 20px 40px; }
  .wrap { max-width:1180px; margin:0 auto; }
  .hero .meta { font-size:12.5px; color:var(--hero-sub); letter-spacing:.05em; }
  .hero h1 { margin:12px 0 0; font-size:clamp(24px,4.2vw,38px); line-height:1.3; font-weight:700; }
  .layout { display:grid; grid-template-columns:230px minmax(0,1fr); gap:28px; padding:28px 20px 90px; align-items:start; }
  .toc { position:sticky; top:52px; background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:14px 16px; font-size:13.5px; }
  .toc b { display:block; font-size:12px; letter-spacing:.08em; color:var(--ink-3); margin-bottom:8px; }
  .toc a { display:block; color:var(--ink-2); text-decoration:none; padding:5px 0; line-height:1.4; }
  .toc a:hover { color:var(--accent); }
  main { min-width:0; display:flex; flex-direction:column; gap:20px; }
  section { background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:24px 28px; min-width:0; scroll-margin-top:56px; }
  section > h2 { margin:0 0 14px; font-size:20px; line-height:1.4; padding-bottom:10px; border-bottom:2px solid var(--accent); }
  section h3 { font-size:16.5px; margin:22px 0 8px; }
  section h4 { font-size:15px; margin:18px 0 6px; color:var(--ink-2); }
  p { margin:0 0 12px; }
  ul, ol { padding-left:22px; margin:0 0 12px; } li { margin:3px 0; } li.task { list-style:none; margin-left:-18px; }
  blockquote { margin:0 0 12px; padding:8px 14px; border-left:4px solid var(--accent); background:var(--soft); color:var(--ink-2); }
  code { background:var(--soft); padding:1px 5px; border-radius:4px; font-size:.92em; }
  .tbl { overflow-x:auto; border:1px solid var(--line); border-radius:10px; margin:0 0 14px; -webkit-overflow-scrolling:touch; }
  table { border-collapse:collapse; width:100%; min-width:520px; font-size:14px; }
  th { text-align:left; background:var(--soft); color:var(--ink-2); padding:9px 12px; font-size:12.5px; white-space:nowrap; }
  td { padding:10px 12px; border-top:1px solid var(--line); vertical-align:top; line-height:1.55; }
  figure.chart { margin:0 0 16px; border:1px solid var(--line); border-radius:10px; padding:14px 16px 10px; background:var(--surface); overflow-x:auto; }
  figure.chart svg { display:block; width:100%; min-width:420px; height:auto; color:var(--ink); }
  figure.chart figcaption { margin-top:6px; font-size:13px; font-weight:700; color:var(--ink-2); }
  sup.src { position:relative; display:inline-block; margin:0 1px; padding:0 4px; font-size:10.5px; line-height:1.5; font-weight:700;
    color:var(--accent); background:var(--soft); border-radius:4px; cursor:help; vertical-align:super; user-select:none; }
  sup.src.own { color:#9a5b00; background:#fbf0dc; }
  sup.src .tip { display:none; position:fixed; z-index:60; padding-top:6px; width:min(320px,86vw); font-weight:400; font-size:12.5px; line-height:1.5; color:var(--ink); text-align:left; cursor:auto; user-select:text; }
  sup.src:hover .tip, sup.src:focus .tip, sup.src:focus-within .tip { display:block; }
  sup.src .tipbox { display:block; background:var(--surface); border:1px solid var(--line); border-radius:8px; padding:9px 11px; box-shadow:0 10px 28px -10px rgba(8,24,40,.5); }
  sup.src .tip-head { display:block; font-size:11.5px; font-weight:700; color:var(--ink-3); }
  sup.src .tip-title { display:block; margin-top:2px; word-break:keep-all; }
  sup.src .tip a { display:block; margin-top:4px; font-size:11.5px; color:var(--accent); word-break:break-all; }
  body.nosrc sup.src { display:none; }
  pre { overflow-x:auto; background:var(--soft); padding:10px 12px; border-radius:8px; font-size:13px; }
  .math.display { display:block; text-align:center; margin:10px 0; overflow-x:auto; }
  img, svg { max-width:100%; height:auto; }
  [contenteditable="true"] { outline:2px dashed var(--accent); outline-offset:4px; border-radius:4px; }
  .editing-hint { display:none; position:fixed; left:16px; bottom:16px; z-index:40; background:var(--accent); color:var(--accent-ink);
    font-size:12.5px; font-weight:700; padding:8px 14px; border-radius:99px; }
  body.editing .editing-hint { display:block; }
  @media (max-width: 860px) {
    .layout { grid-template-columns:1fr; padding:18px 14px 100px; }
    .toc { position:static; order:-1; }
    section { padding:18px 16px; }
  }
  @media print {
    body { background:#fff; }
    .banner { position:static; }
    .toolbar, .editing-hint, sup.src { display:none !important; }
    .layout { grid-template-columns:1fr; padding:0 12px; }
    .toc { display:none; }
    section { break-inside:avoid-page; border-radius:0; }
    * { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  }
`;

// 파일 안에 들어가는 스크립트 — 편집 모드 전환, PDF(인쇄), HTML 저장.
const SCRIPT = `
(function(){
  var body = document.body;
  var editBtn = document.getElementById('btn-edit');
  var targets = [document.getElementById('report'), document.getElementById('report-title')];
  function setEditing(on){
    targets.forEach(function(el){ if(el){ if(on) el.setAttribute('contenteditable','true'); else el.removeAttribute('contenteditable'); }});
    body.classList.toggle('editing', on);
    editBtn.classList.toggle('on', on);
    editBtn.textContent = on ? '편집 끝내기' : '편집하기';
  }
  editBtn.addEventListener('click', function(){ setEditing(!body.classList.contains('editing')); });
  var rep = document.getElementById('report');
  if (rep) rep.addEventListener('input', function(){ body.setAttribute('data-dirty','1'); });
  document.getElementById('btn-pdf').addEventListener('click', function(){ window.print(); });
  var srcBtn = document.getElementById('btn-src');
  if (srcBtn) srcBtn.addEventListener('click', function(){
    var off = body.classList.toggle('nosrc');
    srcBtn.classList.toggle('on', !off);
    srcBtn.textContent = off ? '출처 보기' : '출처 숨기기';
  });
  // 표 안에서도 잘리지 않도록 마우스를 올린 출처 말풍선은 화면 기준으로 놓는다.
  function placeTip(e){
    var sup = e.target && e.target.closest ? e.target.closest('sup.src') : null;
    if (!sup) return;
    var tip = sup.querySelector('.tip'); if (!tip) return;
    var r = sup.getBoundingClientRect();
    var w = Math.min(320, window.innerWidth * 0.86);
    tip.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + 'px';
    var below = r.bottom + 6 + 120 < window.innerHeight;
    tip.style.top = below ? (r.bottom - 6) + 'px' : 'auto';
    tip.style.bottom = below ? 'auto' : (window.innerHeight - r.top - 6) + 'px';
    tip.style.paddingTop = below ? '6px' : '0'; tip.style.paddingBottom = below ? '0' : '6px';
  }
  document.addEventListener('mouseover', placeTip);
  document.addEventListener('focusin', placeTip);
  document.getElementById('btn-html').addEventListener('click', function(){
    var wasEditing = body.classList.contains('editing');
    setEditing(false);
    var copy = document.documentElement.cloneNode(true);
    copy.querySelectorAll('sup.src, #btn-src').forEach(function(n){ n.remove(); });
    var html = '<!doctype html>\\n' + copy.outerHTML;
    if (wasEditing) setEditing(true);
    var title = (document.getElementById('report-title') || {}).textContent || '분석보고서';
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([html], {type:'text/html;charset=utf-8'}));
    a.download = title.trim().replace(/[\\\\/:*?"<>|]+/g,'_').slice(0,80) + '.html';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(a.href); }, 1000);
  });
})();
`;

/**
 * @param {{markdown:string, title?:string, asOf?:string}} params
 * @returns {string} 완결된 HTML 문서
 */
export function buildReportHtml({
  markdown = "",
  title = "",
  asOf = "",
  refs = {},
  label = "분석보고서",
}) {
  const { text, store } = extractMath(markdown);
  let html = withSources(
    restoreMath(decorate(md.render(text)), store),
    refs || {}
  );

  // 맨 앞 제목(h1)과 배너용 인용문은 본문에서 떼어 낸다.
  const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/);
  const resolvedTitle = plain((h1 || [])[1] || "") || title || "분석 보고서";
  html = html.replace(/<h1[^>]*>[\s\S]*?<\/h1>/, "");
  html = html.replace(/^\s*<blockquote>[\s\S]*?<\/blockquote>/, "");

  const parts = html.split(/(?=<h2[\s>])/).filter((p) => p.trim());
  const sections = parts.map((part, i) => {
    const h = part.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    const heading = h ? plain(h[1]) : "본문";
    const rest = h ? part.replace(/<h2[^>]*>[\s\S]*?<\/h2>/, "") : part;
    return { id: `s${i + 1}`, heading, html: rest };
  });
  const toc = sections
    .map((s) => `<a href="#${s.id}">${esc(s.heading)}</a>`)
    .join("");
  const sectionHtml = sections
    .map(
      (s) =>
        `<section id="${s.id}"><h2>${esc(s.heading)}</h2>${s.html}</section>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(resolvedTitle)}</title>
<link rel="stylesheet" href="${KATEX_CSS}" />
<style>${CSS}</style>
</head>
<body>
<div class="banner">내부 분석 자료 · 법무 검토 전 · 외부 공유 금지</div>
<header class="hero"><div class="wrap">
  <div class="meta">NEXUS ${esc(label)}${asOf ? ` · 기준 ${esc(asOf)}` : ""}</div>
  <h1 id="report-title">${esc(resolvedTitle)}</h1>
</div></header>
<div class="wrap layout">
  <nav class="toc"><b>목차</b>${toc}</nav>
  <main id="report">
${sectionHtml}
  </main>
</div>
<div class="toolbar">
  <button type="button" id="btn-src" class="on" title="화면에서만 보입니다. 내려받는 파일에는 들어가지 않습니다.">출처 숨기기</button>
  <button type="button" id="btn-edit">편집하기</button>
  <button type="button" id="btn-pdf">PDF 저장</button>
  <button type="button" id="btn-html">HTML 저장</button>
</div>
<div class="editing-hint">편집 중 — 글을 눌러 바로 고칠 수 있습니다</div>
<script>${SCRIPT}</script>
</body>
</html>`;
}
