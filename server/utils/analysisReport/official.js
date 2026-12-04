// [분석보고서] 공식 자료 수집 — 뉴스 말고 통계청·공정위·개인정보위·법원·법제처·한국은행·정부 부처가
// 낸 원자료(통계·보도자료·의결·판결·법령)를 찾아 읽는다.
//
//   1) 기관별 도메인으로 좁힌 웹 검색(Bing, site: 연산자) → 기관 사이트의 결과만 남긴다.
//   2) 페이지 본문을 읽고, 첨부(엑셀·CSV·PDF·한글)가 있으면 앞의 몇 개를 내려받아 본문을 뽑는다
//      (통계 수치는 대개 첨부 표에 있다). 파싱은 collector(업로드와 같은 경로)를 쓰되 아카이브에는 저장하지 않는다.
//   3) 못 읽은 것은 제목·요약만 근거로 쓰고 "미확인"으로 둔다.
// 키가 필요한 오픈 API(KOSIS·공공데이터포털)는 쓰지 않는다 — 키 없이 읽히는 공개 페이지와 첨부만 쓴다.
const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const { fetchText, htmlToText } = require("./research");
const { fetchBuffer } = require("./http");
const { searchBoards } = require("./agencyBoards");
const { hasKosisKey, collectKosis } = require("./kosis");
const { hasLawKey, collectLaw } = require("./law");
const { hasEcosKey, collectEcos } = require("./ecos");
const { collectFtc } = require("./ftc");

const AGENCIES = {
  통계청: {
    label: "통계청(국가데이터처)",
    domains: ["kostat.go.kr", "kosis.kr", "index.go.kr", "sgis.kostat.go.kr"],
  },
  공정위: { label: "공정거래위원회", domains: ["ftc.go.kr"] },
  개인정보위: { label: "개인정보보호위원회", domains: ["pipc.go.kr"] },
  법원: { label: "법원", domains: ["scourt.go.kr", "law.go.kr"] },
  법제처: { label: "법제처", domains: ["law.go.kr", "moleg.go.kr"] },
  한국은행: { label: "한국은행", domains: ["bok.or.kr", "ecos.bok.or.kr"] },
  정부: {
    label: "정부·공공기관",
    domains: ["korea.kr", "data.go.kr", "go.kr"],
  },
};

const MAX_BODY_CHARS = 3500;
const MAX_ATTACH_CHARS = 6000;
const ATTACH_EXT = /\.(xlsx?|csv|pdf|hwpx?|docx?)(?:$|[?#])/i;
const ATTACH_PRIORITY = {
  xlsx: 0,
  xls: 0,
  csv: 0,
  pdf: 1,
  hwpx: 2,
  hwp: 2,
  docx: 3,
  doc: 3,
};
const HOTDIR = path.resolve(__dirname, "../../../collector/hotdir");

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
const inDomains = (url, domains) => {
  const host = hostOf(url);
  return domains.some((d) => host === d || host.endsWith(`.${d}`));
};

/** DuckDuckGo 결과 링크는 //duckduckgo.com/l/?uddg=<인코딩된 실제 주소> 로 감싸여 있다. */
function unwrapDdg(href = "") {
  try {
    const u = new URL(href.startsWith("//") ? `https:${href}` : href);
    const target = u.searchParams.get("uddg");
    return target ? decodeURIComponent(target) : href;
  } catch {
    return href;
  }
}

/** DuckDuckGo lite 결과 HTML → [{title, link, snippet}] */
function parseDdgLite(html = "") {
  const out = [];
  const re =
    /<a[^>]*href="([^"]+)"[^>]*class=['"]result-link['"][^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<td[^>]*class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/td>)?/g;
  for (const [, href, titleHtml, snippetHtml] of html.matchAll(re)) {
    const link = unwrapDdg(href.replace(/&amp;/g, "&"));
    const title = htmlToText(titleHtml).replace(/\s+/g, " ").trim();
    const snippet = snippetHtml
      ? htmlToText(snippetHtml).replace(/\s+/g, " ").trim()
      : "";
    if (title && /^https?:/i.test(link)) out.push({ title, link, snippet });
  }
  return out;
}

// ---- 검색 엔진(DuckDuckGo lite) — 기관 게시판에 없는 오래된 자료를 보완한다.
// 자동 요청을 막는 경우가 있어(캡차) 간격을 두고, 막히면 한동안 쓰지 않으며, 같은 검색은 재사용한다.
const ENGINE_GAP_MS = 2500;
const ENGINE_BLOCK_MS = 30 * 60 * 1000;
const ENGINE_CACHE_MS = 60 * 60 * 1000;
let engineBlockedUntil = 0;
let engineLastAt = 0;
const engineCache = new Map();

