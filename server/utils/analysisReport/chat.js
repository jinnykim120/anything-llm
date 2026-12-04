// [분석보고서 tool] 대화로 이어 가며 고치는 보고서 엔진.
//
// 매번 처음부터 다시 쓰지 않는다. 한 번의 대화(턴)는 이렇게 흐른다:
//   1) 계획   — 지금까지의 대화 + 현재 보고서 목차 + 새 요청을 보고, 무엇을 더 조사하고
//               어느 절을 새로 쓰거나(add) 고치거나(rewrite) 뺄지(remove) 정한다.
//   2) 조사   — 계획이 요청한 검색어로만 외부 뉴스·사내 자료를 찾는다 (이미 모은 근거는 재사용).
//   3) 작성   — 바뀌는 절만 다시 쓴다. 나머지 절은 글자 그대로 둔다.
//   4) 요약   — 절이 충분히 쌓였고 내용이 바뀌었으면 맨 앞 비교표를 갱신한다.
// 보고서는 markdown 한 덩어리로 주고받는다(서버는 상태를 갖지 않는다) — 화면에서 손으로 고친
// 내용도 그 markdown 에 담겨 오므로, 다음 턴이 그 위에서 이어진다.
const { collectNews } = require("./research");
const { collectOfficial } = require("./official");
const { collectWide } = require("./wide");
const { assignIds } = require("./refs");
const { writingStyleBlock, CHART_RULES } = require("../prompts/writingStyle");
const writingStyleBlockSafe = () => writingStyleBlock({ charts: false });
const { METHOD_SCHEMAS } = require("../stats/methodSchemas");
const {
  methodList,
  normalizeStatsPlan,
  statsSectionBody,
  runStatsStep,
  STATS_HEADING,
} = require("./statsStep");
const { collectInternal } = require("./internal");
const {
  SECTIONS,
  SYSTEM_PROMPT,
  scrubInternalIds,
  demoteHeadings,
} = require("./index");

const BANNER = "내부 분석 자료 · 법무 검토 전 · 외부 공유 금지";
const SUMMARY_HEADING = "요약";
const BALANCE_HEADING = "관점 점검";
const MIN_SECTIONS_FOR_SUMMARY = 3;
const MAX_HISTORY_TURNS = 14;
const EVIDENCE_NEWS_MAX = 14;
const EVIDENCE_INTERNAL_MAX = 24;
const EVIDENCE_OFFICIAL_MAX = 10;
const EVIDENCE_WEB_MAX = 14;

// ------------------------------------------------------------------ markdown ↔ 절
/** "# 제목 / > 배너 / ## 절…" 형태의 markdown 을 제목과 절 목록으로 나눈다. */
function parseReport(markdown = "") {
  const lines = String(markdown || "").split(/\r?\n/);
  let title = "";
  const sections = [];
  let cur = null;
  for (const line of lines) {
    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    if (h1 && !title && !cur) {
      title = h1[1].trim();
    } else if (h2) {
      cur = { heading: h2[1].trim(), body: [] };
      sections.push(cur);
    } else if (cur) {
      cur.body.push(line);
    }
  }
  return {
    title,
    sections: sections.map((s) => ({
      heading: s.heading,
      body: s.body.join("\n").trim(),
    })),
  };
}

function composeReport({ title, asOf, sections }) {
  return [
    `# ${title}`,
    "",
    `> ${BANNER} · 기준 날짜 ${asOf}`,
    "",
    ...sections.flatMap((s) => [`## ${s.heading}`, s.body, ""]),
  ].join("\n");
}

