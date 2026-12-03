// [문서 초안 — 대화로 고치기] 대화 엔진(utils/analysisReport/chat.js)을 넥서스의 기존 문서 초안
// (기본보고서·분석보고서·보도자료)에 맞춰 쓰기 위한 규칙.
//
// 초안은 채팅 답변 하나가 아니라 "채팅 전체 + 사내 자료 검색(+ 외부 검색)"을 근거로 이어서 고친다.
//   - 구조(목적/배경/주요 내용…)는 그대로 두고, 요청과 관련된 절만 다시 쓴다.
//   - 자료 범위 규칙을 지킨다: "답변 내용만"이면 근거에 없는 사실을 만들지 않고 외부 검색도 하지 않는다.
//   - 보도자료는 절이 없는 하나의 글이라 본문 전체를 한 덩어리로 다룬다.
const { getVectorDbClass } = require("../helpers");
const { webSearch } = require("../webSearch");
const {
  mergeEvidence,
  sameHeading,
  extractJson,
} = require("../analysisReport/chat");
const { scrubInternalIds } = require("../analysisReport");
const { writingStyleBlock } = require("../prompts/writingStyle");

// 검색은 절 확장으로 한 번에 수십 개 대목을 돌려주므로, 관련도 순으로 앞쪽만 쓴다.
const PER_QUERY_PASSAGES = 6;

const BODY_HEADING = "본문";

function parseDraft(markdown = "", { press = false } = {}) {
  const lines = String(markdown || "").split(/\r?\n/);
  let title = "";
  const sections = [];
  const preface = [];
  let cur = null;
  for (const line of lines) {
    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    if (h1 && !title && !cur) title = h1[1].trim();
    else if (h2 && !press) {
      cur = { heading: h2[1].trim(), body: [] };
      sections.push(cur);
    } else if (cur) cur.body.push(line);
    else preface.push(line);
  }
  // 보도자료이거나 소제목이 하나도 없는 글은 제목 아래 전부를 본문 한 덩어리로 본다.
  if (press || !sections.length) {
    const body = preface.join("\n").trim();
    return {
      title,
      sections: body ? [{ heading: BODY_HEADING, body }] : [],
    };
  }
  return {
    title,
    preface: preface.join("\n").trim(),
    sections: sections.map((s) => ({
      heading: s.heading,
      body: s.body.join("\n").trim(),
    })),
  };
}

function composeDraft({ title, sections }) {
  const single =
    sections.length === 1 && sameHeading(sections[0].heading, BODY_HEADING);
  if (single) return `# ${title}\n\n${sections[0].body}\n`;
  return [
    `# ${title}`,
    "",
    ...sections.flatMap((s) => [`## ${s.heading}`, s.body, ""]),
  ].join("\n");
}

function externalText(evidence) {
  const list = evidence.news || [];
  if (!list.length) return "";
  return list
    .map(
      (n, i) =>
        `[외부 ${i + 1}] ${n.title}${n.source ? ` (${n.source})` : ""}\n${n.body || "(요약 없음)"}`
    )
    .join("\n\n");
}

function internalTextOf(evidence) {
  const list = evidence.internal || [];
  if (!list.length) return "";
  return list.map((p, i) => `[사내 ${i + 1}]\n${p.text}`).join("\n\n");
}

/**
 * @param {{dataScope:string, reportType:string, guidance:string[]}} opts
 *   guidance: draft.js 의 buildGuidance(dataScope, reportType) 결과 (문체·구조 규칙)
 */
