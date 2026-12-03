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
