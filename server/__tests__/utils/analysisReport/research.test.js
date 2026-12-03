const {
  parseNewsRss,
  unwrapBingLink,
  htmlToText,
} = require("../../../utils/analysisReport/research");

describe("analysisReport research", () => {
  it("reads news items and unwraps Bing redirect links", () => {
    const xml = `<rss><channel>
      <item><title>장애인 &quot;접근권&quot; 소송</title>
        <link>https://www.bing.com/news/apiclick.aspx?ref=x&amp;url=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;c=1</link>
        <pubDate>Tue, 01 Dec 2026 09:00:00 GMT</pubDate><News:Source>연합</News:Source></item>
      <item><title></title><link>https://x.test</link></item>
    </channel></rss>`;
    const items = parseNewsRss(xml);
    expect(items).toEqual([
      {
        title: '장애인 "접근권" 소송',
        link: "https://example.com/a?b=1",
        date: "2026-12-01",
        source: "연합",
      },
    ]);
  });

  it("keeps ordinary links as they are", () => {
    expect(unwrapBingLink("https://news.example.com/x")).toBe(
      "https://news.example.com/x"
    );
  });

  it("extracts article text without scripts, menus or tags", () => {
    const text = htmlToText(
      "<html><script>x()</script><nav>메뉴</nav><h1>제목&amp;A</h1><p>첫 문단입니다.</p><p>둘째&nbsp;줄</p></html>"
    );
    expect(text).toBe("제목&A\n첫 문단입니다.\n둘째 줄");
  });
});
