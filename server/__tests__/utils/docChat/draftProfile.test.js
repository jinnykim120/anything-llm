const mockSearch = jest.fn(async () => ({ contextTexts: ["사내 근거 문단"] }));
jest.mock("../../../utils/helpers", () => ({
  getVectorDbClass: () => ({ performSimilaritySearch: mockSearch }),
}));
const mockWeb = jest.fn(async () => [
  { title: "외부 기사", link: "https://ex.com/a", snippet: "외부 요약" },
]);
jest.mock("../../../utils/webSearch", () => ({ webSearch: mockWeb }));
jest.mock("../../../utils/analysisReport/research", () => ({
  collectNews: jest.fn(),
}));
jest.mock("../../../utils/analysisReport/internal", () => ({
  collectInternal: jest.fn(),
}));

const { runChatTurn } = require("../../../utils/analysisReport/chat");
const {
  createDraftProfile,
  parseDraft,
  composeDraft,
} = require("../../../utils/docChat/draftProfile");

const BASIC_MD =
  "# 보고서 제목\n\n## 목적\n- 목적 내용\n\n## 배경\n- 배경 내용\n\n## 주요 내용(현황)\n- 현황 내용\n";

function fakeLLM(responses) {
  const calls = [];
  return {
    calls,
    getChatCompletion: jest.fn(async (messages) => {
      calls.push(messages.map((m) => m.content).join("\n"));
      return { textResponse: responses.shift() };
    }),
  };
}
async function collect(gen) {
  const out = [];
  for await (const e of gen) out.push(e);
  return out;
}
const profileOf = (dataScope, reportType) =>
  createDraftProfile({ dataScope, reportType, guidance: ["개조식으로 쓴다"] });

describe("draft markdown parsing", () => {
  it("round-trips a basic report without adding numbers or banners", () => {
    const parsed = parseDraft(BASIC_MD);
    expect(parsed.title).toBe("보고서 제목");
    expect(parsed.sections.map((s) => s.heading)).toEqual([
      "목적",
      "배경",
      "주요 내용(현황)",
    ]);
    const out = composeDraft({
      title: parsed.title,
      sections: parsed.sections,
    });
    expect(out).toContain("## 배경\n- 배경 내용");
    expect(out).not.toMatch(/\d\.\s*목적/);
  });

  it("treats a press release as a single body without subheadings", () => {
    const md = "# 헤드라인\n\n> 부제\n\n첫 문단입니다.\n\n둘째 문단입니다.\n";
    const parsed = parseDraft(md, { press: true });
    expect(parsed.sections).toHaveLength(1);
    expect(parsed.sections[0].body).toContain("> 부제");
    expect(
      composeDraft({ title: parsed.title, sections: parsed.sections })
    ).toBe(
      "# 헤드라인\n\n> 부제\n\n첫 문단입니다.\n\n둘째 문단입니다.\n\n".replace(
        /\n\n$/,
        "\n"
      )
    );
  });
});

describe("draft chat turn", () => {
  it("rewrites only the requested section using the whole chat as context", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "배경을 보강했습니다.",
        research: { internal: ["점포 현황"], news: ["외부 검색어"] },
        edits: [
          {
            heading: "배경",
            action: "rewrite",
            instruction: "점포 수를 넣어서",
            evidence: "internal",
          },
        ],
      }),
      "- 점포 수 4,000개를 반영한 배경",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "배경에 점포 수를 넣어줘",
        history: [],
        markdown: BASIC_MD,
        asOf: "2026-12-03",
        context:
          "[채팅 대화]\n사용자: 점포가 몇 개야?\n답변: 약 4,000개입니다.",
        profile: profileOf("answer_only", "basic"),
      })
    );
    const done = events.find((e) => e.type === "done");
    expect(done.markdown).toContain("## 목적\n- 목적 내용");
    expect(done.markdown).toContain("## 배경\n- 점포 수 4,000개를 반영한 배경");
    expect(done.markdown).toContain("## 주요 내용(현황)\n- 현황 내용");
    expect(done.changed).toEqual(["배경"]);
    expect(llm.calls[1]).toContain("약 4,000개입니다"); // 채팅 내용이 반영된다
    expect(llm.calls[1]).toContain("사내 근거 문단"); // 새로 찾은 사내 근거
    expect(llm.calls[1]).toContain("- 배경 내용"); // 현재 내용을 보고 고친다
    expect(mockSearch).toHaveBeenCalledTimes(1);
  });

  it("never searches the web when the data scope is answer-only", async () => {
    mockWeb.mockClear();
    const llm = fakeLLM([
      JSON.stringify({
        reply: "ok",
        research: { internal: [], news: ["외부 검색어"] },
        edits: [
          {
            heading: "배경",
            action: "rewrite",
            instruction: "보강",
            evidence: "both",
          },
        ],
      }),
      "- 보강된 배경",
    ]);
    await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "배경 보강",
        markdown: BASIC_MD,
        asOf: "2026-12-03",
        profile: profileOf("answer_only", "basic"),
      })
    );
    expect(mockWeb).not.toHaveBeenCalled();
  });

  it("searches the web and marks external material when allowed", async () => {
    mockWeb.mockClear();
    const llm = fakeLLM([
      JSON.stringify({
        reply: "ok",
        research: { internal: [], news: ["외부 검색어"] },
        edits: [
          {
            heading: "배경",
            action: "rewrite",
            instruction: "동향 추가",
            evidence: "both",
          },
        ],
      }),
      "- 동향 (외부 자료)",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "동향도 넣어줘",
        markdown: BASIC_MD,
        asOf: "2026-12-03",
        profile: profileOf("answer_plus_web", "analysis"),
      })
    );
    expect(mockWeb).toHaveBeenCalledTimes(1);
    expect(llm.calls[1]).toContain("외부 요약");
    expect(llm.calls[1]).toContain("(외부 자료)");
    expect(events.find((e) => e.type === "done").evidence.news).toHaveLength(1);
  });

  it("rewrites a press release body as a whole and keeps the headline", async () => {
    const md = "# 헤드라인\n\n> 부제\n\n첫 문단입니다.\n";
    const llm = fakeLLM([
      JSON.stringify({
        reply: "리드를 바꿨습니다.",
        research: {},
        edits: [
          {
            heading: "본문",
            action: "rewrite",
            instruction: "리드를 더 간결하게",
            evidence: "none",
          },
        ],
      }),
      "> 부제\n\n더 간결한 리드 문단입니다.",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "리드를 간결하게",
        markdown: md,
        asOf: "2026-12-03",
        profile: profileOf("answer_only", "press"),
      })
    );
    const out = events.find((e) => e.type === "done").markdown;
    expect(out.startsWith("# 헤드라인")).toBe(true);
    expect(out).toContain("더 간결한 리드 문단입니다.");
    expect(out).not.toContain("##");
  });
});
