const { scrubInternalIds } = require("../../../utils/analysisReport");

describe("scrubInternalIds", () => {
  it("removes file paths, document ids and hashes but keeps numbers", () => {
    const out = scrubInternalIds(
      "근거는 custom-documents/GS25-.docx-4f49f2a2-c332-49dc-8440-60c96edf925c.json 와 해시 33ead3c4831d703c62729d9c5b3c9fbdb676cbf49e711febfc7238781532890f 입니다. 2022년 판결, 금액 2,000만원, 점포 4,000개."
    );
    expect(out).not.toMatch(/custom-documents|\.json|[0-9a-f]{32}/);
    expect(out).toContain("2,000만원");
    expect(out).toContain("4,000개");
  });
});

const { demoteHeadings } = require("../../../utils/analysisReport");

describe("demoteHeadings", () => {
  it("turns # and ## lines into ### so a section body never splits into new sections", () => {
    expect(demoteHeadings("## 시간 흐름\n본문\n# 또 다른\n### 이미 낮음")).toBe(
      "### 시간 흐름\n본문\n### 또 다른\n### 이미 낮음"
    );
  });

  it("leaves lines inside code fences alone (chart JSON, code)", () => {
    const text = '```chart\n{"a":1}\n```\n## 제목\n```\n## 코드 안\n```';
    expect(demoteHeadings(text)).toBe(
      '```chart\n{"a":1}\n```\n### 제목\n```\n## 코드 안\n```'
    );
  });
});
