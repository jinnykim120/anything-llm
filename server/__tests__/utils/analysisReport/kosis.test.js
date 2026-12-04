// 실제 서버의 API 저장본이 테스트에 섞이지 않게 임시 폴더를 쓴다.
process.env.NEXUS_API_CACHE = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "nx-api-cache-")
);
const mockBuffer = jest.fn();
jest.mock("../../../utils/analysisReport/http", () => ({
  fetchBuffer: mockBuffer,
}));
jest.mock("../../../utils/analysisReport/research", () => ({
  fetchText: jest.fn(),
  htmlToText: (s) => s,
}));

const reply = (obj) => ({
  buffer: Buffer.from(JSON.stringify(obj), "utf8"),
  contentType: "application/json",
});

describe("KOSIS", () => {
  beforeEach(() => {
    process.env.KOSIS_API_KEY = "test-key=";
    mockBuffer.mockReset();
  });
  afterEach(() => {
    delete process.env.KOSIS_API_KEY;
  });

  it("does nothing without an API key", async () => {
    delete process.env.KOSIS_API_KEY;
    const {
      collectKosis,
      hasKosisKey,
    } = require("../../../utils/analysisReport/kosis");
    expect(hasKosisKey()).toBe(false);
    expect(await collectKosis("고용동향")).toEqual([]);
    expect(mockBuffer).not.toHaveBeenCalled();
  });

  it("treats 'no data' (err 30) as empty and other errors as failures", () => {
    const { unwrap } = require("../../../utils/analysisReport/kosis");
    expect(unwrap({ err: "30", errMsg: "없음" })).toEqual([]);
    expect(() => unwrap({ err: "10", errMsg: "유효하지않은 인증KEY" })).toThrow(
      /KOSIS 오류 10/
    );
    expect(unwrap([{ a: 1 }])).toEqual([{ a: 1 }]);
  });

  it("puts overall rows first and keeps each series in period order", () => {
    const { rowsToText } = require("../../../utils/analysisReport/kosis");
    const text = rowsToText([
      {
        PRD_DE: "2025",
        ITM_ID: "T",
        ITM_NM: "사업체수",
        C1_NM: "강원",
        DT: "5",
        UNIT_NM: "개",
      },
      {
        PRD_DE: "2025",
        ITM_ID: "T",
        ITM_NM: "사업체수",
        C1_NM: "전국",
        DT: "300",
        UNIT_NM: "개",
      },
      {
        PRD_DE: "2024",
        ITM_ID: "T",
        ITM_NM: "사업체수",
        C1_NM: "전국",
        DT: "290",
        UNIT_NM: "개",
      },
    ]);
    const lines = text.split("\n");
    expect(lines[1]).toBe("2024 | 사업체수 | 전국 | 290 (개)");
    expect(lines[2]).toBe("2025 | 사업체수 | 전국 | 300 (개)");
    expect(lines[3]).toContain("강원");
  });

  it("finds a relevant table, reads its period/levels meta and fetches recent values", async () => {
    const calls = [];
    mockBuffer.mockImplementation(async (url) => {
      calls.push(url);
      if (url.includes("statisticsSearch"))
        return reply([
          {
            ORG_ID: "999",
            ORG_NM: "어떤협회",
            TBL_ID: "X1",
            TBL_NM: "쌀가공식품 판매처",
            STAT_NM: "협회조사",
            MT_ATITLE: "식품",
          },
          {
            ORG_ID: "101",
            ORG_NM: "국가데이터처",
            TBL_ID: "DT_EMP",
            TBL_NM: "취업자수",
            STAT_NM: "경제활동인구조사",
            MT_ATITLE: "고용 > 취업자",
            CONTENTS: "월별 취업자",
          },
        ]);
      if (url.includes("type=PRD"))
        return reply([{ PRD_SE: "월" }, { PRD_SE: "년" }]);
      if (url.includes("type=ITM"))
        return reply([
          { OBJ_ID: "ITEM", ITM_ID: "T" },
          { OBJ_ID: "C", ITM_ID: "0" },
          { OBJ_ID: "I", ITM_ID: "1" },
        ]);
      if (url.includes("statisticsParameterData"))
        return reply([
          {
            PRD_DE: "202609",
            ITM_ID: "T",
            ITM_NM: "취업자",
            C1_NM: "전국",
            DT: "29000",
            UNIT_NM: "천명",
          },
          {
            PRD_DE: "202610",
            ITM_ID: "T",
            ITM_NM: "취업자",
            C1_NM: "전국",
            DT: "29179",
            UNIT_NM: "천명",
          },
        ]);
      throw new Error("unexpected " + url);
    });
    const { collectKosis } = require("../../../utils/analysisReport/kosis");
    const out = await collectKosis("취업자 수 추세", { tables: 2 });
    expect(out).toHaveLength(1); // 이름만 비슷한 협회 표는 걸러진다
    expect(out[0].agency).toContain("국가데이터처");
    expect(out[0].date).toBe("202610");
    expect(out[0].attachments[0].text).toContain(
      "202610 | 취업자 | 전국 | 29179 (천명)"
    );
    const dataUrl = calls.find((u) => u.includes("statisticsParameterData"));
    expect(dataUrl).toContain("prdSe=M");
    expect(dataUrl).toContain("objL1=ALL");
    expect(dataUrl).toContain("objL2=ALL");
    expect(dataUrl).not.toContain("objL3");
    expect(dataUrl).toContain("apiKey=test-key%3D"); // 키의 = 는 인코딩해서 보낸다
  });

  it("retries with fewer periods when KOSIS says the table is too large", async () => {
    let dataCalls = 0;
    mockBuffer.mockImplementation(async (url) => {
      if (url.includes("statisticsSearch"))
        return reply([
          {
            ORG_ID: "101",
            ORG_NM: "국가데이터처",
            TBL_ID: "BIG",
            TBL_NM: "물가지수",
            STAT_NM: "물가",
            MT_ATITLE: "물가",
          },
        ]);
      if (url.includes("type=PRD")) return reply([{ PRD_SE: "월" }]);
      if (url.includes("type=ITM")) return reply([{ OBJ_ID: "ITEM" }]);
      dataCalls += 1;
      if (dataCalls < 3)
        return reply({ err: "31", errMsg: "조회 결과 40,000셀 초과" });
      expect(url).toContain("newEstPrdCnt=2");
      return reply([
        { PRD_DE: "202611", ITM_ID: "T", ITM_NM: "지수", DT: "120" },
      ]);
    });
    const { collectKosis } = require("../../../utils/analysisReport/kosis");
    const out = await collectKosis("물가지수", { tables: 1 });
    expect(dataCalls).toBe(3);
    expect(out[0].attachments[0].text).toContain("202611");
  });
});
