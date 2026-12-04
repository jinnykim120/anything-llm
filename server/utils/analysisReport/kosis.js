// [분석보고서] 통계청 KOSIS 오픈 API — 통계표를 찾아(통계 검색) 실제 값(최근 기간)을 가져온다.
// 인증키는 서버 환경변수 KOSIS_API_KEY (server/.env.development, 저장소에 올리지 않음). 키가 없으면 이
// 모듈은 아무것도 하지 않고, 분석보고서는 기관 게시판·검색 엔진 경로로만 동작한다.
//
//   1) 통계 검색  statisticsSearch.do   → 통계표 목록(기관·표 이름·경로)
//   2) 메타       statisticsData.do     → 주기(월·분기·년)와 분류 단계 수
//   3) 자료       statisticsParameterData.do → 최근 N개 기간의 값 (항목·분류 전체)
// 가져온 값은 "기간 | 항목 | 분류 | 값 단위" 한 줄씩의 표로 바꿔 근거로 쓴다 — 통계 분석 단계가 여기서
// 시계열을 그대로 뽑아 계산할 수 있다. 모델은 값을 만들지 않는다.
const { fetchBuffer } = require("./http");
const { tokens } = require("./agencyBoards");
const { cached, HOUR } = require("./apiCache");

const BASE = "https://kosis.kr/openapi";
const MAX_ROWS = 400;
const MAX_TEXT_CHARS = 9000;

const keyOf = () => process.env.KOSIS_API_KEY || "";
const hasKosisKey = () => !!keyOf();

// 같은 조회는 24시간 저장본을 쓴다 (인증키는 저장 키에서 뺀다).
async function call(url) {
  const key = url.replace(/apiKey=[^&]+/, "apiKey=KEY");
  return cached("kosis", key, 24 * HOUR, () => callRaw(url));
}

async function callRaw(url) {
  // 값 응답은 수 MB 가 될 수 있어 본문을 자르지 않는 내려받기를 쓴다 (잘리면 JSON 이 깨진다).
  const { buffer } = await fetchBuffer(url, {
    timeoutMs: 40000,
    maxBytes: 25 * 1024 * 1024,
  });
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error("KOSIS 응답을 읽지 못했습니다");
  }
}

/** KOSIS 는 실패를 {err, errMsg} 로 돌려준다 (자료 없음 err=30 은 정상적인 빈 결과로 본다). */
function unwrap(res) {
  if (Array.isArray(res)) return res;
  if (res && res.err === "30") return [];
  if (res && res.err)
    throw new Error(`KOSIS 오류 ${res.err}: ${res.errMsg || ""}`.trim());
  return [];
}

/** 통계표 검색. */
async function searchTables(query, { limit = 5 } = {}) {
  if (!hasKosisKey() || !String(query || "").trim()) return [];
  const url =
    `${BASE}/statisticsSearch.do?method=getList&apiKey=${encodeURIComponent(keyOf())}` +
    `&vwCd=MT_ZTITLE&parentListId=&searchNm=${encodeURIComponent(query)}` +
    `&format=json&jsonVD=Y&startCount=1&resultCount=${limit}`;
  const rows = unwrap(await call(url));
  return rows
    .filter((r) => r.ORG_ID && r.TBL_ID)
    .map((r) => ({
      orgId: String(r.ORG_ID),
      tblId: String(r.TBL_ID),
      title: r.TBL_NM || "",
      org: r.ORG_NM || "",
      stat: r.STAT_NM || "",
      path: r.MT_ATITLE || "",
      contents: String(r.CONTENTS || "").slice(0, 300),
    }));
}

const PERIOD_CODES = [
  // 값이 많은(촘촘한) 주기를 먼저 쓴다. 가져올 기간 수는 주기마다 다르다.
  { name: "월", code: "M", count: 24 },
  { name: "분기", code: "Q", count: 12 },
  { name: "반기", code: "H", count: 8 },
  { name: "년", code: "Y", count: 10 },
];

/** 표의 주기·분류 단계를 읽어 자료 요청에 맞는 값을 정한다. */
async function describeTable({ orgId, tblId }) {
  const key = encodeURIComponent(keyOf());
  const common = `&apiKey=${key}&format=json&jsonVD=Y&orgId=${orgId}&tblId=${tblId}`;
  const prd = unwrap(
    await call(`${BASE}/statisticsData.do?method=getMeta&type=PRD${common}`)
  );
  const periods = PERIOD_CODES.filter((p) =>
    prd.some((r) => r.PRD_SE === p.name)
  );
  // 분류 단계 수: 항목 메타(ITM)에 항목(ITEM)과 분류(C…) 단계가 함께 들어 있다. ITEM 을 뺀 서로 다른
  // 단계의 수가 요청에 넣어야 할 objL 의 개수다 (분류가 없는 표는 0).
  let levels = 0;
  try {
    const itm = unwrap(
      await call(`${BASE}/statisticsData.do?method=getMeta&type=ITM${common}`)
    );
    levels = new Set(
      itm.map((r) => r.OBJ_ID).filter((id) => id && id !== "ITEM")
    ).size;
  } catch {
    levels = 0;
  }
  return { periods, levels: Math.min(levels, 8), prd };
}

