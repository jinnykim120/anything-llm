// [분석보고서] 넓은 자료 수집 — 국내 뉴스·공식 자료 말고도 보고서에 필요한 배경을 모은다.
//   - 구글 뉴스 RSS : 다른 언론사 기사 제목·매체·날짜 (링크가 구글 중계 주소라 본문은 읽지 않는다)
//   - 위키백과(한·영): 제도·개념·해외 사례의 소개 글 (출처가 분명한 배경 설명용)
//   - OpenAlex      : 학술 논문 제목·연도·초록 (해외 연구·사례. 영어 검색어일 때 잘 나온다)
// 모두 키 없이 열리는 공개 서비스다. 기사·위키·논문의 사실은 보고서에서 "(출처 종류, 이름)"으로 구분해 쓴다.
const { fetchText, parseNewsRss, htmlToText } = require("./research");

const MAX_ABSTRACT = 700;
const MAX_WIKI = 1500;

const enc = encodeURIComponent;
async function getJson(url) {
  const text = await fetchText(url, { timeoutMs: 20000 });
  return JSON.parse(text);
}

/** 구글 뉴스 RSS (한국어). */
async function googleNews(query, limit = 6) {
  const xml = await fetchText(
    `https://news.google.com/rss/search?q=${enc(query)}&hl=ko&gl=KR&ceid=KR:ko`,
    { timeoutMs: 20000 }
  );
  return parseNewsRss(xml)
    .slice(0, limit)
    .map((n) => ({
      kind: "기사(구글뉴스)",
      title: n.title,
      source: n.source,
      date: n.date,
      link: n.link,
      body: null,
    }));
}

/** 위키백과 검색 → 상위 글의 소개 부분. */
async function wikipedia(query, { lang = "ko", limit = 2 } = {}) {
  const base = `https://${lang}.wikipedia.org/w/api.php`;
  const found = await getJson(
    `${base}?action=query&list=search&srsearch=${enc(query)}&srlimit=${limit + 2}&format=json&utf8=1`
  );
  const hits = (found?.query?.search || []).slice(0, limit + 2);
  if (!hits.length) return [];
  const ids = hits.map((h) => h.pageid).join("|");
  const ex = await getJson(
    `${base}?action=query&prop=extracts&exintro=1&explaintext=1&pageids=${ids}&format=json&utf8=1`
  );
  const pages = ex?.query?.pages || {};
  return hits
    .map((h) => ({
      kind: lang === "ko" ? "위키백과" : "위키백과(영문)",
      title: h.title,
      source: `${lang}.wikipedia.org`,
      date: "",
      link: `https://${lang}.wikipedia.org/?curid=${h.pageid}`,
      body: String(pages[h.pageid]?.extract || "").slice(0, MAX_WIKI) || null,
    }))
    .filter((r) => r.body)
    .slice(0, limit);
}

/** OpenAlex 가 주는 "역색인" 초록을 문장으로 되돌린다. */
function abstractFromIndex(index) {
  if (!index || typeof index !== "object") return "";
  const words = [];
  for (const [word, positions] of Object.entries(index))
    for (const p of positions) words[p] = word;
  return words.filter(Boolean).join(" ").slice(0, MAX_ABSTRACT);
}

/** 학술 논문 검색 (영어 검색어 권장). */
async function openAlex(query, limit = 4) {
  const res = await getJson(
    `https://api.openalex.org/works?search=${enc(query)}&per-page=${limit}` +
      `&select=title,publication_year,abstract_inverted_index,primary_location,doi,cited_by_count`
  );
  return (res?.results || [])
    .map((w) => ({
      kind: "논문",
      title: String(w.title || "").trim(),
      source: w.primary_location?.source?.display_name || "",
      date: w.publication_year ? String(w.publication_year) : "",
      link: w.doi || "",
      body: abstractFromIndex(w.abstract_inverted_index) || null,
    }))
    .filter((r) => r.title);
}

/**
 * @param {{web?:string[], global?:string[]}} q  web: 한국어 검색어(구글 뉴스·위키), global: 영어 검색어(영문 위키·논문)
 * @returns {Promise<Array<{kind,title,source,date,link,body}>>}
 */
async function collectWide({ web = [], global = [] } = {}) {
  const tasks = [];
  const safe = (label, fn) =>
    tasks.push(
      fn().catch((e) => {
        console.error(
          `[analysisReport] 넓은 자료 수집 실패 (${label}): ${e.message}`
        );
        return [];
      })
    );
  for (const q of web.slice(0, 3)) {
    safe(`구글뉴스 ${q}`, () => googleNews(q));
    safe(`위키 ${q}`, () => wikipedia(q, { lang: "ko", limit: 2 }));
  }
  for (const q of global.slice(0, 3)) {
    safe(`영문위키 ${q}`, () => wikipedia(q, { lang: "en", limit: 2 }));
    safe(`논문 ${q}`, () => openAlex(q, 4));
  }
  const seen = new Set();
  return (await Promise.all(tasks))
    .flat()
    .filter((r) =>
      seen.has(`${r.kind}|${r.title}`)
        ? false
        : seen.add(`${r.kind}|${r.title}`)
    );
}

module.exports = {
  collectWide,
  googleNews,
  wikipedia,
  openAlex,
  abstractFromIndex,
};
