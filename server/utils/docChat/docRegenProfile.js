// [정기문서 갱신 — 대화로 고치기] 대화 엔진을 "작년 문서를 올해 기준으로 갱신"한 결과에 맞춘 규칙.
//   - 절 구조(작년 문서·빈양식의 목차)는 그대로 두고, 말한 절만 다시 쓴다.
//   - 근거가 없는 부분은 지어내지 않고 기존처럼 "[자료 필요: …]" 로 표시한다.
//   - 올해 기준(가이던스)과 작년 내용을 근거로 쓰고, 필요하면 아카이브를 더 검색한다.
const { getVectorDbClass } = require("../helpers");
const { mergeEvidence, sameHeading } = require("../analysisReport/chat");
const { scrubInternalIds } = require("../analysisReport");
const { writingStyleBlock } = require("../prompts/writingStyle");

// 검색은 절 확장으로 한 번에 수십 개 대목을 돌려주므로, 관련도 순으로 앞쪽만 쓴다.
const PER_QUERY_PASSAGES = 6;
const { needsMarker, extractNeeds } = require("../docRegen");

function parseRegen(markdown = "") {
  const lines = String(markdown || "").split(/\r?\n/);
  let title = "";
  const sections = [];
  let cur = null;
  for (const line of lines) {
    const h1 = line.match(/^#\s+(.+)$/);
    const h2 = line.match(/^##\s+(.+)$/);
    if (h1 && !title && !cur) title = h1[1].trim();
    else if (h2) {
      cur = { heading: h2[1].trim(), body: [] };
      sections.push(cur);
    } else if (cur) cur.body.push(line);
  }
  return {
    title,
    sections: sections.map((s) => ({
      heading: s.heading,
      body: s.body.join("\n").trim(),
    })),
  };
}

function composeRegen({ title, sections }) {
  const body = sections.map((s) => `## ${s.heading}\n\n${s.body}`).join("\n\n");
  return `# ${title}\n\n${body}`.trim();
}

function createDocRegenProfile() {
  const system = [
    "당신은 매년 쓰는 사내 문서를 올해 기준에 맞춰 갱신하는 작성 담당자입니다. 사용자와 대화하며 문서를 고쳐 나갑니다.",
    "- 사실은 [근거 자료]·[이 문서를 만들게 된 내용](올해 기준과 작년 문서)에 있는 내용만 씁니다. 근거에 없는 수치·날짜·기관명은 만들지 않습니다.",
    `- 근거가 없어 쓸 수 없는 부분은 지어내지 말고 ${needsMarker("어떤 자료가 필요한지 한 문장")} 형식으로 표시합니다.`,
    "- 작년 문서의 문체·형식·표 구조를 유지하고, 요청받은 부분만 바꿉니다. 바뀌지 않는 사실·숫자는 현재 내용 그대로 둡니다.",
    "- 파일 경로·문서 ID·내부 식별자는 쓰지 않습니다.",
    "- 요청받은 절의 본문만 출력합니다(제목 # · ## 줄은 쓰지 않음).",
    "",
    writingStyleBlock(),
  ].join("\n");

  const planSystem = [
    "당신은 매년 쓰는 사내 문서를 올해 기준에 맞춰 대화로 고쳐 나가는 작성 담당자입니다.",
    "사용자의 새 요청과 지금까지의 대화·현재 문서 목차를 보고 이번 턴에 할 일을 JSON 하나로만 답하세요(설명 문장 금지).",
    "",
    "{",
    '  "reply": "사용자에게 보여 줄 한두 문장 (무엇을 어떻게 반영했는지, 근거가 부족하면 그 사실)",',
    '  "research": { "internal": ["아카이브에서 새로 찾을 검색어"], "news": [] },',
    '  "edits": [',
    '    { "heading": "절 제목", "action": "add | rewrite | remove", "after": "add 일 때 그 뒤에 넣을 절 제목",',
    '      "instruction": "그 절에 무엇을 어떻게 쓸지 구체적으로", "evidence": "internal | none" }',
    "  ]",
    "}",
    "",
    "규칙:",
    "- 기존 절 구조(제목)를 유지합니다. 요청과 관련된 절만 고르고 나머지는 건드리지 않습니다.",
    "- 질문만 한 경우에는 edits 를 비우고 reply 로 답하세요.",
    "- 올해 기준·작년 문서 내용에 이미 있는 내용은 새로 검색하지 말고 그것을 먼저 쓰세요. 더 필요한 사실이 있을 때만 research.internal 에 검색어를 넣으세요.",
    "- '[자료 필요]' 표시가 있는 절에 사용자가 자료를 지정했거나 새 정보를 주면, 그 자료로 해당 부분을 채우도록 instruction 에 적으세요.",
    "- 외부 검색은 하지 않습니다(news 는 항상 빈 배열).",
  ].join("\n");

  return {
    system,
    planSystem,
    parse: parseRegen,
    compose: composeRegen,
    guidanceFor: () => "",
    evidenceText: (kind, evidence) =>
      kind === "none"
        ? ""
        : (evidence.internal || [])
            .map((p, i) => `[사내 ${i + 1}]\n${p.text}`)
            .join("\n\n"),
    summary: null,
    renumber: false,
    defaultInsertBefore: null,
    outlineLabel: "현재 문서 목차와 앞부분",
    evidenceDigest: (evidence) =>
      `아카이브 검색 대목 ${(evidence.internal || []).length}건`,
    deriveTitle: ({ current, rawTitle, request }) => ({
      topic: current.title || rawTitle || request.slice(0, 40),
      title: current.title || rawTitle || request.slice(0, 40),
    }),
    async *research({ workspace, LLMConnector, plan, evidence }) {
      const queries = (plan.research?.internal || [])
        .map(String)
        .filter(Boolean)
        .slice(0, 4);
      if (!queries.length) return evidence;
      yield {
        type: "progress",
        step: "internal",
        message: `아카이브 검색: ${queries.join(" · ")}`,
      };
      const VectorDb = getVectorDbClass();
      const passages = [];
      for (const q of queries) {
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
      yield {
        type: "progress",
        step: "internal_done",
        message: `아카이브 대목 ${passages.length}건`,
      };
      return mergeEvidence(evidence, [], passages);
    },
  };
}

/**
 * 엔진이 돌려준 markdown 을 정기문서 갱신 화면이 쓰는 절 구조로 되돌린다.
 * 기존 절은 근거(sources)·상태를 그대로 두고 내용과 "자료 필요" 목록만 새로 계산한다.
 */
function mergeBackSections({ markdown, previous = [] }) {
  const parsed = parseRegen(markdown);
  const sections = parsed.sections.map((s) => {
    const old = previous.find((p) => sameHeading(p.title, s.heading));
    const content = s.body;
    if (old)
      return {
        ...old,
        content,
        needs: extractNeeds(content),
        status:
          old.status === "keep" && content !== old.content
            ? "update"
            : old.status,
      };
    return {
      title: s.heading,
      content,
      needs: extractNeeds(content),
      sources: [],
      status: "new",
    };
  });
  return { title: parsed.title, sections };
}

module.exports = {
  createDocRegenProfile,
  parseRegen,
  composeRegen,
  mergeBackSections,
};