const norm = (s) =>
  String(s || "")
    .replace(/^\d+\.\s*/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
const sameHeading = (a, b) => norm(a) === norm(b);

/** 절 제목 앞의 번호("1. ")를 순서대로 다시 매긴다 (요약은 번호 없이). */
function renumber(sections) {
  let n = 0;
  return sections.map((s) => {
    if (sameHeading(s.heading, SUMMARY_HEADING))
      return { ...s, heading: SUMMARY_HEADING };
    n += 1;
    return { ...s, heading: `${n}. ${s.heading.replace(/^\d+\.\s*/, "")}` };
  });
}

// ------------------------------------------------------------------ 근거 저장소
function mergeEvidence(
  prev = {},
  news = [],
  internal = [],
  official = [],
  web = []
) {
  const base = assignIds(prev);
  const oldNews = base.news;
  const oldInternal = base.internal;
  const oldOfficial = base.official;
  const oldWeb = base.web;
  const seenN = new Set(oldNews.map((n) => n.title));
  const seenI = new Set(oldInternal.map((p) => String(p.text).slice(0, 120)));
  const seenO = new Set(oldOfficial.map((o) => o.link));
  const seenW = new Set(oldWeb.map((w) => `${w.kind}|${w.title}`));
  const addNews = news
    .filter((n) => !seenN.has(n.title))
    .map((n) => ({
      title: n.title,
      date: n.date,
      source: n.source,
      link: n.link || "",
      body: n.body ? n.body.slice(0, 1800) : null,
    }));
  const addInternal = internal
    .filter((p) => !seenI.has(String(p.text).slice(0, 120)))
    .map((p) => ({
      title: p.docTitle || p.title || "",
      text: String(p.text).slice(0, 1200),
    }));
  const addOfficial = official
    .filter((o) => o.link && !seenO.has(o.link))
    .map((o) => ({
      agency: o.agency,
      title: o.title,
      link: o.link,
      date: o.date || "",
      body: o.body ? String(o.body).slice(0, 2500) : null,
      attachments: (o.attachments || []).slice(0, 2).map((a) => ({
        name: a.name,
        text: String(a.text || "").slice(0, 6000),
      })),
    }));
  const addWeb = web
    .filter((w) => !seenW.has(`${w.kind}|${w.title}`))
    .map((w) => ({
      kind: w.kind,
      title: w.title,
      source: w.source || "",
      date: w.date || "",
      link: w.link || "",
      body: w.body ? String(w.body).slice(0, 1500) : null,
    }));
  return assignIds({
    ...base,
    news: [...addNews, ...oldNews].slice(0, EVIDENCE_NEWS_MAX),
    internal: [...addInternal, ...oldInternal].slice(0, EVIDENCE_INTERNAL_MAX),
    official: [...addOfficial, ...oldOfficial].slice(0, EVIDENCE_OFFICIAL_MAX),
    web: [...addWeb, ...oldWeb].slice(0, EVIDENCE_WEB_MAX),
  });
}

function newsText(evidence) {
  const list = evidence.news || [];
  if (!list.length) return "(외부 뉴스 근거 없음 — 외부 사실은 '미확인')";
  return list
    .map((n, i) => {
      const head = `[${n.id || `N${i + 1}`}] (제3자·언론) ${n.date || "날짜 미상"} · ${n.source || "매체 미상"} · ${n.title}`;
      return n.body
        ? `${head}\n${n.body}`
        : `${head}\n(원문을 읽지 못함 — 제목 수준의 정보만 사용)`;
    })
    .join("\n\n");
}

function officialText(evidence) {
  const list = evidence.official || [];
  if (!list.length) return "";
  return list
    .map((o, i) => {
      let host = "";
      try {
        host = new URL(o.link).hostname.replace(/^www\./, "");
      } catch {
        /* 주소 없음 */
      }
      const head = `[${o.id || `O${i + 1}`}] (제3자·공식) ${o.agency} · ${o.date || "날짜 미상"} · ${o.title}${host ? ` (${host})` : ""}`;
      const body = o.body
        ? `\n${o.body}`
        : "\n(본문을 읽지 못함 — 제목 수준의 정보만 사용)";
      const atts = (o.attachments || [])
        .map((a) => `\n[첨부: ${a.name}]\n${a.text}`)
        .join("");
      return head + body + atts;
    })
    .join("\n\n");
}

/**
 * 사내 자료가 "자사가 스스로를 소개·홍보하는 글"인지 제목으로 가늠한다 (지속가능경영보고서·보도자료·수상 소개 등).
 * 이런 자료의 평가·성과 서술은 사실이 아니라 자사 주장이므로, 모델에게 그렇게 알려 준다.
 */
const SELF_PROMOTING =
  /지속가능|ESG|보도자료|수상|선정|공적|CEO|브랜드|홍보|사업보고서|IR|성과|우수/i;
function isSelfPromoting(title = "") {
  return SELF_PROMOTING.test(String(title));
}

function internalText(evidence) {
  const list = evidence.internal || [];
  if (!list.length)
    return "(사내 아카이브에서 관련 대목을 찾지 못함 — 사내 수치는 '미확인')";
  return list
    .map((p, i) => {
      const nature = isSelfPromoting(p.title)
        ? "(자사 작성·홍보성 — 평가·성과는 자사 주장)"
        : "(자사 작성)";
      return `[${p.id || `I${i + 1}`}] ${nature}${p.title ? ` ${p.title}` : ""}\n${p.text}`;
    })
    .join("\n\n");
}

function webText(evidence) {
  const list = evidence.web || [];
  if (!list.length) return "";
  return list
    .map((w, i) => {
      const head = `[${w.id || `W${i + 1}`}] ${w.kind}${w.source ? ` · ${w.source}` : ""}${w.date ? ` · ${w.date}` : ""} · ${w.title}`;
      return w.body
        ? `${head}\n${w.body}`
        : `${head}\n(본문 없음 — 제목 수준의 정보만 사용)`;
    })
    .join("\n\n");
}

function evidenceFor(kind, evidence) {
  if (kind === "none") return "";
  const official = officialText(evidence);
  const web = webText(evidence);
  // 공식 자료·웹 자료는 외부 근거이므로 news·both 에 함께 담는다 (수치는 공식 자료를 우선한다).
  if (kind === "news")
    return [official, newsText(evidence), web].filter(Boolean).join("\n\n");
  if (kind === "internal") return internalText(evidence);
  return [official, newsText(evidence), web, internalText(evidence)]
    .filter(Boolean)
    .join("\n\n");
}

// ------------------------------------------------------------------ LLM 호출
function extractJson(text = "") {
  const t = String(text).trim();
  const attempt = (src) => {
    const start = src.indexOf("{");
    const end = src.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      return JSON.parse(src.slice(start, end + 1));
    } catch {
      return null;
    }
  };
  // 값 안에 ```chart 같은 문구가 들어 있을 수 있어, 코드 블록 정규식보다 전체 파싱을 먼저 한다.
  const whole = attempt(t);
  if (whole) return whole;
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```\s*$/);
  return fenced ? attempt(fenced[1]) : null;
}

async function complete(LLMConnector, system, user, temperature = 0.2) {
  const { textResponse } = await LLMConnector.getChatCompletion(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { temperature }
  );
  const text = String(textResponse || "").trim();
  if (!text) throw new Error("LLM 응답이 비어 있습니다.");
  return text;
}

// ------------------------------------------------------------------ 사용자가 지정한 내부 자료
const PINNED_NOW_CHARS = 9000; // 이번 요청에서 지정한 자료는 길게 읽는다
const PINNED_KEPT_CHARS = 3500; // 앞서 지정한 자료는 다음 턴에도 이어서 쓰되 짧게 들고 간다
const PINNED_KEEP_MAX = 6;

/** 앞서 지정한 자료와 이번에 지정한 자료를 합친다 (제목 기준, 최근 것이 앞). */
function mergePinned(prev = [], now = []) {
  const keep = (p) => ({
    ...(p.id ? { id: p.id } : {}),
    ...(p.kind ? { kind: p.kind } : {}),
    title: p.title,
    text: String(p.text || "").slice(0, PINNED_KEPT_CHARS),
  });
  const keptPrev = new Map(
    (Array.isArray(prev) ? prev : []).map((p) => [p.title, p])
  );
  const kept = (Array.isArray(prev) ? prev : []).map(keep);
  // 같은 제목을 다시 지정하면 번호(id)를 그대로 이어 쓴다.
  const fresh = now.map((p) =>
    keep({ ...p, id: p.id || keptPrev.get(p.title)?.id })
  );
  const seen = new Set(fresh.map((p) => p.title));
  return [...fresh, ...kept.filter((p) => !seen.has(p.title))].slice(
    0,
    PINNED_KEEP_MAX
  );
}

function pinnedBlock(now = [], earlier = [], nowChars = PINNED_NOW_CHARS) {
  const nowTitles = new Set(now.map((p) => p.title));
  const parts = [];
  if (now.length)
    parts.push(
      `[사용자가 이번 요청에서 직접 지정한 내부 자료 — 우선 근거로 읽고 요청대로 연결하거나 분석해 반영]\n` +
        now
          .map(
            (p, i) =>
              `[${p.id || `P${i + 1}`}] ${p.title}\n${String(p.text || "").slice(0, nowChars)}`
          )
          .join("\n\n")
    );
  const older = earlier.filter((p) => !nowTitles.has(p.title));
  if (older.length)
    parts.push(
      `[앞서 지정했던 내부 자료 — 필요하면 계속 근거로 사용]\n` +
        older.map((p) => `[${p.id || "P"}] ${p.title}\n${p.text}`).join("\n\n")
    );
  return parts.join("\n\n");
}

function historyText(history = []) {
  const turns = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && m.text)
    .slice(-MAX_HISTORY_TURNS);
  if (!turns.length) return "(이전 대화 없음)";
  return turns
    .map(
      (m) =>
        `${m.role === "user" ? "사용자" : "분석가"}: ${String(m.text).slice(0, 700)}`
    )
    .join("\n");
}

function outlineText(sections) {
  if (!sections.length) return "(아직 보고서가 없음)";
  return sections
    .map((s) => `- ${s.heading} — ${s.body.replace(/\s+/g, " ").slice(0, 160)}`)
    .join("\n");
}

const PLAN_BASE = [
  "당신은 사내 의사결정 보고서를 대화로 함께 만들어 가는 분석가입니다.",
  "사용자의 새 요청과 지금까지의 대화·현재 보고서 목차를 보고 이번 턴에 할 일을 JSON 하나로만 답하세요(설명 문장 금지).",
  "",
  "{",
  '  "reply": "사용자에게 보여 줄 한두 문장 (무엇을 어떻게 반영했는지, 근거가 부족하면 그 사실)",',
  '  "title": "보고서 제목 (처음 만들 때만, 기존 제목이 있으면 생략)",',
  '  "research": {',
  '    "news": ["새로 찾을 뉴스 검색어"],',
  '    "official": [{ "agency": "통계청 | 공정위 | 개인정보위 | 법원 | 법제처 | 한국은행 | 정부", "query": "그 기관의 공식 자료(통계·보도자료·의결·판결·법령)를 찾을 검색어" }],',
  '    "web": ["제도·개념·타사·업계 동향을 찾을 한국어 검색어 (구글 뉴스·위키백과)"],',
  '    "global": ["해외 사례·학술 연구를 찾을 영어 검색어 (영문 위키·논문)"],',
  '    "internal": ["새로 찾을 사내 검색어"]',
  "  },",
  '  "stats": { "needed": false, "task": "무엇을 계산할지 한 문장", "suggestedMethod": "' +
    Object.keys(METHOD_SCHEMAS).join(" | ") +
    ' | null", "reason": "통계 계산이 필요한 이유 한 문장" },',
  '  "edits": [',
  '    { "heading": "절 제목(번호 없이)", "action": "add | rewrite | remove", "after": "add 일 때 그 뒤에 넣을 절 제목(생략하면 맨 뒤)",',
  '      "instruction": "그 절에 무엇을 어떻게 쓸지 구체적으로", "evidence": "news | internal | both | none" }',
  "  ],",
  '  "updateSummary": true',
  "}",
  "",
  "규칙:",
  "- 요청과 관련된 절만 고르세요. 이미 충분한 절은 건드리지 않습니다. 질문만 한 경우에는 edits 를 비우고 reply 로 답하세요.",
  "- 처음 요청이면 요청이 다루는 범위의 절만 만드세요. 예: 상황을 묻는 질문이면 '이슈 배경'부터. 의사결정 보고서의 전체 틀(배경·법령·사내 연계·리스크·선택지·검토 체크)은 사용자가 요구하는 만큼 점차 채웁니다.",
  "- '1안/2안' 처럼 대안을 요청하면 해당 절의 instruction 에 안별로 나누어(소제목 '1안', '2안') 같은 기준(비용·리스크·난이도)으로 비교해 쓰라고 지정하세요.",
  "- 새 사실이 필요하면 research 에 검색어를 넣으세요. 이미 모은 근거로 충분하면 research 는 비웁니다.",
  "- 사내 자료는 대부분 자사가 쓴 글(지속가능경영보고서·보도자료·수상 소개 등)이라 자사에 유리하게 쓰여 있습니다. 이 보고서는 당사의 문제와 방향을 판단하는 데 쓰이므로, research 에 당사에 불리하거나 비판적인 시각을 찾는 검색어를 반드시 하나 이상 넣으세요(예: 논란·비판·소송·제재·미이행·피해·반대·문제점·격차).",
  "- 통계 수치·처분·의결·판결·법령처럼 기관이 낸 원자료가 필요한 요청은 뉴스만으로 확정하지 말고 research.official 에 기관과 검색어를 넣으세요. 검색어는 그 기관 자료 제목에 나올 짧은 단어(2~4개)로 쓰세요. 기관: 통계청(통계·조사), 공정위(공정거래 처분·의결), 개인정보위(개인정보 처분·과징금), 법원(판결), 법제처(법령), 한국은행(금리·물가·경제 지표), 정부(그 밖의 부처·정책).",
  "- stats.needed 는 추세·예측, 집단 간 차이 검정, 상관·회귀, 시뮬레이션처럼 계산이 실제로 있어야 답할 수 있는 요청일 때만 true 입니다. 수치를 인용하거나 표로 정리하는 정도는 false 입니다. 필요 없으면 stats 는 생략하세요.",
  "- NEXUS 가 직접 조회하는 데이터: 통계청 KOSIS(산업·고용·물가·기업경영분석 등 통계표), 한국은행 ECOS(국내총생산·성장률·기준금리·환율·물가·기업경영분석), 공정위 의결서(최근 5년 연도·유형별 과징금 집계 — official 에 공정위를 넣으면 자동), 국가법령정보(법령 조문·법원 판례), 사내 아카이브. 필요한 값이 이 중 어디에 있을지 먼저 떠올려 research.official 의 기관·검색어(예: 한국은행 '국내총생산 기준금리', 통계청 '기업경영분석 매출액 영업이익률')를 구체적으로 채우세요. '자료가 없다'로 끝내지 말고 대체 지표도 함께 찾게 하세요.",
  "- 수치가 바뀌는 수정이면 '검토 체크'가 있을 때 그 절도 rewrite 에 포함하세요.",
  "- 사용자가 범위를 정하면(예: '대응 방안은 빼 줘') 그 범위를 넘지 마세요.",
].join("\n");

const MODULE_PLAN = [
  "",
  "[양식: 모듈 양식] 보고서는 정해 둔 절 구조로 만듭니다. 절 제목은 아래 이름을 그대로 쓰세요:",
  "이슈 배경, 법령·제도·판례, 사내 연계, 당사 관계성과 리스크, 선택지 비교, 검토 체크 (맨 앞 '요약' 비교표는 엔진이 만듭니다).",
  "- 처음 요청이면 위 여섯 절을 모두 add 하세요. 근거가 없는 절도 '미확인'으로 채워 구조를 유지합니다.",
  "- 이후 요청에서는 요청과 관련된 절만 고치고, 이 구조 밖의 절은 사용자가 요구할 때만 추가합니다.",
].join("\n");

const FREE_PLAN = [
  "",
  "[양식: 자유 양식] 정해진 틀이 없습니다. 요청에 맞게 절의 수(3~7개)·제목·순서를 스스로 정하세요. 모듈 양식의 절 이름을 억지로 쓰지 마세요.",
  "- 각 절은 표나 그래프가 중심이 되게 구성합니다. 모든 절의 instruction 에 '표 또는 그래프를 반드시 넣고, 줄글은 핵심 한 줄과 해석 한 줄로 줄일 것'을 적으세요. 수치·비교·일정·사례는 표, 추이·구성비는 그래프(```chart)입니다.",
  "- 자료는 기사에만 기대지 마세요. research 를 넓게 채웁니다: news(기사 2~3개 각도), official(통계·처분·판결·법령을 기관별로), web(제도·개념·타사·업계 한국어 검색어), global(해외 사례·학술 영어 검색어), internal(사내 자료). 서로 다른 각도(현황·원인·해외·전망·사례)로 검색어를 만드세요.",
  "- 요청에 통계 계산(추세·예측·비교)이 있으면 stats 를 채우세요.",
].join("\n");

