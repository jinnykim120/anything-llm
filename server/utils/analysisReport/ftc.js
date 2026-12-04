// [분석보고서] 공정거래위원회 의결서(국가법령정보 공동활용 API, target=ftc) — 최근 몇 년의 과징금 부과 현황을 직접 집계한다.
// 키는 법령 API 와 같은 LAW_API_OC. 의결서 한 건씩 읽어야 금액을 알 수 있어서 결과를 디스크에 쌓아 두고(storage/ftc-decisions.json)
// 한 번에 일정 시간(예산)만 새로 읽는다. 못 읽은 건수는 "집계 범위"로 밝혀 모델이 부분 집계임을 알게 한다.
//
//   1) lawSearch.do (본문에 '과징금' 포함, 최신순)  → 결정일·사건명·결정문 번호 목록 (100건씩)
//   2) lawService.do (결정문 번호)                  → 주문에서 과징금액(원)을 뽑는다
//   3) 연도·위반 유형별로 건수와 금액을 합친다 (금액은 주문에 적힌 숫자의 합 — 추정치)
const fs = require("fs");
const path = require("path");
const { fetchBuffer } = require("./http");
const { cached, HOUR } = require("./apiCache");

const BASE = "https://www.law.go.kr/DRF";
const keyOf = () => process.env.LAW_API_OC || "";
const CACHE =
  process.env.NEXUS_FTC_CACHE ||
  path.resolve(
    process.env.STORAGE_DIR || path.resolve(__dirname, "../../storage"),
    "ftc-decisions.json"
  );

// 과징금 부과 자체가 아닌 후속·부수 의결은 집계에서 뺀다.
const SKIP = /납부기한|분할납부|이의신청|재심|집행정지|시정조치\s*이행|재산정/;
const TYPES = [
  ["부당한 공동행위(담합)", /공동행위|담합/],
  ["하도급", /하도급/],
  ["가맹·대규모유통", /가맹|대규모유통|대리점/],
  ["표시·광고·소비자", /광고|표시|소비자|전자상거래/],
  ["불공정거래·지원행위", /불공정|지원행위|거래상 지위|사익편취|부당한 이익/],
  ["기업결합·지주회사", /기업결합|지주회사|자회사|계열/],
];
const typeOf = (name = "") =>
  (TYPES.find(([, re]) => re.test(name)) || ["기타"])[0];

// 목록 쪽(lawSearch)은 3시간, 의결서 본문(lawService)은 바뀌지 않아 한 달 저장해 둔다.
async function call(pathName, params) {
  const ttl = pathName === "lawSearch.do" ? 3 * HOUR : 30 * 24 * HOUR;
  return cached("ftc", `${pathName}?${new URLSearchParams(params)}`, ttl, () =>
    callRaw(pathName, params)
  );
}

async function callRaw(pathName, params) {
  const qs = new URLSearchParams({ OC: keyOf(), type: "JSON", ...params });
  const { buffer } = await fetchBuffer(`${BASE}/${pathName}?${qs}`, {
    timeoutMs: 25000,
    maxBytes: 15 * 1024 * 1024,
  });
  return JSON.parse(buffer.toString("utf8"));
}

const toIso = (d = "") => {
  const m = String(d).match(/(\d{4})\.(\d{1,2})\.(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
};

/** 주문에서 과징금액(원)의 합. 과징금 문구가 없거나 금액이 없으면 null. */
function extractFine(order = "") {
  const text = String(order).replace(/\s+/g, " ");
  const at = text.indexOf("과징금");
  if (at < 0) return null;
  let sum = 0;
  let found = false;
  for (const m of text.slice(at).matchAll(/(\d{1,3}(?:,\d{3})+)\s*원/g)) {
    const v = Number(m[1].replace(/,/g, ""));
    if (v >= 1_000_000) {
      sum += v;
      found = true;
    }
  }
  return found ? sum : null;
}

function load() {
  try {
    return JSON.parse(fs.readFileSync(CACHE, "utf8"));
  } catch {
    return { decisions: {} };
  }
}
function save(db) {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(db));
}

/** 최근 years 년의 의결서 목록(과징금 언급 본문, 최신순). */
async function listRecent(years, maxPages = 40) {
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - years);
  const cut = cutoff.toISOString().slice(0, 10);
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const res = await call("lawSearch.do", {
      target: "ftc",
      query: "과징금",
      search: "2",
      sort: "ddes",
      display: "100",
      page: String(page),
    });
    let rows = res?.Ftc?.ftc || [];
    if (!Array.isArray(rows)) rows = [rows];
    if (!rows.length) break;
    let reachedOld = false;
    for (const r of rows) {
      const date = toIso(r.결정일자);
      if (date && date < cut) {
        reachedOld = true;
        continue;
      }
      if (r.문서유형 && r.문서유형 !== "의결서") continue;
      if (SKIP.test(r.사건명 || "")) continue;
      out.push({
        id: String(r.결정문일련번호),
        date,
        caseNo: r.사건번호 || "",
        name: r.사건명 || "",
      });
    }
    if (reachedOld) break;
  }
  return out;
}

async function readFine(id) {
  const res = await call("lawService.do", { target: "ftc", ID: id });
  return extractFine(res?.FtcService?.주문);
}

let building = null;
/**
 * 목록을 갱신하고 아직 안 읽은 의결서를 시간 예산 안에서 읽어 캐시에 쌓는다.
 * @returns {Promise<{db, total, read}>}
 */
