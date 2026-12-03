// [auto-docu 목표 3] 문서 초안 작성 — 검색 답변(사실 근거)을 바탕으로
// 두 축의 선택을 조합해 초안을 생성한다.
//
//   POST /workspace/:slug/draft
//   { sourceText, citations?, dataScope, reportType, instructions? }
//
//   dataScope  "answer_only"      — 위 답변 내용에만 근거 (새 사실 추가 금지)
//              "answer_plus_web"  — 답변 + 최신 외부 검색 자료로 보강
//   reportType "basic"    — 목적/배경/현황만 정리
//              "analysis" — 위 + (answer_only: 시사점·검토의견·향후조치 /
//                                  answer_plus_web: 관련 동향·리스크)
//
// 규칙: answer_only 는 sourceText 에 담긴 사실만 근거로 삼고, 새로운 수치·
// 사실·인용을 만들지 않는다. answer_plus_web 은 추가로 웹 검색 결과를 근거로
// 허용하되, 어떤 문장이 외부 자료에서 왔는지 항상 구분해 표시한다.
const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { validWorkspaceSlug } = require("../utils/middleware/validWorkspace");
const { getLLMProvider, stripThinkingFromText } = require("../utils/helpers");
const { webSearch } = require("../utils/webSearch");
const { COMPANY_GLOSSARY } = require("../utils/prompts/companyGlossary");
const { writingStyleBlock } = require("../utils/prompts/writingStyle");
const { resolveOwnedArchiveDocs } = require("../utils/docRegen");
const { writeResponseChunk } = require("../utils/helpers/chat/responses");
const { runChatTurn } = require("../utils/analysisReport/chat");
const { createDraftProfile } = require("../utils/docChat/draftProfile");
const {
  loadPinnedDocs,
  normalizeUploadedDocs,
  pinnedNotices,
} = require("../utils/analysisReport/pinned");

// [auto-docu 근거 문서 추가] 통계분석의 MAX_UPLOADED_TEXT_CHARS_PER_FILE과
// 같은 값 — 반기보고서급 대형 문서 하나가 컨텍스트를 통째로 잡아먹지 않게.
const MAX_ARCHIVE_DOC_CHARS = 60000;

const DATA_SCOPES = {
  answer_only: { label: "답변 내용만" },
  answer_plus_web: { label: "외부자료 보강" },
};

const REPORT_TYPES = {
  basic: { label: "기본보고서" },
  analysis: { label: "분석보고서" },
  press: { label: "보도자료" },
};

