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

jest.mock("../../../utils/prisma", () => ({}));
const {
  normalizeUploadedDocs,
  pinnedNotices,
} = require("../../../utils/analysisReport/pinned");

describe("directly uploaded documents", () => {
  it("keeps title and text, drops empty files, caps the count and length", () => {
    const docs = normalizeUploadedDocs([
      { title: "표.xlsx", text: "내용".repeat(40000) },
      { title: "빈 파일", text: "   " },
      ...Array.from({ length: 8 }, (_, i) => ({
        title: `문서${i}`,
        text: "본문",
      })),
    ]);
    expect(docs).toHaveLength(5);
    expect(docs[0].text.length).toBe(60000);
    expect(docs.some((d) => d.title === "빈 파일")).toBe(false);
    expect(normalizeUploadedDocs(undefined)).toEqual([]);
  });

  it("tells the user the upload was read but not archived", () => {
    const notes = pinnedNotices({ docs: [], requested: 0, lockedCount: 0 }, [
      { title: "a", text: "b" },
    ]);
    expect(notes).toHaveLength(1);
    expect(notes[0].message).toContain("아카이브에는 저장하지 않음");
  });
});