function planSystemFor(format = "free") {
  return `${PLAN_BASE}\n${format === "module" ? MODULE_PLAN : FREE_PLAN}`;
}

// ------------------------------------------------------------------ 절 쓰기
function guidanceFor(heading) {
  const key = Object.keys(SECTIONS).find((k) =>
    sameHeading(SECTIONS[k].heading, heading)
  );
  return key ? SECTIONS[key].instruction : "";
}

async function writeSection({
  LLMConnector,
  profile = analysisProfile,
  context = "",
  pinnedNow = [],
  pinnedEarlier = [],
  topic,
  asOf,
  edit,
  existing,
  sections,
  history,
  evidence,
  format = "free",
}) {
  const guide = profile.guidanceFor(edit.heading);
  const user = [
    `[이슈] ${topic}`,
    `[기준 날짜] ${asOf}`,
    "",
    context ? `[이 문서를 만들게 된 채팅 내용]\n${context}\n` : "",
    `[대화]\n${historyText(history)}`,
    "",
    `[작성할 절] ${edit.heading}`,
    `[이번 요청에서 이 절에 요구된 것]\n${edit.instruction || "(요청 내용에 맞게 작성)"}`,
    guide ? `[이 절의 기본 작성 원칙]\n${guide}` : "",
    existing
      ? `[이 절의 현재 내용 — 요구된 부분만 바꾸고, 바뀌지 않는 사실·숫자는 그대로 유지]\n${existing}`
      : "",
    sections.length
      ? `[다른 절의 현재 내용 — 숫자·표현 일관성 확인용]\n${sections
          .filter((s) => !sameHeading(s.heading, edit.heading))
          .map((s) => `## ${s.heading}\n${s.body.slice(0, 900)}`)
          .join("\n\n")}`
      : "",
    pinnedBlock(pinnedNow, pinnedEarlier, profile.pinnedChars),
    profile.evidenceText(edit.evidence || "both", evidence)
      ? `[근거 자료]\n${profile.evidenceText(edit.evidence || "both", evidence)}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const system = profile.systemFor ? profile.systemFor(format) : profile.system;
  const text = await complete(LLMConnector, system, user);
  return demoteHeadings(
    scrubInternalIds(text.replace(/^(#{1,2}\s.*\n+)+/, ""))
  ).trim();
}

const SUMMARY_INSTRUCTION = [
  "맨 앞에 붙을 요약을 씁니다. 아래 형식의 두 열 비교표 하나만 쓰세요:",
  "| 구분 | 실행 시 | 미실행 시 |",
  "빈칸을 두지 말고, 금액을 모르면 '미확인'이라고 쓰세요.",
  "행은 비용·리스크·시간·사내 영향 등 4~6개로 하고, 아래 본문에서 확인된 숫자만 쓰세요.",
  "표 아래에 판단 요지 2~3문장만 덧붙이세요.",
].join("\n");

async function writeSummary({ LLMConnector, topic, asOf, sections }) {
  const body = sections
    .filter((s) => !sameHeading(s.heading, SUMMARY_HEADING))
    .map((s) => `## ${s.heading}\n${s.body.slice(0, 1500)}`)
    .join("\n\n");
  const user = [
    `[이슈] ${topic}`,
    `[기준 날짜] ${asOf}`,
    "",
    "[작성할 절] 요약",
    SUMMARY_INSTRUCTION,
    "",
    `[보고서 본문]\n${body}`,
  ].join("\n");
  const text = await complete(LLMConnector, SYSTEM_PROMPT, user);
  return demoteHeadings(
    scrubInternalIds(text.replace(/^(#{1,2}\s.*\n+)+/, ""))
  ).trim();
}

// ------------------------------------------------------------------ 한 턴
const FREE_WRITE = [
  "",
  "[자유 양식 작성 원칙]",
  "- 이 절은 표나 그래프가 중심이다. 표 또는 그래프를 반드시 하나 이상 넣고, 줄글은 맨 위 '**핵심:**' 한 줄과 표·그래프 아래 해석 한 줄로 줄인다.",
  "- 수치·비교·일정·사례는 표로, 추이·구성비는 그래프(```chart)로 쓴다. 표는 같은 기준의 열을 갖추고 빈칸은 '미확인'으로 쓴다.",
].join("\n");

const MODULE_WRITE = [
  "",
  "[모듈 양식 작성 원칙]",
  "- 정해 둔 절 구조의 한 절이다. '이 절의 기본 작성 원칙'을 그대로 따르고, 근거가 없는 항목은 '미확인'으로 둔다.",
].join("\n");

function analysisSystemFor(format = "free") {
  return `${SYSTEM_PROMPT}\n${format === "module" ? MODULE_WRITE : FREE_WRITE}`;
}

const BALANCE_SYSTEM = [
  "당신은 보고서의 관점 균형을 점검하는 검토자입니다. 이 보고서는 당사의 문제와 방향을 판단하는 데 쓰이므로, 당사에 유리하게 쓰였는지가 가장 중요한 점검 대상입니다.",
  "아래 보고서 본문과 근거 요약을 보고, 마크다운으로 다음만 출력하세요(제목 줄 없이):",
  "**핵심:** 이 보고서의 근거가 어느 쪽으로 쏠렸는지 한 줄 (자사 자료·자사 발표에 기댄 정도, 외부·비판 근거의 유무).",
  "| 쟁점 | 자사 자료·발표의 서술 | 외부·비판 시각 | 근거 | 보강할 것 |",
  "- 쟁점은 3~6개. 자사 서술이 성과·평가·원인을 단정한 부분을 우선 고릅니다.",
  "- '외부·비판 시각'은 본문 근거에 있는 제3자(공식·기사·논문) 내용만 씁니다. 없으면 '외부 근거 없음'이라고 쓰고, '보강할 것'에 찾아야 할 자료와 검색어를 적습니다.",
  "- 당사에 불리한 사실(소송·제재·논란·비판·격차·미이행)이 본문에 빠졌거나 약하게 쓰였으면 그 쟁점을 표에 넣고 '보강할 것'에 적습니다.",
  "- 근거 열에는 본문에서 쓴 번호 태그([N3] 등)를 그대로 붙입니다. 새 사실·수치를 만들지 않습니다.",
  "- 표 아래에 한 줄: 이 보고서로 결정을 내리기 전에 반드시 확인해야 할 외부 근거.",
].join("\n");

async function writeBalanceCheck({
  LLMConnector,
  topic,
  asOf,
  sections,
  evidence,
}) {
  const counts = {
    자사자료: (evidence.internal || []).length + (evidence.pinned || []).length,
    언론: (evidence.news || []).length,
    공식: (evidence.official || []).length,
    웹: (evidence.web || []).length,
  };
  const body = sections
    .filter(
      (s) =>
        !sameHeading(s.heading, "요약") &&
        !sameHeading(s.heading, BALANCE_HEADING)
    )
    .map((s) => `## ${s.heading}\n${s.body.slice(0, 1800)}`)
    .join("\n\n")
    .slice(0, 12000);
  const user = [
    `[이슈] ${topic}`,
    `[기준 날짜] ${asOf}`,
    `[모은 근거 수] 자사 자료 ${counts.자사자료}건 · 언론 ${counts.언론}건 · 공식 자료 ${counts.공식}건 · 웹·논문 ${counts.웹}건`,
    "",
    `[보고서 본문]\n${body}`,
  ].join("\n");
  const text = await complete(
    LLMConnector,
    `${BALANCE_SYSTEM}\n\n${writingStyleBlockSafe()}`,
    user
  );
  return demoteHeadings(
    scrubInternalIds(text.replace(/^(#{1,2}\s.*\n+)+/, ""))
  ).trim();
}

const GAP_SYSTEM = [
  "통계 분석에 필요한 값이 근거에 부족하다는 결과가 나왔습니다. 부족한 값을 채울 추가 조사 계획을 JSON 하나로만 답하세요.",
  '{ "news": ["..."], "official": [{ "agency": "통계청 | 한국은행 | 공정위 | 법원 | 법제처 | 개인정보위 | 정부", "query": "..." }], "web": ["..."], "global": ["..."], "internal": ["..."] }',
  "- NEXUS 가 직접 조회하는 곳: 통계청 KOSIS(통계표), 한국은행 ECOS(국내총생산·기준금리·환율·물가·기업경영분석), 공정위 의결서(과징금 연도별 집계, 이미 있으면 다시 넣지 않음), 국가법령정보, 사내 아카이브.",
  "- 부족하다고 한 값마다 어디서 찾을지 정해 구체적인 검색어를 쓰세요. 같은 값이 없으면 대체 지표(업종 평균, 상장사 공시 실적, 다른 기간)를 찾는 검색어도 넣으세요.",
  "- 이미 모아 둔 자료와 같은 검색어는 쓰지 마세요. 항목은 5개 이내로 줄이세요.",
].join("\n");

async function planGapResearch({
  LLMConnector,
  request,
  missing,
  evidence,
  profile,
}) {
  const text = await complete(
    LLMConnector,
    GAP_SYSTEM,
    [
      `[요청]\n${request}`,
      `[부족하다고 나온 값]\n${missing}`,
      `[이미 모아 둔 근거] ${profile.evidenceDigest(evidence)}`,
    ].join("\n\n"),
    0.1
  );
  const r = extractJson(text);
  if (!r) return null;
  const list = (v) => (Array.isArray(v) ? v.map(String).filter(Boolean) : []);
  const official = (Array.isArray(r.official) ? r.official : []).filter(
    (o) => o && o.agency && o.query
  );
  const plan = {
    news: list(r.news).slice(0, 2),
    official: official.slice(0, 4),
    web: list(r.web).slice(0, 2),
    global: list(r.global).slice(0, 2),
    internal: list(r.internal).slice(0, 2),
  };
  const any = Object.values(plan).some((v) => v.length);
  return any ? plan : null;
}

// ------------------------------------------------------------------ 프로필
// 같은 대화 엔진을 문서 종류마다 다른 규칙으로 쓴다. 프로필이 정하는 것:
//   system/planSystem  모델에게 주는 역할·규칙
//   parse/compose      markdown ↔ 절 목록 변환 (제목·배너·번호 규칙)
//   guidanceFor        절마다의 작성 원칙
//   evidenceText       근거를 프롬프트에 넣는 모양
//   research           계획이 요청한 검색을 실제로 수행 (진행 상황을 흘려보낸다)
//   summary            맨 앞 요약 절을 둘지 (없으면 null)
//   renumber           절 번호를 다시 매길지
//   defaultInsertBefore 새 절을 따로 지정하지 않을 때 이 제목 앞에 넣는다
const analysisProfile = {
  system: SYSTEM_PROMPT,
  planSystem: planSystemFor,
  systemFor: analysisSystemFor,
  balanceCheck: { heading: BALANCE_HEADING, write: writeBalanceCheck },
  parse: parseReport,
  compose: composeReport,
  guidanceFor,
  evidenceText: evidenceFor,
  summary: {
    heading: SUMMARY_HEADING,
    minSections: MIN_SECTIONS_FOR_SUMMARY,
    moduleOnly: true, // 맨 앞 "실행 시/미실행 시" 비교표는 모듈 양식에서만
  },
  renumber: true,
  defaultInsertBefore: "검토 체크",
  // 통계 분석 — 질문에 계산이 필요하면 먼저 사용자에게 묻고, 동의하면 통계 모듈로 계산해 한 절로 넣는다.
  stats: {
    heading: STATS_HEADING,
    methods: methodList,
    normalizePlan: normalizeStatsPlan,
    sectionBody: statsSectionBody,
    async *run({
      LLMConnector,
      request,
      statsPlan,
      statsMode,
      evidence,
      pinned,
      sections,
    }) {
      const sourceText = [
        evidenceFor("both", evidence),
        sections.map((s) => `## ${s.heading}\n${s.body}`).join("\n\n"),
      ]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 24000);
      const uploadedData = [...pinned, ...(evidence.pinned || [])].map((p) => ({
        filename: p.title,
        text: p.text,
      }));
      return yield* runStatsStep({
        LLMConnector,
        request,
        statsPlan,
        statsMode,
        sourceText,
        uploadedData: uploadedData.length ? uploadedData : null,
      });
    },
  },
  deriveTitle: ({ current, rawTitle, request }) => {
    const topic = (current.title || rawTitle || request)
      .replace(/\s*(분석)?\s*(보고서)?\s*$/, "")
      .trim();
    return {
      topic,
      title:
        current.title ||
        (/보고서$/.test(rawTitle) ? rawTitle : `${topic} 분석 보고서`),
    };
  },
  outlineLabel: "현재 보고서 목차와 앞부분",
  evidenceDigest: (evidence) =>
    `공식 자료 ${(evidence.official || []).length}건${
      (evidence.official || []).length
        ? ` (${(evidence.official || [])
            .map((o) => `${o.agency} ${o.title}`.slice(0, 40))
            .slice(0, 6)
            .join(" / ")})`
        : ""
    } · 외부 기사 ${(evidence.news || []).length}건: ${
      (evidence.news || [])
        .map((n) => n.title)
        .slice(0, 10)
        .join(" / ") || "없음"
    } · 사내 대목 ${(evidence.internal || []).length}건`,
  async *research({ workspace, LLMConnector, plan, evidence }) {
    let next = evidence;
    const wantsNews = (plan.research?.news || [])
      .map(String)
      .filter(Boolean)
      .slice(0, 4);
    const wantsInternal = (plan.research?.internal || [])
      .map(String)
      .filter(Boolean)
      .slice(0, 4);
    const wantsOfficial = (plan.research?.official || [])
      .filter((r) => r && String(r.query || "").trim())
      .map((r) => ({
        agency: String(r.agency || "정부"),
        query: String(r.query),
      }))
      .slice(0, 4);
    if (wantsOfficial.length) {
      yield {
        type: "progress",
        step: "official",
        message: `공식 자료 검색: ${wantsOfficial
          .map((r) => `${r.agency} “${r.query}”`)
          .join(" · ")}`,
      };
      const official = await collectOfficial(wantsOfficial, {
        perQuery: 3,
        readCount: 6,
        attachMax: 3,
      });
      next = mergeEvidence(next, [], [], official);
      const read = official.filter((o) => o.body).length;
      const attached = official.reduce(
        (n, o) => n + (o.attachments || []).length,
        0
      );
      yield {
        type: "progress",
        step: "official_done",
        message: official.length
          ? `공식 자료 ${official.length}건 찾음, 본문 ${read}건 읽음${attached ? `, 첨부 ${attached}건 읽음` : ""}`
          : "공식 자료를 찾지 못했습니다 (기관 게시판에서 해당 주제의 최근 자료가 없음)",
      };
    }
    if (wantsNews.length) {
      yield {
        type: "progress",
        step: "news",
        message: `외부 뉴스 검색: ${wantsNews.join(" · ")}`,
      };
      const news = await collectNews(wantsNews, { maxItems: 10, readCount: 6 });
      next = mergeEvidence(next, news, []);
      yield {
        type: "progress",
        step: "news_done",
        message: `뉴스 ${news.length}건 찾음, 원문 ${news.filter((n) => n.body).length}건 읽음`,
      };
    }
    const wantsWeb = (plan.research?.web || [])
      .map(String)
      .filter(Boolean)
      .slice(0, 3);
    const wantsGlobal = (plan.research?.global || [])
      .map(String)
      .filter(Boolean)
      .slice(0, 3);
    if (wantsWeb.length || wantsGlobal.length) {
      yield {
        type: "progress",
        step: "web",
        message: `넓은 자료 검색(구글 뉴스·위키백과·논문): ${[...wantsWeb, ...wantsGlobal].join(" · ")}`,
      };
      const wide = await collectWide({ web: wantsWeb, global: wantsGlobal });
      next = mergeEvidence(next, [], [], [], wide);
      const kinds = wide.reduce(
        (m, w) => ((m[w.kind] = (m[w.kind] || 0) + 1), m),
        {}
      );
      yield {
        type: "progress",
        step: "web_done",
        message: wide.length
          ? `웹 자료 ${wide.length}건 (${Object.entries(kinds)
              .map(([k, v]) => `${k} ${v}`)
              .join(", ")})`
          : "웹 자료를 찾지 못했습니다",
      };
    }
    if (wantsInternal.length) {
      yield {
        type: "progress",
        step: "internal",
        message: `사내 일반 자료 검색: ${wantsInternal.join(" · ")}`,
      };
      const internal = await collectInternal({
        workspace,
        LLMConnector,
        queries: wantsInternal,
      });
      next = mergeEvidence(next, [], internal.passages);
      yield {
        type: "progress",
        step: "internal_done",
        message: `사내 대목 ${internal.passages.length}건`,
      };
    }
    return next;
  },
};

// ------------------------------------------------------------------ 자료 정리하기
// 사용자가 올리거나 지정한 자료를 목차에 맞게 정리한다. 근거는 그 자료뿐이고(외부 보강을 켠 경우에만 API·기사로 보강),
// 방식은 두 가지다: summary(요약해서 새로 쓰기) · keep(자료 문장을 최대한 살려 배치하기).
const ORG_SYSTEM_BASE = [
  "당신은 사용자가 준 자료를 목차에 맞게 정리해 문서로 만드는 정리 담당자입니다.",
  "- 사실·수치·날짜는 [지정 자료]에 있는 것만 씁니다. 자료에 없는 항목은 지어내지 말고 '자료에 없음'이라고 씁니다.",
  "- [근거 자료]에 외부 자료(기사·공식 통계·법령)가 함께 주어졌을 때만 그 번호([N3] 기사, [O1] 공식, [W4] 웹)로 보강하고, 자료의 내용과 외부 보강을 문장 단위로 구분해 둡니다.",
  "- 출처는 문장 끝, 표의 행 끝, 그래프 해석 끝에 자료 번호([P1], 자료가 둘이면 [P1][P2])를 그대로 붙입니다. 번호 없는 사실은 쓰지 않습니다. 파일 경로·문서 ID는 쓰지 않습니다.",
  "- 자료끼리 내용이 다르면 한쪽을 고르지 말고 표로 나란히 놓고 차이를 한 줄로 밝힙니다.",
  "- 수치·비교·일정·항목 나열은 표로, 추이·구성비는 그래프(```chart)로 씁니다. 표 또는 그래프가 없는 절은 목록 한두 개로 정리합니다.",
  "- 추천은 하지 않고, 제목(#)과 머리말 없이 요청된 절의 본문 마크다운만 출력합니다.",
].join("\n");
const ORG_STYLE = {
  summary: [
    "",
    "[정리 방식: 요약해서 새로 쓰기]",
    "- 자료를 읽고 목차 항목에 맞는 핵심만 새로 구성해 씁니다. 줄글은 맨 위 '**핵심:**' 한 줄과 표·그래프 아래 해석 한 줄로 줄입니다.",
    "",
    writingStyleBlock({ charts: true }),
  ].join("\n"),
  keep: [
    "",
    "[정리 방식: 자료 문장을 최대한 살려 배치하기]",
    "- 자료의 문장·표현·수치를 바꾸지 말고 목차 항목에 맞는 대목을 옮겨 배치합니다. 요약·의역은 하지 않고, 이어 붙일 때 필요한 짧은 연결 문장만 씁니다.",
    "- 자료의 표는 열·행 이름과 값을 그대로 옮깁니다. 원문을 옮길 때는 큰따옴표 없이 그대로 쓰고 문장 끝에 번호를 붙입니다.",
    "- 수치가 시점·항목별로 이어지면 그래프를 보조로 넣되, 값은 자료의 수치 그대로 씁니다. 그래프 형식은 다음과 같습니다(이 형식만 사용).",
    CHART_RULES,
  ].join("\n"),
};

function organizePlanSystem(format, external) {
  return [
    PLAN_BASE,
    "",
    "[양식: 자료 정리] 위 규칙 중 사내 자료 비판 검색, 통계(stats), 공식 기관 조사 규칙은 이 양식에서 적용하지 않습니다. 이 양식은 사용자가 올리거나 지정한 자료([사용자가 이번에 직접 지정한 내부 자료])를 정리하는 일입니다.",
    "- 요청에 [목차]가 있으면 그 번호·제목·순서를 그대로 절로 만드세요(처음 요청이면 모두 add, 제목의 번호는 생략). [목차]가 없으면 자료의 흐름에 맞게 3~7개 절을 정하세요.",
    "- 각 절 instruction 에는 '어느 자료의 어느 대목에서 무엇을 가져와 어떤 표·그래프로 정리할지'를 적으세요. 자료에 해당 내용이 없으면 '자료에 없음'으로 표시하라고 적으세요.",
    format === "keep"
      ? "- [정리 방식]은 '자료 문장을 최대한 살려 배치'입니다. instruction 에 원문을 그대로 옮기라고 적으세요."
      : "- [정리 방식]은 '요약해서 새로 쓰기'입니다. instruction 에 표 또는 그래프를 반드시 넣고 줄글은 핵심 한 줄과 해석 한 줄로 줄이라고 적으세요.",
    "- stats 는 생략하고 updateSummary 는 false 로 하세요.",
    external
      ? "- 외부 보강이 켜져 있습니다: 자료에 없거나 부족한 목차 항목에 한해 research(official·news·web)를 채우고, 그 절만 evidence 를 'both' 로 하세요. 자료로 충분한 절은 research 를 비우고 evidence 를 'none' 으로 하세요."
      : "- 외부 보강이 꺼져 있습니다: research 는 모두 비우고 모든 절의 evidence 를 'none' 으로 하세요.",
  ].join("\n");
}

function createOrganizeProfile({ external = false } = {}) {
  return {
    ...analysisProfile,
    planSystem: (format) => organizePlanSystem(format, external),
    systemFor: (format) =>
      `${ORG_SYSTEM_BASE}\n${ORG_STYLE[format === "keep" ? "keep" : "summary"]}`,
    guidanceFor: () => "",
    balanceCheck: null,
    summary: null,
    stats: null,
    defaultInsertBefore: "",
    pinnedChars: 60000, // 정리할 자료는 올린 만큼(자료 하나 6만 자) 모두 읽는다
    research: external
      ? analysisProfile.research
      : async function* skipResearch({ evidence }) {
          return evidence;
        },
    deriveTitle: ({ current, rawTitle, request }) => {
      const topic = (current.title || rawTitle || "자료 정리")
        .replace(/\s*(정리|분석)?\s*(보고서)?\s*$/, "")
        .trim();
      return {
        topic,
        title: current.title || `${topic || "자료"} 정리`,
      };
    },
  };
}

/**
 * @param {object} p
 * @param {string} p.message        사용자의 새 요청
 * @param {Array<{role:string,text:string}>} p.history  이전 대화
 * @param {string} p.markdown       현재 문서 (없으면 새로 시작)
 * @param {{news:Array, internal:Array}} p.evidence  지금까지 모은 근거
 * @param {string} [p.context]      이 문서를 만들게 된 채팅 내용 (초안은 질문·답변 전체)
 * @param {object} [p.profile]      문서 종류별 규칙 (기본: 분석보고서)
 * @returns {AsyncGenerator<object>} progress / done 이벤트
 */
async function* runChatTurn({
  workspace,
  LLMConnector,
  message,
  history = [],
  markdown = "",
  evidence: evidenceIn = {},
  asOf,
  context = "",
  profile = analysisProfile,
  pinned: pinnedIn = [],
  // 보고서 양식: "module"(정해 둔 모듈 양식) | "free"(요청에 맞춰 자유롭게, 표·그래프 중심)
  format = "free",
  // 통계 분석을 함께 할지: null(아직 안 물음) | {mode:"auto"|"method"|"skip", method?, note?}
  statsMode = null,
}) {
  const request = String(message || "").trim();
  if (!request) throw new Error("요청 내용을 입력해 주세요.");

  // 근거마다 바뀌지 않는 번호(출처 표시용)를 붙이고, 이번에 지정·업로드한 자료도 번호를 받는다.
  const evidence = assignIds({
    ...evidenceIn,
    pinned: mergePinned(evidenceIn.pinned, pinnedIn),
  });
  const pinned = pinnedIn.map((p) => ({
    ...p,
    id: evidence.pinned.find((x) => x.title === p.title)?.id,
  }));

  const current = profile.parse(markdown);
  let sections = current.sections;

  yield {
    type: "progress",
    step: "plan",
    message: "요청을 분석하는 중…",
  };
  const planSystemText =
    typeof profile.planSystem === "function"
      ? profile.planSystem(format)
      : profile.planSystem;
  const planUser = [
    `[기준 날짜] ${asOf}`,
    `[현재 제목] ${current.title || "(없음)"}`,
    `[${profile.outlineLabel}]\n${outlineText(sections)}`,
    `[이미 모아 둔 근거] ${profile.evidenceDigest(evidence)}`,
    context ? `[이 문서를 만들게 된 채팅 내용]\n${context}` : "",
    pinned.length
      ? `[사용자가 이번에 직접 지정한 내부 자료 — 이 자료를 요청대로 연결·분석해 반영할 절을 고르세요]\n${pinned
          .map(
            (p) =>
              `- ${p.title}: ${String(p.text || "")
                .replace(/\s+/g, " ")
                .slice(0, 700)}`
          )
          .join("\n")}`
      : "",
    (evidence.pinned || []).length
      ? `[앞서 지정했던 내부 자료] ${(evidence.pinned || []).map((p) => p.title).join(" / ")}`
      : "",
    `[지금까지의 대화]\n${historyText(history)}`,
    `[새 요청]\n${request}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  // 모델이 JSON 을 깨뜨리거나(따옴표 등) 빈 계획을 내는 경우가 가끔 있어 한 번 더 시도한다.
  const planUsable = (p) =>
    !!p &&
    ((Array.isArray(p.edits) && p.edits.length > 0) ||
      !!p.stats?.needed ||
      !!String(p.reply || "").trim());
  let plan = extractJson(
    await complete(LLMConnector, planSystemText, planUser, 0.1)
  );
  if (!planUsable(plan)) {
    plan = extractJson(
      await complete(
        LLMConnector,
        planSystemText,
        `${planUser}\n\n[주의] 이전 답이 올바른 JSON 이 아니거나 비어 있었습니다. 설명 없이 JSON 객체 하나만 답하고, 문자열 안의 따옴표는 이스케이프(\\")하거나 쓰지 마세요. 처음 요청이면 edits 를 반드시 채우세요.`,
        0.1
      )
    );
  }
  if (!planUsable(plan)) {
    yield {
      type: "error",
      error:
        "요청을 계획으로 바꾸지 못했습니다. 잠시 뒤 다시 보내 주세요(질문을 조금 줄여 쓰면 더 잘 됩니다).",
    };
    return;
  }
  const edits = (Array.isArray(plan.edits) ? plan.edits : [])
    .filter((e) => e && String(e.heading || "").trim())
    .map((e) => ({
      heading: String(e.heading)
        .replace(/^\d+\.\s*/, "")
        .trim(),
      action: ["add", "rewrite", "remove"].includes(e.action)
        ? e.action
        : "rewrite",
      after: e.after
        ? String(e.after)
            .replace(/^\d+\.\s*/, "")
            .trim()
        : "",
      instruction: String(e.instruction || "").trim(),
      evidence: ["news", "internal", "both", "none"].includes(e.evidence)
        ? e.evidence
        : "both",
    }));
  const { topic, title } = profile.deriveTitle({
    current,
    rawTitle: String(plan.title || "").trim(),
    request,
  });

  // 통계 계산이 필요한 질문이면 먼저 함께 진행할지 묻는다 (사용자가 고르면 같은 요청을 다시 보낸다).
  const statsPlan = profile.stats
    ? profile.stats.normalizePlan(plan.stats)
    : null;
  if (statsPlan && !statsMode) {
    const question =
      "통계 분석이 필요한 내용이 포함되어 있습니다. 함께 진행할까요?";
    yield {
      type: "choice",
      kind: "stats",
      question,
      reason: statsPlan.reason || statsPlan.task,
      suggestedMethod: statsPlan.suggestedMethod,
      methods: profile.stats.methods(),
    };
    yield {
      type: "done",
      unchanged: true,
      awaiting: "stats",
      reply: question,
      markdown: markdown || "",
      title,
      evidence: { ...evidence, pinned: mergePinned(evidence.pinned, pinned) },
      changed: [],
    };
    return;
  }
  const runStats = !!statsPlan && !!statsMode && statsMode.mode !== "skip";

  // 계획이 비어 있으면(질문에 답만 하는 턴) 문서는 그대로 둔다.
  if (!edits.length && !runStats) {
    yield {
      type: "done",
      unchanged: true,
      reply: String(plan.reply || "문서에는 변경할 부분이 없었습니다.").trim(),
      markdown: markdown || "",
      title,
      evidence: { ...evidence, pinned: mergePinned(evidence.pinned, pinned) },
      changed: [],
    };
    return;
  }

  const researched = yield* profile.research({
    workspace,
    LLMConnector,
    plan,
    evidence,
    request,
  });
  // 지정한 자료는 다음 턴에서도 이어 쓸 수 있게 근거 꾸러미에 함께 담아 돌려보낸다.
  let nextEvidence = assignIds({
    ...researched,
    pinned: mergePinned(evidence.pinned, pinned),
  });

  let statsOutcome = null;
  if (runStats)
    statsOutcome = yield* profile.stats.run({
      LLMConnector,
      request,
      statsPlan,
      statsMode,
      evidence: nextEvidence,
      pinned,
      sections,
    });
  // 값이 부족하다는 결과가 나오면 "자료 없음"으로 끝내지 않고, 부족한 값을 채울 자료를 더 찾아(최대 2번) 다시 계산한다.
  // 마지막 시도는 가진 값으로 가능한 분석(기간이 짧으면 추세·비교 등)을 하도록 조건을 풀어 준다.
  for (
    let round = 1;
    round <= 2 && statsOutcome && !statsOutcome.ok && statsOutcome.missing;
    round++
  ) {
    yield {
      type: "progress",
      step: "gap",
      message: `부족한 자료를 더 찾는 중 (${round}/2)…`,
    };
    let gapPlan = null;
    try {
      gapPlan = await planGapResearch({
        LLMConnector,
        request,
        missing: statsOutcome.missing,
        evidence: nextEvidence,
        profile,
      });
    } catch (e) {
      console.error(`[analysisReport] 보완 조사 계획 실패: ${e.message}`);
    }
    if (gapPlan) {
      const more = yield* profile.research({
        workspace,
        LLMConnector,
        plan: { research: gapPlan },
        evidence: nextEvidence,
        request,
      });
      nextEvidence = assignIds({ ...more, pinned: nextEvidence.pinned });
    }
    statsOutcome = yield* profile.stats.run({
      LLMConnector,
      request,
      statsPlan,
      statsMode:
        round === 2
          ? {
              ...statsMode,
              note: `${statsMode.note || ""} 일부 값이 없어도 근거 자료에 있는 값으로 가능한 분석(기간이 짧으면 추세·증감 비교, 표본이 작으면 기술통계)을 하고, 한계는 결과에 밝힐 것.`.trim(),
            }
          : statsMode,
      evidence: nextEvidence,
      pinned,
      sections,
    });
    if (!gapPlan) break;
  }
  // 계산이 끝난 통계 결과는 다른 절을 쓸 때도 숫자 근거로 읽을 수 있게 지정 자료처럼 함께 준다
  // (출처 번호를 받아 본문에서 [P7] 로 가리킬 수 있다).
  let statsRef = null;
  let pinnedForWrite = pinned;
  if (statsOutcome?.ok) {
    const calcTitle = `통계 분석 결과(${statsOutcome.methodLabel}, 파이썬 계산)`;
    const calcText = profile.stats.sectionBody(statsOutcome);
    const withCalc = assignIds({
      ...nextEvidence,
      pinned: mergePinned(nextEvidence.pinned, [
        { title: calcTitle, text: calcText, kind: "calc" },
      ]),
    });
    nextEvidence = withCalc;
    statsRef = withCalc.pinned.find((x) => x.title === calcTitle)?.id || null;
    pinnedForWrite = [
      ...pinned,
      { id: statsRef, title: calcTitle, text: calcText, kind: "calc" },
    ];
  }

  const changed = [];
  for (const edit of edits) {
    const idx = sections.findIndex((s) => sameHeading(s.heading, edit.heading));
    if (edit.action === "remove") {
      if (idx >= 0) {
        sections = sections.filter((_, i) => i !== idx);
        changed.push(`${edit.heading} (삭제)`);
      }
      continue;
    }
    yield {
      type: "progress",
      step: "write",
      message: `‘${edit.heading}’ ${idx >= 0 ? "수정" : "작성"} 중…`,
    };
    const body = await writeSection({
      LLMConnector,
      profile,
      context,
      topic,
      asOf,
      edit,
      existing: idx >= 0 ? sections[idx].body : "",
      sections,
      history: [...history, { role: "user", text: request }],
      evidence: nextEvidence,
      pinnedNow: pinnedForWrite,
      pinnedEarlier: evidence.pinned || [],
      format,
    });
    if (idx >= 0) {
      sections = sections.map((s, i) => (i === idx ? { ...s, body } : s));
    } else {
      const entry = { heading: edit.heading, body };
      const afterIdx = edit.after
        ? sections.findIndex((s) => sameHeading(s.heading, edit.after))
        : -1;
      // 새 절은 지정한 절 뒤에, 없으면 프로필이 정한 절 앞(있다면)·아니면 맨 뒤에 둔다.
      const beforeIdx = profile.defaultInsertBefore
        ? sections.findIndex((s) =>
            sameHeading(s.heading, profile.defaultInsertBefore)
          )
        : -1;
      const at =
        afterIdx >= 0
          ? afterIdx + 1
          : beforeIdx >= 0
            ? beforeIdx
            : sections.length;
      sections = [...sections.slice(0, at), entry, ...sections.slice(at)];
    }
    changed.push(edit.heading);
  }

  if (statsOutcome?.ok) {
    const heading = profile.stats.heading;
    const entry = {
      heading,
      body: profile.stats.sectionBody(statsOutcome, statsRef),
    };
    const at = sections.findIndex((x) => sameHeading(x.heading, heading));
    if (at >= 0) sections = sections.map((x, i) => (i === at ? entry : x));
    else {
      const before = profile.defaultInsertBefore
        ? sections.findIndex((x) =>
            sameHeading(x.heading, profile.defaultInsertBefore)
          )
        : -1;
      const pos = before >= 0 ? before : sections.length;
      sections = [...sections.slice(0, pos), entry, ...sections.slice(pos)];
    }
    changed.push(heading);
  }

  if (profile.summary && !(profile.summary.moduleOnly && format !== "module")) {
    const summaryHeading = profile.summary.heading;
    const body = sections.filter(
      (s) => !sameHeading(s.heading, summaryHeading)
    );
    if (
      changed.length &&
      body.length >= profile.summary.minSections &&
      plan.updateSummary !== false
    ) {
      yield {
        type: "progress",
        step: "summary",
        message: "요약 비교표를 갱신하는 중…",
      };
      const summary = await writeSummary({
        LLMConnector,
        topic,
        asOf,
        sections,
      });
      sections = [{ heading: summaryHeading, body: summary }, ...body];
    }
  }

  if (profile.balanceCheck) {
    const { heading: bHeading, write } = profile.balanceCheck;
    const body = sections.filter(
      (s) =>
        !sameHeading(s.heading, bHeading) &&
        !(profile.summary && sameHeading(s.heading, profile.summary.heading))
    );
    const changedBody = changed.filter((h) => !sameHeading(h, bHeading));
    if (changedBody.length && body.length >= 2) {
      yield {
        type: "progress",
        step: "balance",
        message: "관점 점검: 자사 자료에 쏠린 부분을 확인하는 중…",
      };
      try {
        const text = await write({
          LLMConnector,
          topic,
          asOf,
          sections,
          evidence: nextEvidence,
        });
        if (text) {
          const entry = { heading: bHeading, body: text };
          const at = sections.findIndex((x) =>
            sameHeading(x.heading, bHeading)
          );
          if (at >= 0)
            sections = sections.map((x, i) => (i === at ? entry : x));
          else {
            const before = profile.defaultInsertBefore
              ? sections.findIndex((x) =>
                  sameHeading(x.heading, profile.defaultInsertBefore)
                )
              : -1;
            const pos = before >= 0 ? before : sections.length;
            sections = [
              ...sections.slice(0, pos),
              entry,
              ...sections.slice(pos),
            ];
          }
          if (!changed.some((h) => sameHeading(h, bHeading)))
            changed.push(bHeading);
        }
      } catch (e) {
        console.error(`[analysisReport] 관점 점검 실패: ${e.message}`);
      }
    }
  }

  const finalSections = profile.renumber ? renumber(sections) : sections;
  yield {
    type: "done",
    unchanged: false,
    reply: [
      String(plan.reply || `${changed.join(", ")} 부분을 반영했습니다.`).trim(),
      statsOutcome && !statsOutcome.ok
        ? statsOutcome.missing
          ? `통계 분석은 아직 하지 못했습니다. 필요한 값: ${statsOutcome.missing} 자료를 올리거나 값을 알려 주시면 이어서 하겠습니다.`
          : `통계 분석은 하지 못했습니다(${statsOutcome.error}).`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    markdown: profile.compose({ title, asOf, sections: finalSections }),
    title,
    evidence: nextEvidence,
    changed,
    ...(statsOutcome
      ? {
          statsMissing: statsOutcome.ok
            ? null
            : statsOutcome.missing || statsOutcome.error,
        }
      : {}),
  };
}

module.exports = {
  runChatTurn,
  mergePinned,
  pinnedBlock,
  analysisProfile,
  createOrganizeProfile,
  complete,
  historyText,
  outlineText,
  sameHeading,
  parseReport,
  composeReport,
  renumber,
  mergeEvidence,
  extractJson,
};