function createDraftProfile({
  dataScope = "answer_only",
  reportType = "basic",
  guidance = [],
}) {
  const press = reportType === "press";
  const allowWeb = dataScope === "answer_plus_web";
  const style = guidance.map((g) => `- ${g}`).join("\n");

  const system = [
    "당신은 사내 문서(보고서·보도자료)를 대화로 함께 고쳐 나가는 작성 담당자입니다.",
    "- 사실은 [근거 자료]와 [이 문서를 만들게 된 채팅 내용] 안에 있는 내용만 씁니다. 근거에 없는 수치·날짜·기관명·인용은 만들지 말고 '확인 필요'라고 씁니다.",
    allowWeb
      ? "- 외부 검색 자료에서 가져온 사실에는 문장 끝에 '(외부 자료)'를 붙여 내부 근거와 구분합니다."
      : "- 이 문서는 '답변 내용만' 범위입니다. 외부 정보를 끌어오지 않습니다.",
    "- 파일 경로·문서 ID·내부 식별자는 쓰지 않습니다.",
    "- 요청받은 절의 본문만 출력합니다(제목 # · ## 줄은 쓰지 않음). 바뀌지 않는 사실·숫자는 현재 내용 그대로 유지합니다.",
    "",
    "이 문서의 문체와 형식 규칙:",
    style,
    "",
    writingStyleBlock(),
  ].join("\n");

  const planSystem = [
    "당신은 사내 문서 초안을 대화로 함께 고쳐 나가는 작성 담당자입니다.",
    "사용자의 새 요청과 지금까지의 대화·현재 문서 목차를 보고 이번 턴에 할 일을 JSON 하나로만 답하세요(설명 문장 금지).",
    "",
    "{",
    '  "reply": "사용자에게 보여 줄 한두 문장 (무엇을 어떻게 반영했는지, 근거가 부족하면 그 사실)",',
    '  "research": { "internal": ["사내 아카이브에서 새로 찾을 검색어"], "news": ["외부 웹에서 새로 찾을 검색어"] },',
    '  "edits": [',
    '    { "heading": "절 제목", "action": "add | rewrite | remove", "after": "add 일 때 그 뒤에 넣을 절 제목(생략하면 맨 뒤)",',
    '      "instruction": "그 절에 무엇을 어떻게 쓸지 구체적으로", "evidence": "news | internal | both | none" }',
    "  ]",
    "}",
    "",
    "규칙:",
    press
      ? `- 이 문서는 소제목이 없는 보도자료입니다. 고칠 때는 heading 을 반드시 '${BODY_HEADING}' 으로 하고 action 을 rewrite 로 하세요. 요청한 부분만 바꾸고 나머지 문단은 그대로 유지하라고 instruction 에 적으세요.`
      : "- 기존 절 구조(제목)를 유지합니다. 요청과 관련된 절만 고르고, 충분한 절은 건드리지 않습니다. 새 절은 사용자가 원할 때만 추가합니다.",
    "- 질문만 한 경우에는 edits 를 비우고 reply 로 답하세요.",
    "- 지금까지의 채팅 내용에 이미 있는 내용은 새로 검색하지 말고 그것을 먼저 쓰세요. 더 필요한 사실이 있을 때만 research 에 검색어를 넣으세요.",
    allowWeb
      ? "- 외부 자료가 필요하면 news 에 검색어를 넣을 수 있습니다."
      : "- 이 문서는 '답변 내용만' 범위이므로 news 는 항상 빈 배열로 두세요.",
    "- '1안/2안' 같은 대안을 요청하면 해당 절의 instruction 에 안별로 나누어 같은 기준으로 비교해 쓰라고 지정하세요.",
    "- 사용자가 범위를 정하면(예: '결론 부분만') 그 범위를 넘지 마세요.",
  ].join("\n");

  return {
    system,
    planSystem,
    parse: (markdown) => parseDraft(markdown, { press }),
    compose: composeDraft,
    guidanceFor: () => style,
    evidenceText: (kind, evidence) => {
      const parts = [];
      if (kind !== "news") parts.push(internalTextOf(evidence));
      if (allowWeb && kind !== "internal") parts.push(externalText(evidence));
      return parts.filter(Boolean).join("\n\n");
    },
    summary: null,
    renumber: false,
    defaultInsertBefore: "근거 출처",
    outlineLabel: "현재 문서 목차와 앞부분",
    evidenceDigest: (evidence) =>
      `사내 검색 대목 ${(evidence.internal || []).length}건 · 외부 자료 ${(evidence.news || []).length}건`,
    deriveTitle: ({ current, rawTitle, request }) => ({
      topic: current.title || rawTitle || request.slice(0, 40),
      title: current.title || rawTitle || request.slice(0, 40),
    }),
    async *research({ workspace, LLMConnector, plan, evidence }) {
      let next = evidence;
      const internalQueries = (plan.research?.internal || [])
        .map(String)
        .filter(Boolean)
        .slice(0, 4);
      const webQueries = allowWeb
        ? (plan.research?.news || []).map(String).filter(Boolean).slice(0, 3)
        : [];
      if (internalQueries.length) {
        yield {
          type: "progress",
          step: "internal",
          message: `사내 자료 검색: ${internalQueries.join(" · ")}`,
        };
        const VectorDb = getVectorDbClass();
        const passages = [];
        for (const q of internalQueries) {
          const res = await VectorDb.performSimilaritySearch({
            namespace: workspace.slug,
            input: q,
            LLMConnector,
            topN: 5,
          }).catch(() => ({ contextTexts: [] }));
          (res.contextTexts || [])
            .slice(0, PER_QUERY_PASSAGES)
            .forEach(
              (t) => t && passages.push({ text: scrubInternalIds(String(t)) })
            );
        }
        next = mergeEvidence(next, [], passages);
        yield {
          type: "progress",
          step: "internal_done",
          message: `사내 대목 ${passages.length}건`,
        };
      }
      if (webQueries.length) {
        yield {
          type: "progress",
          step: "web",
          message: `외부 검색: ${webQueries.join(" · ")}`,
        };
        const found = [];
        for (const q of webQueries) {
          const rows = await webSearch(q, { limit: 5 }).catch(() => []);
          rows.forEach((r) =>
            found.push({
              title: r.title,
              date: "",
              source: r.link,
              body: r.snippet,
            })
          );
        }
        next = mergeEvidence(next, found, []);
        yield {
          type: "progress",
          step: "web_done",
          message: `외부 자료 ${found.length}건`,
        };
      }
      return next;
    },
  };
}

module.exports = { createDraftProfile, parseDraft, composeDraft, extractJson };
