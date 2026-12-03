const JSZip = require("jszip");
const {
  htmlToDocx,
  parseTex,
  sniffImage,
} = require("../../../utils/exporters/htmlToDocx");

// 2x3 픽셀 PNG
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP8z8Dwn4EIwDiqEAAZxwIAH9lG+QAAAABJRU5ErkJggg==";

async function xmlOf(html) {
  const zip = await JSZip.loadAsync(await htmlToDocx({ title: "t", html }));
  return zip.file("word/document.xml").async("string");
}

describe("htmlToDocx", () => {
  it("keeps tables with header cells and merged cells", async () => {
    const xml = await xmlOf(
      `<body><table><thead><tr><th>구분</th><th>값</th></tr></thead>
       <tbody><tr><td>가</td><td>1</td></tr><tr><td colspan="2">합계 3</td></tr></tbody></table></body>`
    );
    expect(xml).toContain("<w:tbl>");
    expect(xml).toContain("구분");
    expect(xml).toContain("합계 3");
    expect(xml).toContain("w:gridSpan");
  });

  it("embeds data-URI images instead of dropping them", async () => {
    const xml = await xmlOf(
      `<body><p>그림</p><img src="data:image/png;base64,${PNG}" alt="차트" /></body>`
    );
    expect(xml).toContain("<w:drawing>");
    expect(xml).not.toContain("[이미지");
  });

  it("leaves a visible marker when an image cannot be converted", async () => {
    const xml = await xmlOf(
      `<body><img src="data:image/svg+xml;utf8,<svg/>" alt="벡터" /></body>`
    );
    expect(xml).toContain("[이미지: 벡터]");
  });

  it("turns data-math into a Word equation", async () => {
    const xml = await xmlOf(
      `<body><p>식: <span data-math="\\frac{a+b}{2} + x^{2} + \\sqrt{y}"></span></p></body>`
    );
    expect(xml).toContain("<m:oMath>");
    expect(xml).toContain("<m:f>");
    expect(xml).toContain("<m:sSup>");
    expect(xml).toContain("<m:rad>");
  });

  it("keeps nested and ordered lists, links and inline styles", async () => {
    const xml = await xmlOf(
      `<body><ul><li>하나<ul><li>중첩</li></ul></li></ul><ol><li>첫째</li><li>둘째</li></ol>
       <p><b>굵게</b> <a href="https://example.com">링크</a></p></body>`
    );
    expect(xml).toContain("중첩");
    expect(xml).toContain("둘째");
    expect(xml).toContain("<w:b/>");
    expect(xml).toContain("<w:hyperlink");
  });

  it("skips scripts, styles and the toolbar", async () => {
    const xml = await xmlOf(
      `<head><style>.a{}</style></head><body><div class="toolbar">편집하기</div><script>alert(1)</script><h2>제목</h2></body>`
    );
    expect(xml).toContain("제목");
    expect(xml).not.toContain("편집하기");
    expect(xml).not.toContain("alert");
  });

  it("rejects empty documents", async () => {
    await expect(htmlToDocx({ html: "<body></body>" })).rejects.toThrow();
  });
});

describe("helpers", () => {
  it("reads png size", () => {
    expect(sniffImage(Buffer.from(PNG, "base64"))).toMatchObject({
      type: "png",
      width: 2,
      height: 3,
    });
  });
  it("parses sub/superscripts", () => {
    expect(parseTex("x_1^2").some((n) => n.t === "sup" || n.t === "sub")).toBe(
      true
    );
  });
});
