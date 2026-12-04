jest.mock("../../../utils/analysisReport/research", () => ({
  collectNews: jest.fn(async () => [
    {
      title: "기사 A",
      date: "2026-12-01",
      source: "매체",
      body: "본문 A".repeat(40),
    },
  ]),
}));
jest.mock("../../../utils/analysisReport/internal", () => ({
  collectInternal: jest.fn(async () => ({
    passages: [{ text: "사내 대목 1" }],
    docCount: 3,
  })),
}));

const {
  runChatTurn,
  parseReport,
  composeReport,
  renumber,
  mergeEvidence,
  extractJson,
} = require("../../../utils/analysisReport/chat");
const research = require("../../../utils/analysisReport/research");

/** 호출마다 준비된 응답을 차례로 돌려주는 가짜 LLM. */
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

describe("report markdown helpers", () => {
  const md = composeReport({
    title: "시험 분석 보고서",
    asOf: "2026-12-03",
    sections: [
      { heading: "요약", body: "| a | b |\n|---|---|\n| 1 | 2 |" },
      { heading: "1. 이슈 배경", body: "배경 본문" },
    ],
  });

  it("round-trips title and sections", () => {
    const parsed = parseReport(md);
    expect(parsed.title).toBe("시험 분석 보고서");
    expect(parsed.sections.map((s) => s.heading)).toEqual([
      "요약",
      "1. 이슈 배경",
    ]);
    expect(parsed.sections[1].body).toBe("배경 본문");
  });

  it("renumbers sections in order and keeps the summary unnumbered", () => {
    const out = renumber([
      { heading: "요약", body: "" },
      { heading: "3. 사내 연계", body: "" },
      { heading: "새 절", body: "" },
    ]);
    expect(out.map((s) => s.heading)).toEqual([
      "요약",
      "1. 사내 연계",
      "2. 새 절",
    ]);
  });

  it("merges evidence without duplicates and caps its size", () => {
    const first = mergeEvidence(
      {},
      [{ title: "A", body: "x" }],
      [{ text: "t1" }]
    );
    const second = mergeEvidence(
      first,
      [{ title: "A" }, { title: "B" }],
      [{ text: "t1" }]
    );
    expect(second.news.map((n) => n.title).sort()).toEqual(["A", "B"]);
    expect(second.internal).toHaveLength(1);
  });

  it("extracts JSON from fenced or chatty replies", () => {
    expect(extractJson('설명\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson("not json")).toBeNull();
  });
});

describe("runChatTurn", () => {
  const asOf = "2026-12-03";

  it("builds only the requested section on the first turn", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "이슈 배경부터 정리했습니다.",
        title: "장애인 접근권 이슈",
        research: { news: ["장애인 접근권"], internal: [] },
        edits: [
          {
            heading: "이슈 배경",
            action: "add",
            instruction: "시간순으로",
            evidence: "news",
          },
        ],
        updateSummary: true,
      }),
      "| 날짜 | 매체 | 핵심 사실 |\n|---|---|---|\n| 2026-12-01 | 매체 | 사실 |",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "장애인 이슈 알려줘",
        asOf,
      })
    );
    const done = events.find((e) => e.type === "done");
    expect(done.unchanged).toBe(false);
    expect(done.changed).toEqual(["이슈 배경"]);
    const parsed = parseReport(done.markdown);
    expect(parsed.title).toBe("장애인 접근권 이슈 분석 보고서");
    // 절이 하나뿐이면 요약 표는 만들지 않는다
    expect(parsed.sections.map((s) => s.heading)).toEqual(["1. 이슈 배경"]);
    expect(done.evidence.news).toHaveLength(1);
    expect(llm.getChatCompletion).toHaveBeenCalledTimes(2);
  });

  it("rewrites only the targeted section and leaves the others untouched", async () => {
    const markdown = composeReport({
      title: "T 분석 보고서",
      asOf,
      sections: [
        { heading: "1. 이슈 배경", body: "배경 원문 그대로" },
        { heading: "2. 선택지 비교", body: "예전 선택지" },
      ],
    });
    const llm = fakeLLM([
      JSON.stringify({
        reply: "1안/2안으로 나누었습니다.",
        research: { news: [], internal: [] },
        edits: [
          {
            heading: "선택지 비교",
            action: "rewrite",
            instruction: "1안/2안으로",
            evidence: "none",
          },
        ],
      }),
      "### 1안\n내용\n### 2안\n내용",
    ]);
    research.collectNews.mockClear();
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "선택지를 1안 2안으로 만들어줘",
        history: [{ role: "user", text: "이전 질문" }],
        markdown,
        asOf,
      })
    );
    const done = events.find((e) => e.type === "done");
    const sections = parseReport(done.markdown).sections;
    expect(sections.find((s) => s.heading === "1. 이슈 배경").body).toBe(
      "배경 원문 그대로"
    );
    expect(sections.find((s) => s.heading === "2. 선택지 비교").body).toContain(
      "1안"
    );
    expect(research.collectNews).not.toHaveBeenCalled(); // 새 조사 불필요
    expect(llm.calls[1]).toContain("예전 선택지"); // 현재 내용을 보고 고친다
    expect(llm.calls[1]).toContain("이전 질문"); // 대화 내용이 반영된다
  });

  it("answers a plain question without touching the report", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "현재 점포 수는 본문 2절에 있습니다.",
        edits: [],
      }),
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "점포 수가 몇이야?",
        markdown: "# T\n\n## 1. a\n본문",
        asOf,
      })
    );
    const done = events.find((e) => e.type === "done");
    expect(done.unchanged).toBe(true);
    expect(done.markdown).toBe("# T\n\n## 1. a\n본문");
  });

  it("refreshes the summary once enough sections exist", async () => {
    const markdown = composeReport({
      title: "T 분석 보고서",
      asOf,
      sections: [
        { heading: "1. 이슈 배경", body: "b" },
        { heading: "2. 법령·제도·판례", body: "l" },
      ],
    });
    const llm = fakeLLM([
      JSON.stringify({
        reply: "리스크를 추가했습니다.",
        research: {},
        edits: [
          {
            heading: "당사 관계성과 리스크",
            action: "add",
            instruction: "표로",
            evidence: "both",
          },
        ],
      }),
      "리스크 본문",
      "| 구분 | 실행 시 | 미실행 시 |\n|---|---|---|\n| 비용 | 미확인 | 미확인 |",
      "**핵심:** 자사 자료 위주\n\n| 쟁점 | 자사 | 외부 | 근거 | 보강 |\n|---|---|---|---|---|\n| a | b | c | d | e |",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "리스크도 넣어줘",
        format: "module",
        markdown,
        asOf,
      })
    );
    const sections = parseReport(
      events.find((e) => e.type === "done").markdown
    ).sections;
    expect(sections[0].heading).toBe("요약");
    expect(sections.map((s) => s.heading)).toEqual([
      "요약",
      "1. 이슈 배경",
      "2. 법령·제도·판례",
      "3. 당사 관계성과 리스크",
      "4. 관점 점검",
    ]);
  });

  it("rejects an empty request", async () => {
    await expect(
      collect(
        runChatTurn({
          workspace: {},
          LLMConnector: fakeLLM([]),
          message: "  ",
          asOf,
        })
      )
    ).rejects.toThrow();
  });
});

