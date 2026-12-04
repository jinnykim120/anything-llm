// [분석보고서] 국가법령정보 공동활용 오픈 API(law.go.kr) — 법령 조문과 법원 판례를 직접 조회한다.
// 인증값(OC)은 서버 환경변수 LAW_API_OC (server/.env.development, 저장소에 올리지 않음). 없으면 아무것도 하지 않는다.
//
//   법령  lawSearch.do(target=law) → lawService.do(MST)  : 질의와 겹치는 조문 몇 개를 골라 본문을 준다
//   판례  lawSearch.do(target=prec) → lawService.do(ID) : 사건번호·판시사항·판결요지
// 모델은 이 본문에 있는 조문·사건번호만 쓰고, 없는 것은 '미확인'으로 둔다.
const { fetchBuffer } = require("./http");
const { tokens } = require("./agencyBoards");
const { cached, HOUR } = require("./apiCache");

const BASE = "https://www.law.go.kr/DRF";
const keyOf = () => process.env.LAW_API_OC || "";
const hasLawKey = () => !!keyOf();

// 법령·판례 본문은 잘 안 바뀌어 7일 저장본을 쓴다.
async function call(path, params) {
  return cached(
    "law",
    `${path}?${new URLSearchParams(params)}`,
    7 * 24 * HOUR,
    () => callRaw(path, params)
  );
}

async function callRaw(path, params) {
  const qs = new URLSearchParams({ OC: keyOf(), type: "JSON", ...params });
  const { buffer } = await fetchBuffer(`${BASE}/${path}?${qs}`, {
    timeoutMs: 25000,
    maxBytes: 15 * 1024 * 1024,
  });
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error("법령정보 응답을 읽지 못했습니다");
  }
}

const asArray = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const clean = (t = "") =>
  String(t)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/[ \t]+/g, " ")
    .trim();

/** 조문 하나(항·호 포함)를 글로 풀어 쓴다. */
function articleText(a) {
  const parts = [clean(a.조문내용)];
  const walk = (list) =>
    asArray(list).forEach((h) => {
      if (typeof h === "string") return parts.push(clean(h));
      if (h?.항내용)
        parts.push(
          clean(Array.isArray(h.항내용) ? h.항내용.join("\n") : h.항내용)
        );
      if (h?.호) walk(h.호);
      if (h?.호내용)
        parts.push(
          clean(Array.isArray(h.호내용) ? h.호내용.join("\n") : h.호내용)
        );
    });
  walk(a.항);
  return parts.filter(Boolean).join("\n");
}

