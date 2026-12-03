const { writingStyleBlock } = require("../../../utils/prompts/writingStyle");

describe("writingStyleBlock", () => {
  it("always carries the no-modifier, drop-subject and no-translationese rules", () => {
    const text = writingStyleBlock({ visuals: false });
    expect(text).toContain("수식어를 쓰지 않는다");
    expect(text).toContain("주어는 쓰지 않는다");
    expect(text).toContain("번역투를 쓰지 않는다");
    expect(text).not.toContain("눈에 먼저 들어오게");
  });

  it("adds table-first rules, and chart rules only where charts can be drawn", () => {
    const plain = writingStyleBlock();
    expect(plain).toContain("표로 먼저 보여 준다");
    expect(plain).not.toContain("```chart");
    const withCharts = writingStyleBlock({ charts: true });
    expect(withCharts).toContain("```chart");
    expect(withCharts).toContain('"type":"bar"');
  });
});