describe("runChatTurn with user-pinned internal documents", () => {
  const asOf = "2026-12-03";
  const markdown = composeReport({
    title: "T 분석 보고서",
    asOf,
    sections: [{ heading: "1. 이슈 배경", body: "배경 원문" }],
  });

  it("shows pinned documents to the planner and the writer, and carries them to the next turn", async () => {
    const llm = fakeLLM([
      JSON.stringify({
        reply: "지정한 자료를 반영했습니다.",
        research: {},
        edits: [
          {
            heading: "사내 연계",
            action: "add",
            instruction: "지정 자료의 점포 수를 연결",
            evidence: "none",
          },
        ],
        updateSummary: false,
      }),
      "- 지정 자료에 따르면 점포 수는 4,000개",
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "이 자료를 분석해서 사내 연계에 추가해줘",
        markdown,
        asOf,
        pinned: [
          {
            title: "점포 현황 자료",
            text: "전국 점포 수는 4,000개이다. ".repeat(20),
          },
        ],
      })
    );
    expect(llm.calls[0]).toContain("점포 현황 자료"); // 계획 단계에서 지정 자료를 본다
    expect(llm.calls[1]).toContain("직접 지정한 내부 자료"); // 작성 단계에서 본문을 읽는다
    expect(llm.calls[1]).toContain("전국 점포 수는 4,000개이다");
    const done = events.find((e) => e.type === "done");
    expect(done.evidence.pinned.map((p) => p.title)).toEqual([
      "점포 현황 자료",
    ]);
    expect(parseReport(done.markdown).sections.map((s) => s.heading)).toContain(
      "2. 사내 연계"
    );

    // 다음 턴: 다시 지정하지 않아도 앞서 지정한 자료를 근거로 쓴다
    const llm2 = fakeLLM([
      JSON.stringify({
        reply: "수정했습니다.",
        research: {},
        edits: [
          {
            heading: "사내 연계",
            action: "rewrite",
            instruction: "더 간결하게",
            evidence: "none",
          },
        ],
        updateSummary: false,
      }),
      "- 간결한 사내 연계",
    ]);
    await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm2,
        message: "더 간결하게",
        markdown: done.markdown,
        evidence: done.evidence,
        asOf,
      })
    );
    expect(llm2.calls[1]).toContain("앞서 지정했던 내부 자료");
    expect(llm2.calls[1]).toContain("점포 현황 자료");
  });

  it("keeps the pinned documents even when the turn only answers a question", async () => {
    const llm = fakeLLM([
      JSON.stringify({ reply: "이 자료는 점포 현황입니다.", edits: [] }),
    ]);
    const events = await collect(
      runChatTurn({
        workspace: { slug: "w" },
        LLMConnector: llm,
        message: "이 자료 뭐야?",
        markdown,
        asOf,
        pinned: [{ title: "점포 현황 자료", text: "내용" }],
      })
    );
    const done = events.find((e) => e.type === "done");
    expect(done.unchanged).toBe(true);
    expect(done.evidence.pinned).toHaveLength(1);
  });
});

describe("extractJson", () => {
  const { extractJson } = require("../../../utils/analysisReport/chat");
  it("parses JSON whose values contain a code fence marker", () => {
    const text = JSON.stringify({
      reply: "ok",
      edits: [{ heading: "a", instruction: "그래프(```chart)로 쓸 것" }],
    });
    expect(extractJson(text).edits).toHaveLength(1);
  });
  it("parses JSON wrapped in a code fence", () => {
    expect(extractJson('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});
