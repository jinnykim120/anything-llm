const { assignIds, tagsIn } = require("../../../utils/analysisReport/refs");
const { collectWide } = require("../../../utils/analysisReport/wide");

describe("assignIds", () => {
  it("numbers evidence once and keeps refs for older tags", () => {
    const first = assignIds({
      news: [{ title: "기사", source: "매체", link: "http://a" }],
      internal: [{ title: "지속가능경영보고서", text: "x" }],
    });
    expect(first.news[0].id).toBe("N1");
    expect(first.internal[0].id).toBe("I2");
    expect(first.refs.I2.side).toBe("자사");
    expect(first.refs.N1.side).toBe("제3자");
    // 다시 돌려도 번호가 바뀌지 않고, 목록에서 빠져도 refs 는 남는다
    const second = assignIds({ ...first, news: [] });
    expect(second.refs.N1.title).toBe("기사");
    const third = assignIds({
      ...second,
      news: [{ title: "새 기사" }],
    });
    expect(third.news[0].id).toBe("N3");
  });

  it("finds tags in text", () => {
    expect(tagsIn("가 [N1][O2] 나 [P3]")).toEqual(["N1", "O2", "P3"]);
  });
});

describe("collectWide", () => {
  it("returns an empty list when nothing is requested", async () => {
    expect(await collectWide({ web: [], global: [] })).toEqual([]);
  });
});