// 두 축은 서로 독립적이라, 보고서 형식은 공통 뼈대 + 조건별 추가 절로 구성한다.
const SECTION_GUIDANCE = {
  base: [
    "구조: 반드시 마크다운 소제목(##)으로 '## 목적', '## 배경', '## 주요 내용(현황)' 절을 이 순서로 만들고, 각 절 본문은 '-' 불릿 중심으로 작성.",
    "형식: 개조식(불릿) 중심, 핵심을 먼저 제시하는 두괄식.",
    "문체: 간결한 개조식 종결('~함', '~임', '~필요'). 군더더기 표현 배제.",
    "숫자·일정·기관명은 근거 자료에 있는 그대로만 사용.",
    "표로 정리하는 게 더 명확한 수치·비교 내용이 있으면 마크다운 표(| | |, 헤더 구분선 포함)로 작성.",
  ],
  analysisAnswerOnly: [
    "'## 주요 내용(현황)' 다음에 '## 시사점 및 검토의견', '## 향후 조치(건의)' 절을 이 순서로 추가.",
    "이 두 절은 오직 위 '사실 근거'(답변 내용) 안에서만 판단·추론하며, 근거에 없는 새로운 사실이나 외부 정보를 끌어와 채우지 않는다.",
  ],
  analysisAnswerPlusWeb: [
    "'## 주요 내용(현황)' 다음에 '## 관련 동향', '## 문제점 및 리스크' 절을 이 순서로 추가.",
    "이 두 절은 아래 '외부 검색 자료'에서 발견된 최신 동향·이슈를 적극 반영해, 앞으로의 방향성 판단에 도움이 되도록 작성.",
  ],
  // 보도자료는 보고서(목적/배경/현황)와 구조·문체가 전혀 달라 base 를 쓰지 않는다.
  press: [
    "이 문서는 보고서가 아니라 언론 배포용 '보도자료'다. '목적/배경/현황' 같은 보고서 구조를 만들지 말 것.",
    "소제목('##')을 쓰지 않는다. 제목 아래부터 끝까지 하나의 기사처럼 끊김 없이 이어지는 서술문 문단으로 쓴다.",
    "첫 줄 '# 제목'은 기사 헤드라인 — 핵심 사실·성과를 담은 한 문장(40자 내외), 명사형 종결.",
    "제목 바로 아래 한 줄로 '> 부제'(인용 블록)를 두어 제목을 보완하는 핵심 수치나 의미를 적는다.",
    "첫 문단(리드)은 누가·언제·무엇을·왜·어떻게(5W1H) 핵심을 2~3문장으로 압축한다. 가장 중요한 내용을 맨 앞에 두는 역피라미드 구조로, 이후 문단은 중요도 순으로 배열한다.",
    "본문은 개조식 불릿이 아니라 기사체 서술문('~했다', '~할 계획이다')의 완결된 문단으로 쓴다. 문단당 2~4문장, 문단 사이는 접속·지시어로 자연스럽게 연결한다.",
    "수치·일정·기관명은 근거 자료에 있는 그대로만 사용. 근거 없는 최상급 수식('최초', '최대', '획기적')은 근거 자료에 명시된 경우에만 쓴다.",
    "비교·추이 수치가 많으면 본문 중간에 마크다운 표를 넣을 수 있다.",
    "기대효과·향후 계획은 별도 절 없이 마지막 본문 문단에서 근거 자료에 있는 내용만 서술한다. 근거가 없으면 생략한다.",
    "관계자 발언(인용문)은 근거 자료에 실제 발언이 있을 때만 큰따옴표로 본문에 녹여 옮긴다. 없으면 지어내지 말고 본문 끝에 '(관계자 발언: 추가 확인 필요)' 한 줄만 둔다.",
    "본문이 끝나면 구분선('---') 아래에 '회사(기관) 소개:', '문의:' 두 줄만 일반 텍스트로 적는다. 근거 자료에 있는 내용만 쓰고, 없으면 '추가 확인 필요'로 표시한다.",
    "맨 끝에 '## 근거 출처' 절만 예외적으로 허용하며, 제목 바로 아래에 '(내부 검토용 — 언론 배포 시 삭제)'라고 표시한다.",
  ],
  webSources: [
    "'## 근거 출처' 절 바로 앞에 '## 외부 참고자료' 절을 두어, 아래 '외부 검색 자료' 목록의 제목과 URL을 그대로 나열.",
    "본문 중 외부 검색 자료에서 가져온 사실·주장에는 문장 끝에 '(외부 자료)'라고 표시해 내부 답변 근거와 구분한다.",
  ],
};

function buildGuidance(dataScope, reportType) {
  if (reportType === "press") {
    const guidance = [...SECTION_GUIDANCE.press];
    if (dataScope === "answer_plus_web")
      guidance.push(
        "외부 검색 자료는 업계 동향·배경 문맥 보강에만 쓰고, 해당 문장 끝에 '(외부 자료)'를 표시한다. 보도자료의 핵심 사실(성과·수치·계획)은 내부 사실 근거에서만 가져온다.",
        "'## 근거 출처' 절 앞에 '## 외부 참고자료' 절을 두어 외부 검색 자료의 제목과 URL을 나열한다."
      );
    return guidance;
  }
  const guidance = [...SECTION_GUIDANCE.base];
  if (reportType === "analysis") {
    guidance.push(
      ...(dataScope === "answer_plus_web"
        ? SECTION_GUIDANCE.analysisAnswerPlusWeb
        : SECTION_GUIDANCE.analysisAnswerOnly)
    );
  }
  if (dataScope === "answer_plus_web")
    guidance.push(...SECTION_GUIDANCE.webSources);
  return guidance;
}

function comboLabel(dataScope, reportType) {
  return `${DATA_SCOPES[dataScope].label} · ${REPORT_TYPES[reportType].label}`;
}

