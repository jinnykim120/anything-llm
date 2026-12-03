const {
  parseBoardRows,
  tokens,
  unwrapHref,
} = require("../../../utils/analysisReport/agencyBoards");
const {
  parseDdgLite,
  findAttachments,
  guessDate,
  inDomains,
} = require("../../../utils/analysisReport/official");

describe("agency boards", () => {
  const html = `
    <table><tr><td>1</td><td><a href="/www/view.do?id=1">㈜농협유통의 대규모유통업법 위반행위 제재</a></td><td>2026-12-01</td></tr>
    <tr><td>2</td><td><a href="/www/view.do?id=2">가맹 생태계 체질개선 방안 대토론회 개최</a></td><td>2026.11.30</td></tr></table>
    <ul><li><a class="board_link" href="javascript:addSearchParam('/board.es?act=view&list_no=7');">2026년 10월 고용동향</a><span>2026-11-11</span></li></ul>
    <li><a href="/www/view.do?id=1">㈜농협유통의 대규모유통업법 위반행위 제재</a> 2026-12-01</li>`;

  it("reads table rows and list items, unwraps javascript links and drops duplicates", () => {
    const rows = parseBoardRows(html, "https://www.ftc.go.kr/www/list.do");
    expect(rows.map((r) => r.title)).toEqual([
      "㈜농협유통의 대규모유통업법 위반행위 제재",
      "가맹 생태계 체질개선 방안 대토론회 개최",
      "2026년 10월 고용동향",
    ]);
    expect(rows[0].link).toBe("https://www.ftc.go.kr/www/view.do?id=1");
    expect(rows[1].date).toBe("2026-11-30");
    expect(rows[2].link).toBe(
      "https://www.ftc.go.kr/board.es?act=view&list_no=7"
    );
  });

  it("builds comparison words without stopwords and unwraps javascript hrefs", () => {
    expect(tokens("개인정보 유출 과징금 관련 현황")).toEqual([
      "개인정보",
      "유출",
      "과징금",
    ]);
    expect(unwrapHref("javascript:go('/a/b?c=1');")).toBe("/a/b?c=1");
    expect(unwrapHref("/plain")).toBe("/plain");
  });
});

describe("official source helpers", () => {
  it("decodes DuckDuckGo lite results and keeps only agency domains", () => {
    const lite = `<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.pipc.go.kr%2Fx%3Fid%3D1&amp;rut=abc" class='result-link'>개인정보 과징금 의결</a>
      </td></tr><tr><td class='result-snippet'>요약 문장</td></tr>
      <a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fblog.naver.com%2Fz" class='result-link'>블로그 글</a>`;
    const rows = parseDdgLite(lite);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      title: "개인정보 과징금 의결",
      link: "https://www.pipc.go.kr/x?id=1",
    });
    expect(rows.filter((r) => inDomains(r.link, ["pipc.go.kr"]))).toHaveLength(
      1
    );
  });

  it("finds attachment links by extension, spreadsheets first", () => {
    const atts = findAttachments(
      `<a href="/f/doc.pdf">설명서</a><a href="/f/data.xlsx?x=1">통계표</a><a href="/other">일반</a>`,
      "https://kostat.go.kr/board.es"
    );
    expect(atts.map((a) => a.ext)).toEqual(["xlsx", "pdf"]);
    expect(atts[0].url).toBe("https://kostat.go.kr/f/data.xlsx?x=1");
  });

  it("guesses a publication date from the page head", () => {
    expect(guessDate("보도자료 등록일 2026. 11. 3 담당부서")).toBe(
      "2026-11-03"
    );
    expect(guessDate("날짜 없음")).toBe("");
  });
});
