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
const MIN_SECTIONS_FOR_SUMMARY = 3;
const MAX_HISTORY_TURNS = 14;
const EVIDENCE_NEWS_MAX = 14;
const EVIDENCE_INTERNAL_MAX = 24;
const EVIDENCE_OFFICIAL_MAX = 10;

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
function mergeEvidence(prev = {}, news = [], internal = [], official = []) {
  const oldNews = Array.isArray(prev.news) ? prev.news : [];
  const oldInternal = Array.isArray(prev.internal) ? prev.internal : [];
  const oldOfficial = Array.isArray(prev.official) ? prev.official : [];
  const seenN = new Set(oldNews.map((n) => n.title));
  const seenI = new Set(oldInternal.map((p) => String(p.text).slice(0, 120)));
  const seenO = new Set(oldOfficial.map((o) => o.link));
  const addNews = news
    .filter((n) => !seenN.has(n.title))
    .map((n) => ({
      title: n.title,
      date: n.date,
      source: n.source,
      body: n.body ? n.body.slice(0, 1800) : null,
    }));
  const addInternal = internal
    .filter((p) => !seenI.has(String(p.text).slice(0, 120)))
    .map((p) => ({ text: String(p.text).slice(0, 1200) }));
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
  return {
    ...prev,
    news: [...addNews, ...oldNews].slice(0, EVIDENCE_NEWS_MAX),
    internal: [...addInternal, ...oldInternal].slice(0, EVIDENCE_INTERNAL_MAX),
    official: [...addOfficial, ...oldOfficial].slice(0, EVIDENCE_OFFICIAL_MAX),
  };
}