function citationLines(citations = []) {
  if (!Array.isArray(citations) || citations.length === 0)
    return "(제공된 출처 없음)";
  const seen = new Set();
  const lines = [];
  for (const c of citations) {
    // link:// 소스(웹 검색 결과)는 "외부 참고자료" 절에서 별도로 다루므로 여기 목록에서는 제외.
    if (
      typeof c?.chunkSource === "string" &&
      c.chunkSource.startsWith("link://")
    )
      continue;
    const title =
      c?.title ||
      c?.metadata?.title ||
      c?.chunkSource ||
      c?.docSource ||
      "제목 미상";
    const loc =
      c?.metadata?.section_path ||
      c?.section_path ||
      (c?.metadata?.page_number ? `${c.metadata.page_number}쪽` : "") ||
      c?.chunkSource ||
      "";
    const key = `${title}|${loc}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(loc ? `- ${title} (${loc})` : `- ${title}`);
    if (lines.length >= 20) break;
  }
  return lines.length ? lines.join("\n") : "(제공된 출처 없음)";
}

// citations 중 이미 채팅 답변이 "내부 + 외부 자료" 모드로 가져온 웹 결과가
// 있으면(link:// 소스) 재사용한다 — 같은 자료를 또 검색해 낭비하지 않는다.
function existingWebSources(citations = []) {
  if (!Array.isArray(citations)) return [];
  return citations
    .filter(
      (c) =>
        typeof c?.chunkSource === "string" &&
        c.chunkSource.startsWith("link://")
    )
    .map((c) => ({
      title: c.title || "제목 미상",
      link: c.chunkSource.slice("link://".length),
      snippet: c.text || "",
    }));
}

function mergeWebSources(existing = [], fresh = [], cap = 8) {
  const seen = new Set();
  const out = [];
  for (const item of [...existing, ...fresh]) {
    const key = (item.link || "").split("#")[0];
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= cap) break;
  }
  return out;
}

// [auto-docu 후속질문] condenseFollowupQuery 와 같은 패턴 — 답변 내용을 바탕으로
// 보고서에 필요한 검색어를 뽑아내는 짧은 LLM 호출 하나.
async function deriveDraftSearchQueries({
  sourceText,
  instructions,
  LLMConnector,
}) {
  const system = [
    "아래 보고서 초안 내용을 바탕으로, 최신 동향·규제·리스크를 파악하는 데",
    "도움이 될 웹 검색어를 1~3개 만든다.",
    "각 검색어는 한 줄에 하나씩, 설명이나 번호 없이 검색어 자체만 적는다.",
    "이미 답변에 있는 내용을 그대로 반복하지 말고, 답변에 없는 최신 정보를",
    "찾는 데 도움이 되는 검색어로 만든다.",
  ].join("\n");
  const user = [
    `## 보고서 근거 내용\n${String(sourceText).slice(0, 4000)}`,
    instructions ? `## 사용자 추가 요청\n${instructions}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  try {
    const { textResponse } = await LLMConnector.getChatCompletion(
      [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      { temperature: 0.2 }
    );
    return String(textResponse || "")
      .split("\n")
      .map((line) => line.replace(/^[-*\d.\s]+/, "").trim())
      .filter(Boolean)
      .slice(0, 3);
  } catch (e) {
    console.error(
      "[deriveDraftSearchQueries] failed, skipping fresh web search:",
      e.message
    );
    return [];
  }
}

async function gatherWebSources({
  sourceText,
  instructions,
  citations,
  LLMConnector,
}) {
  const reused = existingWebSources(citations);
  const queries = await deriveDraftSearchQueries({
    sourceText,
    instructions,
    LLMConnector,
  });
  const fetched = [];
  for (const query of queries) {
    try {
      const results = await webSearch(query, { limit: 4 });
      fetched.push(...results);
    } catch (e) {
      console.error(
        "[gatherWebSources] webSearch failed for query:",
        query,
        e.message
      );
    }
  }
  return mergeWebSources(reused, fetched);
}

function webSourcesBlock(items = []) {
  if (!items.length) return "(외부 검색 결과 없음 — 위 답변 내용만으로 작성)";
  return items
    .map((r, i) => `[외부${i}]: ${r.title}\n${r.snippet}\nURL: ${r.link}`)
    .join("\n\n");
}

// [auto-docu 근거 문서 추가] 답변 내용만으로는 부족할 때, 아카이브에서 직접
// 고른 문서를 검색 없이 통째로 추가 근거로 붙인다 — 통계분석의 아카이브
// 선택과 같은 원칙, 사용 시점만 다르다(생성 전 or 작성중 화면에서 다시 생성).
function archiveDocsBlock(docs = []) {
  if (!docs.length) return "";
  return docs
    .map(
      (d) =>
        `### ${d.title}\n${String(d.pageContent || "").slice(0, MAX_ARCHIVE_DOC_CHARS)}`
    )
    .join("\n\n");
}

