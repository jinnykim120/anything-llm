// [분석보고서] 기관 사이트의 보도자료·공지 목록을 직접 읽는다.
// 검색 엔진(DuckDuckGo 등)은 자동 요청을 막는 경우가 있어 기본 경로로 쓸 수 없다. 기관 사이트의 목록
// 페이지는 키 없이 열리고 제목·날짜·링크가 그대로 들어 있어서, 여러 쪽을 읽은 뒤 질문의 단어와 겹치는
// 제목을 골라 쓴다. 최근 몇 달 안의 발표가 대상이고, 오래된 자료는 검색 엔진 경로(official.js)가 보완한다.
const { fetchText, htmlToText } = require("./research");

const PAGES = 3; // 한 게시판에서 읽을 쪽 수
const CACHE_MS = 30 * 60 * 1000;
const cache = new Map(); // url -> {at, rows}

const BOARDS = {
  공정위: [
    {
      name: "공정위 보도자료",
      url: (p) =>
        `https://www.ftc.go.kr/www/selectReportUserList.do?key=10&rpttype=1&pageUnit=20&pageIndex=${p}`,
    },
  ],
  개인정보위: [
    {
      name: "개인정보위 보도자료",
      url: (p) =>
        `https://www.pipc.go.kr/np/cop/bbs/selectBoardList.do?bbsId=BS074&mCode=C020010000&pageUnit=20&pageIndex=${p}`,
    },
    {
      name: "개인정보위 게시판",
      url: (p) =>
        `https://www.pipc.go.kr/np/cop/bbs/selectBoardList.do?bbsId=BS061&mCode=C010010000&pageUnit=20&pageIndex=${p}`,
    },
  ],
  통계청: [
    {
      name: "국가데이터처(통계청) 보도자료",
      url: (p) =>
        `https://kostat.go.kr/board.es?mid=a10301010000&bid=210&act=list&nPage=${p}`,
    },
  ],
};

const STOP = new Set([
  "관련",
  "현황",
  "분석",
  "자료",
  "통계",
  "이슈",
  "대한",
  "관한",
  "있는",
  "하는",
  "및",
  "등",
  "의",
  "에서",
  "으로",
]);

/** 질문에서 비교에 쓸 단어(2글자 이상, 불용어 제외). 조사가 붙은 단어는 앞 두 글자 이상으로도 맞춘다. */
function tokens(query = "") {
  return [
    ...new Set(
      String(query)
        .replace(/[^\p{L}\p{N}\s]/gu, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 2 && !STOP.has(w))
    ),
  ];
}

/** javascript:fn('/path?..') 형태 링크에서 실제 경로를 꺼낸다. */
function unwrapHref(href = "") {
  const m = String(href).match(/\(\s*['"]([^'"]+)['"]/);
  return /^javascript:/i.test(href) && m ? m[1] : href;
}

/** 목록 HTML → [{title, link, date}] (표 행과 목록 항목 모두). */
function parseBoardRows(html = "", baseUrl = "") {
  const out = [];
  const seen = new Set();
  const blocks = [
    ...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi),
    ...html.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi),
  ].map((m) => m[1]);
  for (const blk of blocks) {
    const a = blk.match(/<a[^>]+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const title = htmlToText(a[2]).replace(/\s+/g, " ").trim();
    if (title.length < 6) continue;
    const date = (
      htmlToText(blk).match(/(20\d\d)[.\-/](\d{1,2})[.\-/](\d{1,2})/) || []
    )
      .slice(1)
      .map((v, i) => (i ? v.padStart(2, "0") : v))
      .join("-");
    let link;
    try {
      link = new URL(
        unwrapHref(a[1].replace(/&amp;/g, "&")),
        baseUrl
      ).toString();
    } catch {
      continue;
    }
    // 같은 글이 표 행과 목록 항목으로 두 번 잡히기도 해서 제목+날짜로도 걸러 낸다.
    const key = `${date}|${title}`;
    if (seen.has(link) || seen.has(key)) continue;
    seen.add(link);
    seen.add(key);
    out.push({ title, link, date });
  }
  return out;
}

async function boardRows(board) {
  const rows = [];
  for (let p = 1; p <= PAGES; p++) {
    const url = board.url(p);
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < CACHE_MS) {
      rows.push(...hit.rows);
      continue;
    }
    try {
      const html = await fetchText(url, { timeoutMs: 20000 });
      const parsed = parseBoardRows(html, url).map((r) => ({
        ...r,
        board: board.name,
      }));
      cache.set(url, { at: Date.now(), rows: parsed });
      rows.push(...parsed);
    } catch (e) {
      console.error(
        `[analysisReport] 게시판 읽기 실패 (${board.name} ${p}쪽): ${e.message}`
      );
      break;
    }
  }
  return rows;
}

/**
 * 기관 게시판에서 질문과 겹치는 제목을 고른다. 겹치는 단어가 없으면 빈 배열
 * (엉뚱한 최신 글을 근거로 내보내지 않는다).
 */
async function searchBoards({ agency, query, limit = 5 }) {
  const boards = BOARDS[agency];
  if (!boards) return [];
  const toks = tokens(query);
  if (!toks.length) return [];
  const all = (await Promise.all(boards.map(boardRows))).flat();
  return all
    .map((r) => ({
      ...r,
      score: toks.reduce(
        (n, t) =>
          n +
          (r.title.includes(t) ||
          (r.title.includes(t.slice(0, 2)) && t.length > 3)
            ? 1
            : 0),
        0
      ),
    }))
    .filter((r) => r.score > 0)
    .sort(
      (a, b) => b.score - a.score || (b.date || "").localeCompare(a.date || "")
    )
    .slice(0, limit)
    .map(({ score, ...r }) => ({ ...r, snippet: "", boardMatched: score }));
}

module.exports = { BOARDS, tokens, parseBoardRows, unwrapHref, searchBoards };