async function engineSearch({ agency, domain, query, domains, label, limit }) {
  if (Date.now() < engineBlockedUntil) return [];
  const key = `${domain}|${query}`;
  const hit = engineCache.get(key);
  if (hit && Date.now() - hit.at < ENGINE_CACHE_MS) return hit.rows;
  const wait = engineLastAt + ENGINE_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  engineLastAt = Date.now();
  try {
    const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(`${query} site:${domain}`)}`;
    const html = await fetchText(url, { timeoutMs: 15000 });
    if (/bots use DuckDuckGo|anomaly/i.test(html)) {
      engineBlockedUntil = Date.now() + ENGINE_BLOCK_MS;
      console.error(
        "[analysisReport] 검색 엔진이 자동 요청을 막았습니다 — 30분간 기관 게시판만 사용합니다."
      );
      return [];
    }
    const rows = parseDdgLite(html)
      .filter((r) => inDomains(r.link, domains))
      .slice(0, limit)
      .map((r) => ({ ...r, agency: label }));
    engineCache.set(key, { at: Date.now(), rows });
    return rows;
  } catch (e) {
    console.error(
      `[analysisReport] 공식 자료 검색 실패 (${agency}/${domain}): ${e.message}`
    );
    return [];
  }
}

/**
 * 기관의 공식 자료를 찾는다: ① 기관 게시판 목록(안정적, 최근 자료) → ② 모자라면 검색 엔진(오래된 자료).
 */
async function searchOfficial({ agency, query, limit = 5 }) {
  const info = AGENCIES[agency] || AGENCIES.정부;
  const seen = new Set();
  const rows = [];
  const add = (list) =>
    list.forEach((r) => {
      if (rows.length >= limit || seen.has(r.link)) return;
      seen.add(r.link);
      rows.push({ ...r, agency: info.label });
    });

  add(await searchBoards({ agency, query, limit }));
  if (rows.length < Math.min(limit, 3)) {
    for (const domain of info.domains.slice(0, 2)) {
      add(
        await engineSearch({
          agency,
          domain,
          query,
          domains: info.domains,
          label: info.label,
          limit,
        })
      );
      if (rows.length >= limit) break;
    }
  }
  return rows;
}

const guessDate = (text = "") => {
  const m = String(text)
    .slice(0, 1500)
    .match(/(20\d\d)\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : "";
};

/** 페이지 HTML 에서 첨부 파일 링크를 뽑는다 (확장자가 보이는 것만, 엑셀 우선). */
function findAttachments(html = "", baseUrl = "") {
  const found = new Map();
  for (const [, href, inner] of html.matchAll(
    /<a[^>]+href="([^"#]+)"[^>]*>([\s\S]*?)<\/a>/gi
  )) {
    const label = htmlToText(inner).replace(/\s+/g, " ").trim();
    const extHere = (href.match(ATTACH_EXT) ||
      label.match(ATTACH_EXT) ||
      [])[1];
    if (!extHere) continue;
    let abs;
    try {
      abs = new URL(href.replace(/&amp;/g, "&"), baseUrl).toString();
    } catch {
      continue;
    }
    if (!found.has(abs))
      found.set(abs, {
        url: abs,
        name: label || abs.split("/").pop(),
        ext: extHere.toLowerCase(),
      });
  }
  return [...found.values()].sort(
    (a, b) => (ATTACH_PRIORITY[a.ext] ?? 9) - (ATTACH_PRIORITY[b.ext] ?? 9)
  );
}

/** 내려받은 파일을 collector 로 파싱해 본문을 돌려준다 (아카이브에 저장하지 않음). */
async function parseDownloaded({ buffer, name }) {
  const { parseUploadEphemeral } = require("../files/parseUploadEphemeral");
  fs.mkdirSync(HOTDIR, { recursive: true });
  const safe = String(name || "file")
    .replace(/[\\/:*?"<>|\s]+/g, "_")
    .slice(-60);
  const filename = `${uuidv4().slice(0, 8)}-${safe}`;
  const file = path.join(HOTDIR, filename);
  fs.writeFileSync(file, buffer);
  try {
    const doc = await parseUploadEphemeral(filename);
    return String(doc.pageContent || "");
  } finally {
    fs.rmSync(file, { force: true });
  }
}

/** 결과 하나를 읽는다: 첨부 파일 링크면 파일을, 아니면 페이지 본문(+첨부)을 읽는다. */
async function readResult(result, { attachBudget }) {
  const base = { ...result, date: "", body: null, attachments: [] };
  try {
    if (ATTACH_EXT.test(result.link)) {
      if (attachBudget.left <= 0) return base;
      attachBudget.left -= 1;
      const { buffer } = await fetchBuffer(result.link);
      const ext = (result.link.match(ATTACH_EXT) || [])[1] || "bin";
      const text = await parseDownloaded({
        buffer,
        name: `${result.title}.${ext}`,
      });
      return {
        ...base,
        body: text.slice(0, MAX_ATTACH_CHARS) || null,
        date: guessDate(text),
      };
    }
    const html = await fetchText(result.link, { timeoutMs: 15000 });
    const text = htmlToText(html);
    const attachments = [];
    for (const att of findAttachments(html, result.link)) {
      if (attachments.length >= 2 || attachBudget.left <= 0) break;
      attachBudget.left -= 1;
      try {
        const { buffer } = await fetchBuffer(att.url);
        const attText = await parseDownloaded({
          buffer,
          name: att.name.endsWith(att.ext)
            ? att.name
            : `${att.name}.${att.ext}`,
        });
        if (attText.trim())
          attachments.push({
            name: att.name.slice(0, 80),
            text: attText.slice(0, MAX_ATTACH_CHARS),
          });
      } catch (e) {
        console.error(
          `[analysisReport] 첨부 읽기 실패 (${att.name}): ${e.message}`
        );
      }
    }
    return {
      ...base,
      date: result.date || guessDate(text),
      body: text.length >= 120 ? text.slice(0, MAX_BODY_CHARS) : null,
      attachments,
    };
  } catch (e) {
    return { ...base, readError: e.message };
  }
}

/**
 * @param {Array<{agency:string, query:string}>} requests
 * @returns {Promise<Array>} [{agency,title,link,snippet,date,body,attachments}]
 */
async function collectOfficial(
  requests = [],
  { perQuery = 3, readCount = 6, attachMax = 3 } = {}
) {
  // 통계청 요청은 KOSIS 통계표(키가 있을 때)를 먼저 읽는다 — 값이 표로 들어 있어 통계 분석에 바로 쓴다.
  const kosisItems = [];
  if (hasKosisKey())
    for (const r of requests
      .filter((x) => x && x.agency === "통계청" && String(x.query || "").trim())
      .slice(0, 2))
      kosisItems.push(
        ...(await collectKosis(String(r.query).trim(), { tables: 2 }))
      );
  // 법원·법제처 요청은 국가법령정보 API(키가 있을 때)로 조문·판례 본문을 먼저 읽는다.
  const lawReqs = requests.filter(
    (x) =>
      x &&
      (x.agency === "법원" || x.agency === "법제처") &&
      String(x.query || "").trim()
  );
  const lawItems = hasLawKey() ? await collectLaw(lawReqs) : [];
  // 한국은행 요청은 ECOS 통계표(키가 있을 때)의 최근 값을 먼저 읽는다.
  const ecosItems = [];
  if (hasEcosKey())
    for (const r of requests
      .filter(
        (x) => x && x.agency === "한국은행" && String(x.query || "").trim()
      )
      .slice(0, 2))
      ecosItems.push(
        ...(await collectEcos(String(r.query).trim(), { tables: 2 }))
      );
  // 공정위 요청이 있으면 의결서(국가법령정보)에서 최근 5년 과징금 부과 현황을 직접 집계해 붙인다.
  const ftcItems =
    hasLawKey() && requests.some((x) => x && x.agency === "공정위")
      ? await collectFtc({ years: 5 })
      : [];
  const batches = await Promise.all(
    requests
      .filter((r) => r && String(r.query || "").trim())
      .slice(0, 5)
      .map((r) =>
        searchOfficial({
          agency: r.agency,
          query: String(r.query).trim(),
          limit: perQuery,
        })
      )
  );
  const seen = new Set();
  const results = batches
    .flat()
    .filter((r) => (seen.has(r.link) ? false : seen.add(r.link)));
  const attachBudget = { left: attachMax };
  // 첨부 파싱은 서버 부하가 커서 한 번에 한 건씩 읽는다(순서가 곧 우선순위).
  const out = [];
  for (let i = 0; i < results.length; i++)
    out.push(
      i < readCount
        ? await readResult(results[i], { attachBudget })
        : { ...results[i], date: "", body: null, attachments: [] }
    );
  return [...kosisItems, ...ecosItems, ...ftcItems, ...lawItems, ...out];
}

module.exports = {
  AGENCIES,
  parseDdgLite,
  unwrapDdg,
  findAttachments,
  guessDate,
  searchOfficial,
  collectOfficial,
  inDomains,
};