async function buildIndex({
  years = 5,
  budgetMs = 70000,
  concurrency = 8,
} = {}) {
  const db = load();
  const list = await listRecent(years);
  for (const d of list)
    if (!db.decisions[d.id]) db.decisions[d.id] = { ...d, fine: undefined };
  const todo = list.filter((d) => db.decisions[d.id].fine === undefined);
  const t0 = Date.now();
  let i = 0;
  let sinceSave = 0;
  const worker = async () => {
    while (i < todo.length && Date.now() - t0 < budgetMs) {
      const d = todo[i++];
      try {
        db.decisions[d.id].fine = await readFine(d.id); // null = 과징금 없음
      } catch {
        /* 다음 기회에 다시 읽는다 */
      }
      if (++sinceSave >= 40) {
        save(db);
        sinceSave = 0;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  save(db);
  const ids = new Set(list.map((d) => d.id));
  const read = list.filter((d) => db.decisions[d.id].fine !== undefined).length;
  return { db, ids, total: list.length, read };
}

const won = (n) =>
  n >= 1e8
    ? `${(n / 1e8).toFixed(n >= 1e10 ? 0 : 1)}억원`
    : `${Math.round(n / 1e4)}만원`;

/** 연도·유형별 집계 표를 만든다. */
function summarize(db, ids, years) {
  const rows = [...ids]
    .map((id) => db.decisions[id])
    .filter((d) => d && d.fine !== undefined);
  const byYear = new Map();
  const byType = new Map();
  for (const d of rows) {
    const y = d.date.slice(0, 4);
    if (!y) continue;
    const y1 = byYear.get(y) || { n: 0, fined: 0, sum: 0, max: 0 };
    y1.n += 1;
    if (d.fine) {
      y1.fined += 1;
      y1.sum += d.fine;
      y1.max = Math.max(y1.max, d.fine);
    }
    byYear.set(y, y1);
    const key = `${y}|${typeOf(d.name)}`;
    const t1 = byType.get(key) || { n: 0, sum: 0 };
    if (d.fine) {
      t1.n += 1;
      t1.sum += d.fine;
    }
    byType.set(key, t1);
  }
  const yearLines = [...byYear.keys()].sort().map((y) => {
    const v = byYear.get(y);
    return `${y} | ${v.n} | ${v.fined} | ${v.sum} | ${v.max}`;
  });
  const typeLines = [...byType.keys()]
    .sort()
    .filter((k) => byType.get(k).n > 0)
    .map((k) => {
      const [y, t] = k.split("|");
      const v = byType.get(k);
      return `${y} | ${t} | ${v.n} | ${v.sum}`;
    });
  const top = rows
    .filter((d) => d.fine)
    .sort((a, b) => b.fine - a.fine)
    .slice(0, 15)
    .map((d) => `${d.date} | ${d.name.slice(0, 70)} | ${d.fine} | ${d.caseNo}`);
  return { yearLines, typeLines, top };
}

/**
 * @returns {Promise<Array>} 공식 자료 항목 한 개 (연도별 과징금 집계 표 포함)
 */
async function collectFtc({ years = 5, budgetMs = 70000 } = {}) {
  if (!keyOf()) return [];
  try {
    const { db, ids, total, read } = await buildIndex({ years, budgetMs });
    if (!total) return [];
    if (read < total && !building) {
      // 못 읽은 건은 응답을 막지 않고 뒤에서 계속 읽어 다음 요청이 더 많이 쓰게 한다.
      building = buildIndex({ years, budgetMs: 10 * 60 * 1000 })
        .catch(() => null)
        .finally(() => (building = null));
    }
    const { yearLines, typeLines, top } = summarize(db, ids, years);
    const since = new Date();
    since.setFullYear(since.getFullYear() - years);
    const coverage = `집계 범위: ${since.toISOString().slice(0, 10)}부터 오늘까지(첫 해와 올해는 일부 기간) 최근 ${years}년 과징금 언급 의결서 ${total}건 중 ${read}건의 주문을 읽어 집계함${read < total ? ` (나머지 ${total - read}건은 읽는 중 — 연도별 합계는 하한선)` : ""}. 금액은 주문에 적힌 과징금액의 합(원)이며 이의신청·소송 결과는 반영하지 않음.`;
    return [
      {
        agency: "공정거래위원회 의결서 (국가법령정보)",
        title: `공정위 의결서 연도별 과징금 집계 (최근 ${years}년)`,
        link: "https://www.law.go.kr/LSW/ftcInfoP.do",
        date: new Date().toISOString().slice(0, 10),
        snippet: "",
        body: coverage,
        attachments: [
          {
            name: "연도별 집계",
            text: `연도 | 의결서 수 | 과징금 부과 건수 | 과징금 합계(원) | 최대 1건(원)\n${yearLines.join("\n")}`,
          },
          {
            name: "연도·위반유형별 과징금",
            text: `연도 | 위반 유형 | 부과 건수 | 과징금 합계(원)\n${typeLines.join("\n")}`,
          },
          {
            name: "과징금 상위 15건",
            text: `결정일 | 사건명 | 과징금(원) | 사건번호\n${top.join("\n")}`,
          },
        ],
      },
    ];
  } catch (e) {
    console.error(`[analysisReport] 공정위 의결서 집계 실패: ${e.message}`);
    return [];
  }
}

module.exports = { collectFtc, extractFine, typeOf, summarize, won };