function newsText(evidence) {
  const list = evidence.news || [];
  if (!list.length) return "(외부 뉴스 근거 없음 — 외부 사실은 '미확인')";
  return list
    .map((n, i) => {
      const head = `[외부 ${i + 1}] ${n.date || "날짜 미상"} · ${n.source || "매체 미상"} · ${n.title}`;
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
      const head = `[공식 ${i + 1}] ${o.agency} · ${o.date || "날짜 미상"} · ${o.title}${host ? ` (${host})` : ""}`;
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

function internalText(evidence) {
  const list = evidence.internal || [];
  if (!list.length)
    return "(사내 아카이브에서 관련 대목을 찾지 못함 — 사내 수치는 '미확인')";
  return list.map((p, i) => `[사내 ${i + 1}]\n${p.text}`).join("\n\n");
}

function evidenceFor(kind, evidence) {
  if (kind === "none") return "";
  const official = officialText(evidence);
  // 공식 자료는 외부 근거이므로 news·both 에 함께 담는다 (수치는 공식 자료를 우선한다).
  if (kind === "news")
    return [official, newsText(evidence)].filter(Boolean).join("\n\n");
  if (kind === "internal") return internalText(evidence);
  return [official, newsText(evidence), internalText(evidence)]
    .filter(Boolean)
    .join("\n\n");
}

// ------------------------------------------------------------------ LLM 호출
function extractJson(text = "") {
  const t = String(text);
  const fenced = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fenced ? fenced[1] : t;
  const start = src.indexOf("{");
  const end = src.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(src.slice(start, end + 1));
  } catch {
    return null;
  }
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
  const kept = (Array.isArray(prev) ? prev : []).map((p) => ({
    title: p.title,
    text: String(p.text || "").slice(0, PINNED_KEPT_CHARS),
  }));
  const fresh = now.map((p) => ({
    title: p.title,
    text: String(p.text || "").slice(0, PINNED_KEPT_CHARS),
  }));
  const seen = new Set(fresh.map((p) => p.title));
  return [...fresh, ...kept.filter((p) => !seen.has(p.title))].slice(
    0,
    PINNED_KEEP_MAX
  );
}

function pinnedBlock(now = [], earlier = []) {
  const nowTitles = new Set(now.map((p) => p.title));
  const parts = [];
  if (now.length)
    parts.push(
      `[사용자가 이번 요청에서 직접 지정한 내부 자료 — 우선 근거로 읽고 요청대로 연결하거나 분석해 반영]\n` +
        now
          .map(
            (p, i) =>
              `(지정 ${i + 1}) ${p.title}\n${String(p.text || "").slice(0, PINNED_NOW_CHARS)}`
          )
          .join("\n\n")
    );
  const older = earlier.filter((p) => !nowTitles.has(p.title));
  if (older.length)
    parts.push(
      `[앞서 지정했던 내부 자료 — 필요하면 계속 근거로 사용]\n` +
        older.map((p) => `(${p.title})\n${p.text}`).join("\n\n")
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

const PLAN_SYSTEM = [
  "당신은 사내 의사결정 보고서를 대화로 함께 만들어 가는 분석가입니다.",
  "사용자의 새 요청과 지금까지의 대화·현재 보고서 목차를 보고 이번 턴에 할 일을 JSON 하나로만 답하세요(설명 문장 금지).",
  "",
  "{",
  '  "reply": "사용자에게 보여 줄 한두 문장 (무엇을 어떻게 반영했는지, 근거가 부족하면 그 사실)",',
  '  "title": "보고서 제목 (처음 만들 때만, 기존 제목이 있으면 생략)",',
  '  "research": {',
  '    "news": ["새로 찾을 뉴스 검색어"],',
  '    "official": [{ "agency": "통계청 | 공정위 | 개인정보위 | 법원 | 법제처 | 한국은행 | 정부", "query": "그 기관의 공식 자료(통계·보도자료·의결·판결·법령)를 찾을 검색어" }],',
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
  "- 통계 수치·처분·의결·판결·법령처럼 기관이 낸 원자료가 필요한 요청은 뉴스만으로 확정하지 말고 research.official 에 기관과 검색어를 넣으세요. 검색어는 그 기관 자료 제목에 나올 짧은 단어(2~4개)로 쓰세요. 기관: 통계청(통계·조사), 공정위(공정거래 처분·의결), 개인정보위(개인정보 처분·과징금), 법원(판결), 법제처(법령), 한국은행(금리·물가·경제 지표), 정부(그 밖의 부처·정책).",
  "- stats.needed 는 추세·예측, 집단 간 차이 검정, 상관·회귀, 시뮬레이션처럼 계산이 실제로 있어야 답할 수 있는 요청일 때만 true 입니다. 수치를 인용하거나 표로 정리하는 정도는 false 입니다. 필요 없으면 stats 는 생략하세요.",
  "- 수치가 바뀌는 수정이면 '검토 체크'가 있을 때 그 절도 rewrite 에 포함하세요.",
  "- 사용자가 범위를 정하면(예: '대응 방안은 빼 줘') 그 범위를 넘지 마세요.",
].join("\n");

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
    pinnedBlock(pinnedNow, pinnedEarlier),
    profile.evidenceText(edit.evidence || "both", evidence)
      ? `[근거 자료]\n${profile.evidenceText(edit.evidence || "both", evidence)}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  const text = await complete(LLMConnector, profile.system, user);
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
  planSystem: PLAN_SYSTEM,
  parse: parseReport,
  compose: composeReport,
  guidanceFor,
  evidenceText: evidenceFor,
  summary: { heading: SUMMARY_HEADING, minSections: MIN_SECTIONS_FOR_SUMMARY },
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
      const news = await collectNews(wantsNews, { maxItems: 8, readCount: 5 });
      next = mergeEvidence(next, news, []);
      yield {
        type: "progress",
        step: "news_done",
        message: `뉴스 ${news.length}건 찾음, 원문 ${news.filter((n) => n.body).length}건 읽음`,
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
  evidence = {},
  asOf,
  context = "",
  profile = analysisProfile,
  pinned = [],
  // 통계 분석을 함께 할지: null(아직 안 물음) | {mode:"auto"|"method"|"skip", method?, note?}
  statsMode = null,
}) {
  const request = String(message || "").trim();
  if (!request) throw new Error("요청 내용을 입력해 주세요.");

  const current = profile.parse(markdown);
  let sections = current.sections;

  yield {
    type: "progress",
    step: "plan",
    message: "요청을 분석하고 고칠 부분을 정하는 중…",
  };
  const planText = await complete(
    LLMConnector,
    profile.planSystem,
    [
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
      .join("\n\n"),
    0.1
  );
  const plan = extractJson(planText) || {};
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
  const nextEvidence = {
    ...researched,
    pinned: mergePinned(evidence.pinned, pinned),
  };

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
  // 계산이 끝난 통계 결과는 다른 절을 쓸 때도 숫자 근거로 읽을 수 있게 지정 자료처럼 함께 준다.
  const pinnedForWrite = statsOutcome?.ok
    ? [
        ...pinned,
        {
          title: "통계 분석 결과(계산 완료)",
          text: profile.stats.sectionBody(statsOutcome),
        },
      ]
    : pinned;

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
    const entry = { heading, body: profile.stats.sectionBody(statsOutcome) };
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

  if (profile.summary) {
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
