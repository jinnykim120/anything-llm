// [분석보고서] ```chart 코드 블록의 JSON 을 SVG 그래프로 그린다 (막대·선·원).
// 라이브러리 없이 문자열 SVG 만 만들기 때문에 보고서 HTML 파일 하나로 어디서나 열리고,
// Word 로 내릴 때는 화면의 SVG 를 PNG 로 바꿔 그대로 넣는다.
//   {"type":"bar|line|pie","title":"","unit":"","labels":[],"series":[{"name":"","values":[]}]}
// 값이 어긋나면(개수 불일치·숫자 아님) null 을 돌려주고, 호출부가 일반 코드 블록으로 보여 준다.

const PALETTE = [
  "#0b5f8a",
  "#c23a2b",
  "#3b7a57",
  "#a96a00",
  "#6b4fa3",
  "#5b6b7c",
];
const W = 640;
const H = 300;
const MAX_LABELS = 24;
const MAX_SERIES = 6;

const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** 숫자를 그래프 눈금·값 표시에 맞게 줄여 쓴다 (1,234 / 1.2만 아님 — 단위는 unit 이 말한다). */
export function fmt(n) {
  if (!Number.isFinite(n)) return "";
  const abs = Math.abs(n);
  if (abs >= 1000) return Math.round(n).toLocaleString("ko-KR");
  if (abs >= 100) return String(Math.round(n * 10) / 10);
  return String(Math.round(n * 100) / 100);
}

/** 눈금 상한을 보기 좋은 값(1·2·2.5·5·10 × 10^k)으로 올린다. */
function niceMax(max) {
  if (max <= 0) return 1;
  const exp = Math.floor(Math.log10(max));
  const base = 10 ** exp;
  for (const m of [1, 2, 2.5, 5, 10]) if (max <= m * base) return m * base;
  return 10 * base;
}

/** 입력 JSON 을 검증해 정리한다. 쓸 수 없으면 null. */
export function normalizeChartSpec(raw) {
  if (!raw || typeof raw !== "object") return null;
  const type = ["bar", "line", "pie"].includes(raw.type) ? raw.type : null;
  if (!type) return null;
  const labels = Array.isArray(raw.labels) ? raw.labels.map(String) : [];
  if (labels.length < 1 || labels.length > MAX_LABELS) return null;
  const series = (Array.isArray(raw.series) ? raw.series : [])
    .slice(0, MAX_SERIES)
    .map((s) => ({
      name: String(s?.name ?? ""),
      values: Array.isArray(s?.values) ? s.values.map(Number) : [],
    }));
  if (!series.length) return null;
  if (
    series.some(
      (s) =>
        s.values.length !== labels.length ||
        s.values.some((v) => !Number.isFinite(v))
    )
  )
    return null;
  if (
    type === "pie" &&
    (series.length !== 1 || series[0].values.some((v) => v < 0))
  )
    return null;
  return {
    type,
    title: String(raw.title ?? ""),
    unit: String(raw.unit ?? ""),
    labels,
    series,
  };
}

function legend(series, x, y) {
  if (series.length < 2) return "";
  let cx = x;
  return series
    .map((s, i) => {
      const item = `<g transform="translate(${cx},${y})"><rect width="10" height="10" rx="2" fill="${PALETTE[i % PALETTE.length]}"/><text x="14" y="9" font-size="11" fill="currentColor">${esc(s.name)}</text></g>`;
      cx += 24 + s.name.length * 11;
      return item;
    })
    .join("");
}

function axes(min, max, unit, left, top, plotW, plotH) {
  const ticks = 4;
  let out = "";
  for (let i = 0; i <= ticks; i++) {
    const v = min + ((max - min) / ticks) * i;
    const y = top + plotH - (plotH * i) / ticks;
    out += `<line x1="${left}" y1="${y}" x2="${left + plotW}" y2="${y}" stroke="currentColor" stroke-opacity="${i ? 0.12 : 0.4}"/>`;
    out += `<text x="${left - 8}" y="${y + 4}" font-size="11" text-anchor="end" fill="currentColor" fill-opacity="0.7">${fmt(v)}</text>`;
  }
  if (unit)
    out += `<text x="${left - 8}" y="${top - 10}" font-size="11" text-anchor="end" fill="currentColor" fill-opacity="0.7">${esc(unit)}</text>`;
  return out;
}

/** 값이 좁은 범위에 몰려 있으면(선 그래프) 0 이 아니라 값 범위에 맞춰 축을 잡아 변화가 보이게 한다. */
function lineAxis(all) {
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  if (lo < 0) return { min: -niceMax(-lo), max: niceMax(Math.max(hi, 0)) };
  const span = hi - lo;
  // 최솟값이 최댓값의 절반 이상이면 0 부터 그리는 의미가 적다 — 아래를 조금 비워 둔다.
  if (hi > 0 && lo / hi >= 0.5) {
    const pad = (span || hi * 0.1) * 0.35;
    const step = niceMax((hi + pad - Math.max(lo - pad, 0)) / 4);
    const min = Math.floor(Math.max(lo - pad, 0) / step) * step;
    return { min, max: min + step * 4 };
  }
  return { min: 0, max: niceMax(hi) };
}