/** 값 행을 한 줄씩의 표 텍스트로. 시리즈(항목·분류)별로 묶어 기간순으로 늘어놓아 시계열이 끊기지 않게 한다. */
function rowsToText(rows) {
  const cls = (r) =>
    [r.C1_NM, r.C2_NM, r.C3_NM, r.C4_NM, r.C5_NM, r.C6_NM, r.C7_NM, r.C8_NM]
      .filter(Boolean)
      .join(" > ");
  // "전국·전체·합계·총지수" 같은 총괄 분류를 앞에 둔다 (글자 수 제한 때문에 앞쪽만 근거로 쓰인다).
  const total = (r) =>
    /전국|전체|합계|총지수|총계|^계$/.test(cls(r)) ? "0" : "1";
  const sorted = [...rows].sort((a, b) =>
    `${total(a)}|${a.ITM_ID}|${cls(a)}|${a.PRD_DE}`.localeCompare(
      `${total(b)}|${b.ITM_ID}|${cls(b)}|${b.PRD_DE}`
    )
  );
  const lines = ["기간 | 항목 | 분류 | 값(단위)"];
  for (const r of sorted.slice(0, MAX_ROWS))
    lines.push(
      `${r.PRD_DE} | ${r.ITM_NM || ""} | ${cls(r) || "전체"} | ${r.DT}${r.UNIT_NM ? ` (${r.UNIT_NM})` : ""}`
    );
  return lines.join("\n").slice(0, MAX_TEXT_CHARS);
}

/** 통계표의 최근 값. 못 가져오면 null. */
async function fetchTableValues({ orgId, tblId }) {
  const meta = await describeTable({ orgId, tblId });
  const period = meta.periods[0];
  if (!period) return null;
  const key = encodeURIComponent(keyOf());
  const objs = Array.from(
    { length: meta.levels },
    (_, i) => `&objL${i + 1}=ALL`
  ).join("");
  // 표가 크면 KOSIS 가 한 번에 주는 칸 수 제한(오류 31)에 걸린다 — 가져올 기간 수를 줄여 다시 시도한다.
  let rows = [];
  for (const count of [period.count, 6, 2]) {
    const url =
      `${BASE}/Param/statisticsParameterData.do?method=getList&apiKey=${key}` +
      `&itmId=ALL${objs}&format=json&jsonVD=Y&prdSe=${period.code}&newEstPrdCnt=${count}` +
      `&orgId=${orgId}&tblId=${tblId}`;
    try {
      rows = unwrap(await call(url));
      break;
    } catch (e) {
      if (!/KOSIS 오류 31/.test(e.message)) throw e;
    }
  }
  if (!rows.length) return null;
  const last = rows
    .map((r) => r.PRD_DE)
    .sort()
    .at(-1);
  return {
    periodName: period.name,
    latest: last,
    rowCount: rows.length,
    text: rowsToText(rows),
  };
}

/**
 * 질문에 맞는 통계표를 찾아 값까지 읽어 "공식 자료" 항목으로 돌려준다.
 * @returns {Promise<Array>} collectOfficial 과 같은 모양 {agency,title,link,date,body,attachments}
 */
async function collectKosis(query, { tables = 2 } = {}) {
  if (!hasKosisKey()) return [];
  let found = [];
  try {
    found = await searchTables(query, { limit: 10 });
    // 길고 구체적인 질문은 결과가 없는 경우가 많아 앞 세 단어로 줄여 한 번 더 찾는다.
    const words = String(query).trim().split(/\s+/);
    if (!found.length && words.length > 3)
      found = await searchTables(words.slice(0, 3).join(" "), { limit: 10 });
  } catch (e) {
    console.error(`[analysisReport] KOSIS 검색 실패: ${e.message}`);
    return [];
  }
  // 검색 순위만 믿으면 이름만 비슷한 엉뚱한 표(협회 조사 등)가 올라온다 — 질문 단어와 겹치는 표만 쓰고,
  // 겹침이 많은 순으로, 같으면 통계청(국가데이터처) 표를 먼저 쓴다.
  const toks = tokens(query);
  const score = (t) =>
    toks.filter((w) => `${t.title} ${t.stat} ${t.path}`.includes(w)).length;
  found = found
    .map((t) => ({ t, sc: score(t) }))
    .filter((x) => x.sc > 0)
    .sort(
      (a, b) =>
        b.sc - a.sc ||
        Number(/국가데이터처|통계청/.test(b.t.org)) -
          Number(/국가데이터처|통계청/.test(a.t.org))
    )
    .map((x) => x.t);
  const out = [];
  for (const t of found.slice(0, tables)) {
    const link = `https://kosis.kr/statHtml/statHtml.do?orgId=${t.orgId}&tblId=${t.tblId}`;
    try {
      const values = await fetchTableValues(t);
      out.push({
        agency: `통계청 KOSIS(${t.org})`,
        title: t.title,
        link,
        date: values?.latest || "",
        snippet: t.contents,
        body: [
          t.stat && `통계: ${t.stat}`,
          t.path && `경로: ${t.path}`,
          t.contents && `내용: ${t.contents}`,
        ]
          .filter(Boolean)
          .join("\n"),
        attachments: values
          ? [
              {
                name: `KOSIS ${t.tblId} 최근 ${values.periodName} 값 (${values.rowCount}개)`,
                text: values.text,
              },
            ]
          : [],
      });
    } catch (e) {
      console.error(
        `[analysisReport] KOSIS 자료 읽기 실패 (${t.tblId}): ${e.message}`
      );
      out.push({
        agency: `통계청 KOSIS(${t.org})`,
        title: t.title,
        link,
        date: "",
        snippet: t.contents,
        body: `경로: ${t.path}\n(값을 읽지 못함 — 표 이름만 근거로 사용)`,
        attachments: [],
      });
    }
  }
  return out;
}

module.exports = {
  hasKosisKey,
  searchTables,
  describeTable,
  fetchTableValues,
  collectKosis,
  rowsToText,
  unwrap,
};