/** 질의와 겹치는 조문을 골라 낸다 (점수 높은 순 → 조문 순서대로). */
function pickArticles(articles, query, limit = 6) {
  const toks = tokens(query);
  const scored = articles
    .filter((a) => a.조문여부 === "조문")
    .map((a, i) => {
      const text = articleText(a);
      const score = toks.reduce((n, t) => n + (text.includes(t) ? 1 : 0), 0);
      return { i, text, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .sort((a, b) => a.i - b.i);
  return scored.map((x) => x.text.slice(0, 900));
}

async function searchLaws(query, limit = 2) {
  const tried = new Set();
  const found = new Map();
  const squash = (t) => String(t).replace(/\s+/g, "");
  const candidates = [query, ...tokens(query).filter((t) => t.length >= 3)];
  for (const q of candidates.slice(0, 4)) {
    if (!q || tried.has(q)) continue;
    tried.add(q);
    const res = await call("lawSearch.do", {
      target: "law",
      query: q,
      display: "5",
    });
    for (const it of asArray(res?.LawSearch?.law))
      if (!found.has(it.법령일련번호)) found.set(it.법령일련번호, it);
    if (found.size >= limit * 2) break;
  }
  // 질의에 법령 이름이 그대로 들어 있는 것(예: "개인정보 보호법")을 앞에, 규칙·시행령은 뒤에 둔다.
  const rank = (it) => {
    const name = squash(it.법령명한글);
    return (
      (squash(query).includes(name) ? 0 : 2) +
      (it.법령구분명 === "법률" ? 0 : 1)
    );
  };
  return [...found.values()].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

async function readLaw(item, query) {
  const res = await call("lawService.do", {
    target: "law",
    MST: item.법령일련번호,
  });
  const body = res?.법령 || {};
  const articles = asArray(body.조문?.조문단위);
  const picked = pickArticles(articles, query);
  const info = body.기본정보 || {};
  const efDate = String(info.시행일자 || item.시행일자 || "");
  const date =
    efDate.length === 8
      ? `${efDate.slice(0, 4)}-${efDate.slice(4, 6)}-${efDate.slice(6)}`
      : "";
  return {
    agency: `법제처 국가법령정보 · ${item.소관부처명 || ""}`.trim(),
    title:
      `${item.법령명한글} (${item.법령구분명 || "법령"}, ${item.제개정구분명 || ""} 시행 ${date})`.replace(
        /\s+,/g,
        ","
      ),
    link: `https://www.law.go.kr/법령/${encodeURIComponent(item.법령명한글)}`,
    date,
    snippet: "",
    body: picked.length
      ? picked.join("\n")
      : "(질의와 겹치는 조문을 찾지 못함 — 조문 내용은 '미확인')",
    attachments: [],
  };
}

async function searchPrecedents(query, limit = 3) {
  const tried = new Set();
  const candidates = [query, ...tokens(query).filter((t) => t.length >= 2)];
  for (const q of candidates) {
    if (!q || tried.has(q)) continue;
    tried.add(q);
    const res = await call("lawSearch.do", {
      target: "prec",
      query: q,
      display: String(limit),
    });
    const list = asArray(res?.PrecSearch?.prec);
    if (list.length) return list;
    if (tried.size >= 3) break;
  }
  return [];
}

async function readPrecedent(item) {
  const res = await call("lawService.do", {
    target: "prec",
    ID: item.판례일련번호,
  });
  const b = res?.PrecService || {};
  const text = [
    b.판시사항 && `[판시사항] ${clean(b.판시사항)}`,
    b.판결요지 && `[판결요지] ${clean(b.판결요지)}`,
    b.참조조문 && `[참조조문] ${clean(b.참조조문)}`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    agency: `법원 · ${item.법원명 || ""}`.trim(),
    title:
      `${item.법원명 || ""} ${item.선고일자 || ""} ${item.사건번호 || ""} ${item.판결유형 || ""} — ${item.사건명 || ""}`
        .replace(/\s+/g, " ")
        .trim(),
    link: `https://www.law.go.kr/precSc.do?query=${encodeURIComponent(item.사건번호 || "")}`,
    date: String(item.선고일자 || "").replace(/\./g, "-"),
    snippet: "",
    body: text.slice(0, 3500) || null,
    attachments: [],
  };
}

/**
 * @param {Array<{agency:string, query:string}>} requests 법원·법제처 요청
 * @returns {Promise<Array>} 공식 자료 항목({agency,title,link,date,body,...})
 */
async function collectLaw(requests = []) {
  if (!hasLawKey()) return [];
  const out = [];
  for (const r of requests.slice(0, 3)) {
    const query = String(r.query || "").trim();
    if (!query) continue;
    try {
      if (r.agency === "법원") {
        for (const it of await searchPrecedents(query, 3))
          out.push(await readPrecedent(it));
      } else {
        for (const it of await searchLaws(query, 2))
          out.push(await readLaw(it, query));
      }
    } catch (e) {
      console.error(
        `[analysisReport] 법령정보 조회 실패 (${r.agency}/${query}): ${e.message}`
      );
    }
  }
  return out;
}

module.exports = { hasLawKey, collectLaw, pickArticles, articleText };
