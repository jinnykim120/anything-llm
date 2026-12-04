jest.mock("../../../utils/analysisReport/research", () => ({
  collectNews: jest.fn(async () => []),
}));
jest.mock("../../../utils/analysisReport/internal", () => ({
  collectInternal: jest.fn(async () => ({ passages: [] })),
}));
const mockOfficial = jest.fn(async () => [
  {
    agency: "통계청(국가데이터처)",
    title: "2026년 10월 고용동향",
    link: "https://kostat.go.kr/board.es?act=view&list_no=1",
    date: "2026-11-11",
    body: "취업자 수는 2,900만 명이다.",
    attachments: [
      { name: "표.xlsx", text: "연도 취업자\n2023 2800\n2024 2850\n2025 2900" },
    ],
  },
]);
jest.mock("../../../utils/analysisReport/official", () => ({
  collectOfficial: mockOfficial,
}));

const {
  runChatTurn,
  composeReport,
  parseReport,
} = require("../../../utils/analysisReport/chat");
const {
  normalizeStatsPlan,
  statsChartBlock,
  statsSectionBody,
  nextLabels,
  runStatsStep,
} = require("../../../utils/analysisReport/statsStep");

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
const asOf = "2026-12-03";
const planWithStats = (extra = {}) =>
  JSON.stringify({
    reply: "취업자 추세를 정리합니다.",
    research: { official: [{ agency: "통계청", query: "고용동향" }] },
    stats: {
      needed: true,
      task: "취업자 수 추세와 예측",
      suggestedMethod: "time_series",
      reason: "추세 예측이 필요함",
    },
    edits: [
      {
        heading: "이슈 배경",
        action: "add",
        instruction: "취업자 현황",
        evidence: "news",
      },
    ],
    updateSummary: false,
    ...extra,
  });

describe("공식 자료 + 통계 분석 선택", () => {
  it("asks before running statistics and does no research yet", async () => {
    mockOfficial.mockClear();
    const llm = fakeLLM([planWithStats()]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "취업자 추세를 예측해줘",
        asOf,
      })
    );
    const choice = events.find((e) => e.type === "choice");
    expect(choice.question).toContain("함께 진행할까요");
    expect(choice.suggestedMethod).toBe("time_series");
    expect(choice.methods.some((m) => m.key === "linear_regression")).toBe(
      true
    );
    const done = events.find((e) => e.type === "done");
    expect(done.awaiting).toBe("stats");
    expect(done.unchanged).toBe(true);
    expect(mockOfficial).not.toHaveBeenCalled(); // 선택 전에는 조사도 하지 않는다
  });

  it("skips statistics when the user declines but still gathers official sources", async () => {
    const llm = fakeLLM([
      planWithStats(),
      "- 취업자는 2,900만 명이다 (통계청, 2026-11-11)",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "취업자 추세를 예측해줘",
        asOf,
        statsMode: { mode: "skip" },
      })
    );
    const done = events.find((e) => e.type === "done");
    expect(mockOfficial).toHaveBeenCalled();
    expect(done.evidence.official).toHaveLength(1);
    expect(done.evidence.official[0].attachments[0].name).toBe("표.xlsx");
    expect(llm.calls[1]).toContain("[O1] (제3자·공식) 통계청(국가데이터처)");
    expect(llm.calls[1]).toContain("2023 2800");
    const sections = parseReport(done.markdown).sections.map((s) => s.heading);
    expect(sections).not.toContain("통계 분석");
  });

  it("runs the stats module in auto mode and adds a 통계 분석 section with chart and inputs", async () => {
    const llm = fakeLLM([planWithStats(), "- 취업자 현황"]);
    const pipeline = jest.fn(async () => ({
      revised: "### 추세\n연 50만 명씩 늘었다.",
      method: "time_series",
      methodLabel: "시계열분석",
      result: { forecast: [2950, 3000] },
      input: {
        data: {
          series: [
            { period: "2023", value: 2800 },
            { period: "2024", value: 2850 },
            { period: "2025", value: 2900 },
          ],
        },
        params: {},
      },
    }));
    jest.doMock("../../../endpoints/statsAnalysis", () => ({
      runStatsPipeline: pipeline,
    }));
    jest.resetModules();
    const { runChatTurn: run } = require("../../../utils/analysisReport/chat");
    const events = await collect(
      run({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "취업자 추세를 예측해줘",
        asOf,
        statsMode: { mode: "auto", note: "2023~2025 값 사용" },
      })
    );
    const done = events.find((e) => e.type === "done");
    const stats = require("../../../utils/analysisReport/chat")
      .parseReport(done.markdown)
      .sections.find((s) => s.heading.includes("통계 분석"));
    expect(stats.body).toContain("시계열분석");
    expect(stats.body).toContain("```chart");
    expect(stats.body).toContain("2026(예측)");
    expect(stats.body).toContain("| 2025 | 2900 |");
    expect(pipeline).toHaveBeenCalledTimes(1);
    expect(pipeline.mock.calls[0][0].instruction).toContain(
      "2023~2025 값 사용"
    );
    expect(pipeline.mock.calls[0][0].sourceText).toContain("2023 2800"); // 공식 자료 첨부 표가 근거로 간다
    jest.dontMock("../../../endpoints/statsAnalysis");
  });
});

describe("statsStep helpers", () => {
  it("ignores plans that do not need statistics", () => {
    expect(normalizeStatsPlan({ needed: false })).toBeNull();
    expect(normalizeStatsPlan(undefined)).toBeNull();
    expect(
      normalizeStatsPlan({ needed: true, suggestedMethod: "없는방법" })
        .suggestedMethod
    ).toBeNull();
  });

  it("continues year and month labels, otherwise numbers the forecasts", () => {
    expect(nextLabels("2025", 2)).toEqual(["2026", "2027"]);
    expect(nextLabels("2026-11", 3)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(nextLabels("1분기", 2)).toEqual(["예측1", "예측2"]);
  });

  it("only draws a chart for time series with numeric values", () => {
    expect(statsChartBlock({ method: "ttest" })).toBe("");
    expect(
      statsChartBlock({
        method: "time_series",
        methodLabel: "시계열분석",
        input: {
          data: {
            series: [
              { period: "1", value: "x" },
              { period: "2", value: 3 },
            ],
          },
        },
        result: { forecast: [4] },
      })
    ).toBe("");
  });

  it("reports missing values instead of inventing them", async () => {
    const out = [];
    const gen = runStatsStep({
      LLMConnector: {},
      request: "추세",
      statsPlan: { task: "추세" },
      statsMode: { mode: "auto" },
      sourceText: "근거",
      runPipeline: async () => {
        throw new Error("분석에 필요한 자료가 부족합니다: 연도별 취업자 수");
      },
    });
    let r = await gen.next();
    while (!r.done) {
      out.push(r.value);
      r = await gen.next();
    }
    expect(r.value.ok).toBe(false);
    expect(r.value.missing).toBe("연도별 취업자 수");
    expect(out.some((e) => e.step === "stats_failed")).toBe(true);
    expect(
      statsSectionBody({ methodLabel: "x", revised: "y", method: "ttest" })
    ).toContain("x");
  });
});