function labelText(label, x, y, many) {
  const text = label.length > 9 ? `${label.slice(0, 8)}…` : label;
  return `<text x="${x}" y="${y}" font-size="11" text-anchor="${many ? "end" : "middle"}" fill="currentColor"${many ? ` transform="rotate(-35 ${x} ${y})"` : ""}>${esc(text)}</text>`;
}

function barChart(spec) {
  const left = 52;
  const top = 34;
  const bottom = spec.labels.length > 8 ? 62 : 40;
  const plotW = W - left - 16;
  const plotH = H - top - bottom;
  const max = niceMax(Math.max(...spec.series.flatMap((s) => s.values), 0));
  const groupW = plotW / spec.labels.length;
  const barW = Math.min(46, (groupW * 0.7) / spec.series.length);
  const many = spec.labels.length > 8;
  let out = axes(0, max, spec.unit, left, top, plotW, plotH);
  spec.labels.forEach((label, i) => {
    const gx = left + groupW * i + (groupW - barW * spec.series.length) / 2;
    spec.series.forEach((s, k) => {
      const v = s.values[i];
      const h = (Math.max(v, 0) / max) * plotH;
      const x = gx + barW * k;
      out += `<rect x="${x}" y="${top + plotH - h}" width="${barW - 2}" height="${h}" rx="2" fill="${PALETTE[k % PALETTE.length]}"/>`;
      if (spec.labels.length <= 12)
        out += `<text x="${x + (barW - 2) / 2}" y="${top + plotH - h - 4}" font-size="10.5" text-anchor="middle" fill="currentColor">${fmt(v)}</text>`;
    });
    out += labelText(
      label,
      left + groupW * i + groupW / 2,
      top + plotH + 16,
      many
    );
  });
  return out + legend(spec.series, left, 8);
}

function lineChart(spec) {
  const left = 52;
  const top = 34;
  const bottom = spec.labels.length > 8 ? 62 : 40;
  const plotW = W - left - 24;
  const plotH = H - top - bottom;
  const all = spec.series.flatMap((s) => s.values);
  const { min, max } = lineAxis(all);
  const range = max - min || 1;
  const stepX = spec.labels.length > 1 ? plotW / (spec.labels.length - 1) : 0;
  const px = (i) => left + (spec.labels.length > 1 ? stepX * i : plotW / 2);
  const py = (v) => top + plotH - ((v - min) / range) * plotH;
  const many = spec.labels.length > 8;
  let out = axes(min, max, spec.unit, left, top, plotW, plotH);
  spec.series.forEach((s, k) => {
    const color = PALETTE[k % PALETTE.length];
    out += `<polyline fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" points="${s.values.map((v, i) => `${px(i)},${py(v)}`).join(" ")}"/>`;
    s.values.forEach((v, i) => {
      out += `<circle cx="${px(i)}" cy="${py(v)}" r="3.6" fill="${color}"/>`;
      if (spec.labels.length <= 12)
        out += `<text x="${px(i)}" y="${py(v) - 9}" font-size="10.5" text-anchor="middle" fill="currentColor">${fmt(v)}</text>`;
    });
  });
  spec.labels.forEach((label, i) => {
    out += labelText(label, px(i), top + plotH + 16, many);
  });
  return out + legend(spec.series, left, 8);
}

function pieChart(spec) {
  const values = spec.series[0].values;
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const cx = 190;
  const cy = 156;
  const r = 104;
  let angle = -Math.PI / 2;
  let out = "";
  values.forEach((v, i) => {
    const frac = v / total;
    const a2 = angle + frac * Math.PI * 2;
    const large = frac > 0.5 ? 1 : 0;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(a2);
    const y2 = cy + r * Math.sin(a2);
    out +=
      frac >= 0.9999
        ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${PALETTE[i % PALETTE.length]}"/>`
        : `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z" fill="${PALETTE[i % PALETTE.length]}" stroke="#fff" stroke-width="1.5"/>`;
    angle = a2;
  });
  spec.labels.forEach((label, i) => {
    const y = 40 + i * 22;
    out += `<rect x="360" y="${y - 10}" width="12" height="12" rx="2" fill="${PALETTE[i % PALETTE.length]}"/>`;
    out += `<text x="380" y="${y}" font-size="12" fill="currentColor">${esc(label.length > 16 ? `${label.slice(0, 15)}…` : label)} — ${fmt(values[i])}${esc(spec.unit)} (${Math.round((values[i] / total) * 1000) / 10}%)</text>`;
  });
  return out;
}

/** 검증된 spec 으로 SVG 문자열을 만든다. 그릴 수 없으면 null. */
export function chartToSvg(rawSpec) {
  const spec = normalizeChartSpec(rawSpec);
  if (!spec) return null;
  const body =
    spec.type === "bar"
      ? barChart(spec)
      : spec.type === "line"
        ? lineChart(spec)
        : pieChart(spec);
  if (!body) return null;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(spec.title || "그래프")}" font-family="Noto Sans KR, Malgun Gothic, Apple SD Gothic Neo, sans-serif">${body}</svg>`;
}
