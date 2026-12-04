// [분석보고서] 한국은행 경제통계시스템(ECOS) 오픈 API — 금리·환율·물가·통화 같은 통계표를 찾아 최근 값을 가져온다.
// 인증키는 서버 환경변수 ECOS_API_KEY (server/.env.development, 저장소에 올리지 않음). 없으면 아무것도 하지 않는다.
//
//   1) StatisticTableList  : 통계표 목록(한 번 받아 메모리에 보관) → 질의 단어와 겹치는 표 고르기
//   2) StatisticItemList   : 표의 항목·주기·기간 → 질의와 겹치는 항목 고르기
//   3) StatisticSearch     : 최근 N개 기간의 값
// 값은 "기간 | 항목 | 값 단위" 한 줄씩의 표로 바꿔 통계 분석 단계가 그대로 읽게 한다. 모델은 값을 만들지 않는다.
const { fetchBuffer } = require("./http");
const { tokens } = require("./agencyBoards");
const { cached, HOUR } = require("./apiCache");

const BASE = "https://ecos.bok.or.kr/api";
const keyOf = () => process.env.ECOS_API_KEY || "";
const hasEcosKey = () => !!keyOf();
const MAX_ROWS = 300;

// 값(StatisticSearch·KeyStatisticList)은 6시간, 표·항목 목록은 24시간 저장해 둔다.
async function call(path) {
  const key = path
    .split("/")
    .map((p) => (p === keyOf() ? "KEY" : p))
    .join("/");
  const ttl = /^(StatisticSearch|KeyStatisticList)\//.test(path)
    ? 6 * HOUR
    : 24 * HOUR;
  return cached("ecos", key, ttl, () => callRaw(path));
}

async function callRaw(path) {
  const { buffer } = await fetchBuffer(`${BASE}/${path}`, {
    timeoutMs: 30000,
    maxBytes: 20 * 1024 * 1024,
  });
  let res;
  try {
    res = JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error("ECOS 응답을 읽지 못했습니다");
  }
  if (res?.RESULT && !res.StatisticSearch)
    throw new Error(`ECOS 오류 ${res.RESULT.CODE}: ${res.RESULT.MESSAGE}`);
  return res;
}

let tableCache = null;
async function tableList() {
  if (tableCache && Date.now() - tableCache.at < 24 * 3600 * 1000)
    return tableCache.rows;
  const res = await call(`StatisticTableList/${keyOf()}/json/kr/1/1000/`);
  const rows = res?.StatisticTableList?.row || [];
  tableCache = { at: Date.now(), rows };
  return rows;
}

/** 질의 단어와 이름이 겹치는, 조회 가능한 통계표 (겹침 많은 순). */
// 질문에서 쓰는 말과 한국은행 통계표 이름이 다른 경우(성장률 ↔ 국내총생산 등)를 이어 준다.
const SYNONYMS = {
  성장률: ["국내총생산", "GDP"],
  경제성장: ["국내총생산", "GDP"],
  gdp: ["국내총생산"],
  경기: ["경기종합지수", "기업경기실사지수"],
  기업경영: ["기업경영분석"],
  영업이익: ["기업경영분석"],
  매출: ["기업경영분석"],
  금리: ["금리"],
  기준금리: ["기준금리"],
  물가: ["소비자물가지수"],
  환율: ["환율"],
  가계부채: ["가계신용"],
};
function expand(query) {
  const base = tokens(query);
  const extra = [];
  for (const [k, v] of Object.entries(SYNONYMS))
    if (String(query).toLowerCase().includes(k.toLowerCase())) extra.push(...v);
  return [...new Set([...base, ...extra])];
}

function pickTables(rows, query, limit = 2) {
  const usable = rows
    .filter((r) => r.SRCH_YN === "Y")
    .filter((r) => !/북한/.test(r.STAT_NAME) || /북한/.test(query))
    .filter(
      (r) =>
        /국제|주요국|세계|해외/.test(query) ||
        !/국제|주요국|세계/.test(r.STAT_NAME)
    );
  const chosen = [];
  const add = (r) => {
    if (r && !chosen.includes(r) && chosen.length < limit) chosen.push(r);
  };
  // 질문의 단어마다(동의어 포함) 이름이 겹치는 표를 하나씩 골라, 한 주제(금리)만 여러 개 뽑히지 않게 한다.
  for (const t of tokens(query)) {
    const words = [
      t,
      ...Object.entries(SYNONYMS)
        .filter(([k]) => t.toLowerCase().includes(k.toLowerCase()))
        .flatMap(([, v]) => v),
    ];
    const hits = usable
      .filter((r) => words.some((w) => String(r.STAT_NAME).includes(w)))
      .sort((a, b) => a.STAT_NAME.length - b.STAT_NAME.length);
    add(hits.find((r) => !chosen.includes(r)));
  }
  // 모자라면 겹침 점수가 높은 순으로 채운다.
  const toks = expand(query);
  usable
    .map((r) => ({
      r,
      sc: toks.filter((t) => String(r.STAT_NAME).includes(t)).length,
    }))
    .filter((x) => x.sc > 0)
    .sort((a, b) => b.sc - a.sc)
    .forEach((x) => add(x.r));
  return chosen;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");
/** 주기별로 끝 시점에서 n개 기간 앞의 시작 시점. */
function startFor(cycle, end, n) {
  const s = String(end);
  if (cycle === "A") return String(Number(s.slice(0, 4)) - n + 1);
  if (cycle === "Q") {
    let y = Number(s.slice(0, 4));
    let q = Number(s.slice(5, 6)) || 4;
    let back = n - 1;
    q -= back % 4;
    y -= Math.floor(back / 4);
    if (q < 1) {
      q += 4;
      y -= 1;
    }
    return `${y}Q${q}`;
  }
  if (cycle === "M") {
    let y = Number(s.slice(0, 4));
    let m = Number(s.slice(4, 6)) - (n - 1);
    while (m < 1) {
      m += 12;
      y -= 1;
    }
    return `${y}${pad(m)}`;
  }
  if (cycle === "D") {
    const d = new Date(
      Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8))
    );
    d.setUTCDate(d.getUTCDate() - (n - 1));
    return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
  }
  return s;
}
const PERIODS = { A: 8, Q: 12, M: 24, D: 45, S: 8 };
// 같은 항목이 여러 주기로 있으면 월 → 분기 → 일 → 반기 → 연 순으로 쓴다(추이를 보기 좋은 순).
const CYCLE_RANK = { M: 0, Q: 1, D: 2, S: 3, A: 4 };
const CYCLE_NAME = { A: "연", Q: "분기", M: "월", D: "일", S: "반기" };