function buildMessages({
  sourceText,
  citations,
  dataScope,
  reportType,
  instructions,
  webSources,
  archiveDocs = [],
}) {
  const guidance = buildGuidance(dataScope, reportType);
  const label = comboLabel(dataScope, reportType);
  const hasArchiveDocs = archiveDocs.length > 0;
  const system =
    [
      "당신은 한국의 공공·기업 정책지원 실무자를 돕는 문서 작성 보조자입니다.",
      dataScope === "answer_plus_web"
        ? "아래 '사실 근거'와 '외부 검색 자료'에 담긴 내용만을 근거로 문서를 작성합니다."
        : "아래 '사실 근거'에 담긴 내용만을 근거로 문서를 작성합니다.",
      hasArchiveDocs
        ? "'추가 아카이브 자료'가 있으면 사실 근거와 동등한 근거로 취급해 반영합니다."
        : "",
      dataScope === "answer_plus_web"
        ? "사실 근거와 외부 검색 자료에 없는 수치, 날짜, 기관명, 인용, 결론을 새로 만들어 내지 마십시오."
        : hasArchiveDocs
          ? "사실 근거와 추가 아카이브 자료에 없는 수치, 날짜, 기관명, 인용, 결론을 새로 만들어 내지 마십시오."
          : "사실 근거에 없는 수치, 날짜, 기관명, 인용, 결론을 새로 만들어 내지 마십시오.",
      "이메일 주소, 전화번호, 담당자명 등 개인·계정 정보는 사실 근거에 실제로",
      "적혀 있는 경우에만 사용하고, 없으면 '추가 확인 필요'로만 표시하십시오.",
      "이 시스템(운영 환경)의 사용자·개발자 계정 정보를 절대 언급하지 마십시오.",
      "근거가 부족한 부분은 추측하지 말고 '추가 확인 필요'로 표시합니다.",
      "표현을 다듬고 구조를 갖추되, 사실 자체는 바꾸지 않습니다.",
      "출력은 한국어 Markdown. 첫 줄은 '# 제목' 형식의 제목 한 줄.",
      "작성 지침에 나열된 절 제목은 반드시 '##' 마크다운 헤딩으로 표시하십시오.",
      "'□', '▶' 같은 기호나 굵은 글씨로 절 제목을 대신하지 마십시오 — 렌더러가",
      "'##' 헤딩만 서식을 입히므로, 다른 표기는 문서에서 밋밋하게 보입니다.",
    ]
      .filter(Boolean)
      .join("\n") +
    `\n\n${writingStyleBlock()}` +
    `\n\n${COMPANY_GLOSSARY}`;

  const user = [
    `## 작성 유형\n${label}`,
    `## 작성 지침\n${guidance.map((g) => `- ${g}`).join("\n")}`,
    instructions
      ? `## 사용자 추가 요청\n${instructions}`
      : "## 사용자 추가 요청\n(없음 — 기본 지침에 따라 작성)",
    `## 사실 근거 (검색 답변 결과)\n${sourceText}`,
    dataScope === "answer_plus_web"
      ? `## 외부 검색 자료\n${webSourcesBlock(webSources)}`
      : "",
    hasArchiveDocs
      ? `## 추가 아카이브 자료\n${archiveDocsBlock(archiveDocs)}`
      : "",
    `## 근거 출처 목록\n${citationLines(citations)}`,
    [
      "## 지시",
      dataScope === "answer_plus_web"
        ? "위 '사실 근거'와 '외부 검색 자료'의 내용을"
        : "위 '사실 근거'의 내용을",
      hasArchiveDocs ? "'추가 아카이브 자료'와 함께" : "",
      "위 작성 유형과",
      "지침, 사용자 추가 요청에 맞추어 완성된 문서 초안으로 작성하십시오.",
      "문서 마지막에 '## 근거 출처' 절을 두어 위 출처 목록을 정리해 주십시오.",
    ]
      .filter(Boolean)
      .join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function extractTitle(markdown = "", fallback = "문서 초안") {
  const line = String(markdown)
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("# "));
  if (!line) return fallback;
  return line.replace(/^#\s+/, "").trim() || fallback;
}

// [auto-docu 화면 편집 Phase 3a] 미리보기에서 블록 하나를 클릭해 "이 부분만
// 이렇게 고쳐줘"라고 요청하면, 그 블록의 마크다운만 다시 써서 돌려준다 —
// 문서 전체를 다시 생성하지 않는다.
function buildBlockReviseMessages({
  blockMarkdown,
  instruction,
  surroundingContext,
}) {
  const system =
    [
      "당신은 한국어 보고서 문서의 한 부분(블록)만 다듬는 편집 보조자입니다.",
      "아래 '수정할 부분'의 마크다운만 사용자 요청에 맞게 다시 쓰십시오.",
      "그 앞뒤에 있는 문서의 다른 부분은 절대 언급하거나 새로 만들지 않습니다.",
      "형식(제목 레벨 '#'/'##' 개수, 목록/표 여부)은 원래 블록과 같게 유지하십시오.",
      "사실 근거 없는 새로운 수치·날짜·기관명·인용을 만들어 내지 마십시오.",
      "결과는 수정된 마크다운 텍스트만 출력하십시오. 설명, 따옴표, 코드펜스 없이.",
    ].join("\n") +
    `\n\n${writingStyleBlock({ visuals: false })}` +
    `\n\n${COMPANY_GLOSSARY}`;
  const user = [
    surroundingContext
      ? `## 문서 맥락(참고용, 수정 대상 아님)\n${surroundingContext}`
      : "",
    `## 수정할 부분\n${blockMarkdown}`,
    `## 사용자 요청\n${instruction}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [
    { role: "system", content: system },
    { role: "user", content: user },
  ];
}

function cleanRevisedBlock(text = "") {
  return String(text)
    .replace(/^```(?:markdown|md)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
}

function draftEndpoints(app) {
  if (!app) return;

  app.post(
    "/workspace/:slug/draft/revise-block",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const workspace = response.locals.workspace;
        const {
          blockMarkdown = "",
          instruction = "",
          surroundingContext = "",
        } = reqBody(request);

        if (!String(blockMarkdown).trim())
          return response
            .status(400)
            .json({ error: "수정할 블록 내용이 없습니다." });
        if (!String(instruction).trim())
          return response
            .status(400)
            .json({ error: "어떻게 고칠지 요청 내용을 입력해 주세요." });

        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });

        const messages = buildBlockReviseMessages({
          blockMarkdown: String(blockMarkdown).trim(),
          instruction: String(instruction).trim(),
          surroundingContext: String(surroundingContext || "").slice(0, 2000),
        });

        const { textResponse } = await LLMConnector.getChatCompletion(
          messages,
          { temperature: workspace?.openAiTemp ?? LLMConnector.defaultTemp }
        );

        const revised = cleanRevisedBlock(
          stripThinkingFromText(String(textResponse || ""))
        );
        if (!revised)
          return response
            .status(500)
            .json({ error: "수정 결과가 비어 있습니다. 다시 시도해 주세요." });

        return response.status(200).json({ revised });
      } catch (e) {
        console.error("POST /workspace/:slug/draft/revise-block", e);
        return response
          .status(e.code === "RATE_LIMITED" ? 429 : 500)
          .json({ error: e.message || "수정 중 오류가 발생했습니다." });
      }
    }
  );

  // [문서 초안 — 대화로 고치기] 만들어진 초안을 채팅으로 이어서 고친다. 채팅 전체와 사내 자료
  // 검색(자료 범위가 허용하면 외부 검색)을 근거로, 요청과 관련된 절만 다시 쓴다.
  //   POST /workspace/:slug/draft/chat  SSE
  //   { message, history, markdown, evidence, dataScope, reportType, threadMessages, sourceText }
  app.post(
    "/workspace/:slug/draft/chat",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      response.setHeader("Cache-Control", "no-cache");
      response.setHeader("Content-Type", "text/event-stream");
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Connection", "keep-alive");
      response.flushHeaders();
      try {
        const workspace = response.locals.workspace;
        const {
          message = "",
          history = [],
          markdown = "",
          evidence = {},
          dataScope = "answer_only",
          reportType = "basic",
          threadMessages = [],
          sourceText = "",
          pinnedDocIds = [],
          uploadedDocs = [],
        } = reqBody(request);
        if (!DATA_SCOPES[dataScope])
          throw new Error(`알 수 없는 자료 범위입니다: ${dataScope}`);
        if (!REPORT_TYPES[reportType])
          throw new Error(`알 수 없는 문서 유형입니다: ${reportType}`);

        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });
        // 이 문서를 만들게 된 채팅 — 마지막 답변만이 아니라 대화 전체(최근 12턴)와 처음 근거.
        const thread = (Array.isArray(threadMessages) ? threadMessages : [])
          .filter((m) => m && m.text)
          .slice(-12)
          .map(
            (m) =>
              `${m.role === "user" ? "사용자" : "답변"}: ${String(m.text).slice(0, 1500)}`
          )
          .join("\n");
        const context = [
          thread && `[채팅 대화]\n${thread}`,
          String(sourceText).trim() &&
            `[초안의 처음 사실 근거(답변)]\n${String(sourceText).slice(0, 6000)}`,
        ]
          .filter(Boolean)
          .join("\n\n");

        const profile = createDraftProfile({
          dataScope,
          reportType,
          guidance: buildGuidance(dataScope, reportType),
        });
        const pinnedResult = await loadPinnedDocs(workspace, pinnedDocIds);
        const uploaded = normalizeUploadedDocs(uploadedDocs);
        pinnedNotices(pinnedResult, uploaded).forEach((e) =>
          writeResponseChunk(response, e)
        );
        for await (const event of runChatTurn({
          pinned: [...pinnedResult.docs, ...uploaded],
          workspace,
          LLMConnector,
          message,
          history: Array.isArray(history) ? history : [],
          markdown: String(markdown || ""),
          evidence: evidence && typeof evidence === "object" ? evidence : {},
          asOf: new Date().toISOString().slice(0, 10),
          context,
          profile,
        }))
          writeResponseChunk(response, event);
      } catch (e) {
        console.error("POST /workspace/:slug/draft/chat", e);
        writeResponseChunk(response, { type: "error", error: e.message });
      }
      response.end();
    }
  );

  app.post(
    "/workspace/:slug/draft",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const workspace = response.locals.workspace;
        const {
          sourceText = "",
          citations = [],
          dataScope = "answer_only",
          reportType = "basic",
          instructions = "",
          archiveDocIds = [],
        } = reqBody(request);

        if (!String(sourceText).trim())
          return response
            .status(400)
            .json({ error: "초안의 근거가 될 답변 내용이 없습니다." });
        if (!DATA_SCOPES[dataScope])
          return response
            .status(400)
            .json({ error: `알 수 없는 자료 범위입니다: ${dataScope}` });
        if (!REPORT_TYPES[reportType])
          return response
            .status(400)
            .json({ error: `알 수 없는 문서 유형입니다: ${reportType}` });

        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });

        const trimmedInstructions = String(instructions || "").trim();
        const trimmedSourceText = String(sourceText).trim();

        const webSources =
          dataScope === "answer_plus_web"
            ? await gatherWebSources({
                sourceText: trimmedSourceText,
                instructions: trimmedInstructions,
                citations,
                LLMConnector,
              })
            : [];

        const archiveDocs = await resolveOwnedArchiveDocs({
          workspaceId: workspace.id,
          docIds: archiveDocIds,
        });

        const messages = buildMessages({
          sourceText: trimmedSourceText,
          citations,
          dataScope,
          reportType,
          instructions: trimmedInstructions,
          webSources,
          archiveDocs,
        });

        const { textResponse, metrics } = await LLMConnector.getChatCompletion(
          messages,
          { temperature: workspace?.openAiTemp ?? LLMConnector.defaultTemp }
        );

        const draft = stripThinkingFromText(String(textResponse || "")).trim();
        if (!draft)
          return response.status(500).json({
            error: "초안 생성 결과가 비어 있습니다. 다시 시도해 주세요.",
          });

        return response.status(200).json({
          draft,
          title: extractTitle(
            draft,
            `${comboLabel(dataScope, reportType)} 초안`
          ),
          dataScope,
          reportType,
          externalSourcesUsed: webSources.length,
          archiveDocsUsed: archiveDocs.length,
          metrics: metrics || {},
        });
      } catch (e) {
        console.error("POST /workspace/:slug/draft", e);
        return response
          .status(e.code === "RATE_LIMITED" ? 429 : 500)
          .json({ error: e.message || "초안 생성 중 오류가 발생했습니다." });
      }
    }
  );
}

module.exports = {
  draftEndpoints,
  // exported for unit tests — pure helpers, no Express/DB involved.
  DATA_SCOPES,
  REPORT_TYPES,
  buildGuidance,
  comboLabel,
  citationLines,
  existingWebSources,
  mergeWebSources,
  webSourcesBlock,
  archiveDocsBlock,
  deriveDraftSearchQueries,
  gatherWebSources,
  buildMessages,
  extractTitle,
  buildBlockReviseMessages,
  cleanRevisedBlock,
};
