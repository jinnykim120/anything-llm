const mockSearch = jest.fn(async () => ({
  contextTexts: ["아카이브 근거 문단"],
}));
jest.mock("../../../utils/helpers", () => ({
  getVectorDbClass: () => ({ performSimilaritySearch: mockSearch }),
}));
jest.mock("../../../utils/analysisReport/research", () => ({
  collectNews: jest.fn(),
}));
jest.mock("../../../utils/analysisReport/internal", () => ({
  collectInternal: jest.fn(),
}));

const { runChatTurn } = require("../../../utils/analysisReport/chat");
const {
  createDocRegenProfile,
  mergeBackSections,
} = require("../../../utils/docChat/docRegenProfile");
const { assembleMarkdown } = require("../../../utils/docRegen");

const previous = [
  {
    title: "개요",
    content: "작년 개요",
    needs: [],
    sources: [{ t: "s1" }],
    status: "keep",
  },
  {
    title: "실적",
    content: "[자료 필요: 올해 매출 실적]",
    needs: ["올해 매출 실적"],
    sources: [],
    status: "update",
  },
];
const markdown = assembleMarkdown({ title: "정기보고", sections: previous });

function fakeLLM(responses) {
  const calls = [];
  return {
    calls,
    getChatCompletion: jest.fn(async (m) => {
      calls.push(m.map((x) => x.content).join("\n"));
      return { textResponse: responses.shift() };
    }),
  };
}
async function collect(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}

describe("정기문서 갱신 — 대화로 고치기", () => {
  it("fills a [자료 필요] section from a pinned document and recomputes needs", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "지정한 자료로 실적을 채웠습니다.",
        research: {},
        edits: [
          {
            heading: "실적",
            action: "rewrite",
            instruction: "지정 자료의 매출로 채움",
            evidence: "none",
          },
        ],
      }),
      "올해 매출은 1,200억 원이다.",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "이 자료로 실적을 채워줘",
        markdown,
        asOf: "2026-12-03",
        context: "[올해 기준/가이던스]\n매출 중심으로 작성",
        pinned: [{ title: "매출 자료", text: "올해 매출은 1,200억 원" }],
        profile: createDocRegenProfile(),
      })
    );
    const done = events.find((e) => e.type === "done");
    const merged = mergeBackSections({ markdown: done.markdown, previous });
    const actual = merged.sections.find((s) => s.title === "실적");
    expect(actual.content).toBe("올해 매출은 1,200억 원이다.");
    expect(actual.needs).toEqual([]); // 자료 필요 표시가 사라진다
    const overview = merged.sections.find((s) => s.title === "개요");
    expect(overview.content).toBe("작년 개요");
    expect(overview.sources).toEqual([{ t: "s1" }]); // 바뀌지 않은 절은 근거·상태 그대로
    expect(overview.status).toBe("keep");
    expect(llm.calls[1]).toContain("올해 기준/가이던스");
    expect(llm.calls[1]).toContain("올해 매출은 1,200억 원");
  });

  it("marks an edited kept section as updated and a new section as new", () => {
    const md =
      "# T\n\n## 개요\n\n바뀐 개요\n\n## 부록\n\n새 절 [자료 필요: 부록 자료]";
    const merged = mergeBackSections({ markdown: md, previous });
    expect(merged.sections.find((s) => s.title === "개요").status).toBe(
      "update"
    );
    const added = merged.sections.find((s) => s.title === "부록");
    expect(added.status).toBe("new");
    expect(added.needs).toEqual(["부록 자료"]);
  });

  it("never searches the web", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "ok",
        research: { internal: ["매출"], news: ["외부"] },
        edits: [
          {
            heading: "실적",
            action: "rewrite",
            instruction: "보강",
            evidence: "internal",
          },
        ],
      }),
      "보강된 실적",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "보강",
        markdown,
        asOf: "2026-12-03",
        profile: createDocRegenProfile(),
      })
    );
    expect(mockSearch).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.step === "web")).toBe(false);
  });
});