async function readTable(stat, query) {
  const items = (
    (await call(`StatisticItemList/${keyOf()}/json/kr/1/200/${stat.STAT_CODE}`))
      ?.StatisticItemList?.row || []
  ).filter((i) => i.CYCLE);
  if (!items.length) return null;
  const toks = expand(query);
  const scored = items
    .map((i, idx) => ({
      i,
      idx,
      sc: toks.filter((t) => String(i.ITEM_NAME).includes(t)).length,
    }))
    .sort(
      (a, b) =>
        b.sc - a.sc ||
        (CYCLE_RANK[a.i.CYCLE] ?? 9) - (CYCLE_RANK[b.i.CYCLE] ?? 9) ||
        a.idx - b.idx
    );
  const chosen = scored.slice(0, 3).map((x) => x.i);
  const lines = [];
  let latest = "";
  for (const it of chosen) {
    const n = PERIODS[it.CYCLE] || 12;
    const end = it.END_TIME;
    const res = await call(
      `StatisticSearch/${keyOf()}/json/kr/1/${MAX_ROWS}/${stat.STAT_CODE}/${it.CYCLE}/${startFor(it.CYCLE, end, n)}/${end}/${it.ITEM_CODE}`
    ).catch(() => null);
    for (const r of res?.StatisticSearch?.row || []) {
      lines.push(
        `${r.TIME} | ${r.ITEM_NAME1} | ${r.DATA_VALUE} ${r.UNIT_NAME || ""}`.trim()
      );
      if (String(r.TIME) > latest) latest = String(r.TIME);
    }
  }
  if (!lines.length) return null;
  return {
    text: `기간 | 항목 | 값 단위\n${lines.join("\n")}`,
    rowCount: lines.length,
    latest,
    cycle: CYCLE_NAME[chosen[0].CYCLE] || "",
  };
}

/** 오늘 숫자로 보는 주요 지표(환율·금리·물가 등)에서 질의와 겹치는 것. */
async function keyStats(query) {
  const toks = tokens(query);
  const res = await call(`KeyStatisticList/${keyOf()}/json/kr/1/200`);
  return (res?.KeyStatisticList?.row || [])
    .filter((r) =>
      toks.some((t) => `${r.CLASS_NAME}${r.KEYSTAT_NAME}`.includes(t))
    )
    .slice(0, 6)
    .map((r) =>
      `${r.CYCLE} | ${r.KEYSTAT_NAME} | ${r.DATA_VALUE} ${r.UNIT_NAME || ""}`.trim()
    );
}

/**
 * @returns {Promise<Array>} 공식 자료 항목 ({agency,title,link,date,snippet,body,attachments})
 */
async function collectEcos(query, { tables = 2 } = {}) {
  if (!hasEcosKey()) return [];
  const out = [];
  try {
    const picked = pickTables(await tableList(), query, tables);
    for (const stat of picked) {
      try {
        const v = await readTable(stat, query);
        out.push({
          agency: "한국은행 ECOS",
          title: stat.STAT_NAME,
          link: "https://ecos.bok.or.kr/",
          date: v?.latest || "",
          snippet: "",
          body: v
            ? `통계표: ${stat.STAT_NAME} (${v.cycle} 단위)`
            : `통계표: ${stat.STAT_NAME}\n(값을 읽지 못함 — 표 이름만 근거로 사용)`,
          attachments: v
            ? [
                {
                  name: `ECOS ${stat.STAT_CODE} 최근 값 (${v.rowCount}개)`,
                  text: v.text,
                },
              ]
            : [],
        });
      } catch (e) {
        console.error(
          `[analysisReport] ECOS 표 읽기 실패 (${stat.STAT_CODE}): ${e.message}`
        );
      }
    }
    const key = await keyStats(query).catch(() => []);
    if (key.length)
      out.push({
        agency: "한국은행 ECOS",
        title: "100대 통계지표 — 최근 값",
        link: "https://ecos.bok.or.kr/",
        date: "",
        snippet: "",
        body: "한국은행 주요 지표(기간 | 지표 | 값)",
        attachments: [{ name: "ECOS 주요 지표", text: key.join("\n") }],
      });
  } catch (e) {
    console.error(`[analysisReport] ECOS 조회 실패: ${e.message}`);
  }
  return out;
}

module.exports = { hasEcosKey, collectEcos, pickTables, startFor, expand };
