// [분석보고서 tool] 외부 조사 → 사내 연계 → 보고서 생성 흐름.
// 단계마다 진행 상황을 흘려보내고(SSE), 절 하나씩 LLM 을 부른다 — 한 번에 쓰면
// 시간이 길어져 제한 시간에 걸리기 쉽다. 근거가 없는 항목은 "미확인"으로 둔다.
const { collectNews } = require("./research");
const { writingStyleBlock } = require("../prompts/writingStyle");
const { collectInternal } = require("./internal");

const SYSTEM_PROMPT = [
  "당신은 사내 의사결정 보고서를 쓰는 분석가입니다.",
  "- 사실은 [근거 자료]에 있는 내용만 씁니다. 근거에 없는 수치·날짜·법 조문·금액은 쓰지 말고 '미확인'이라고 씁니다.",
  "- 사실과 추정을 구분합니다. 추정에는 '(추정)'을 붙이고, 계산에는 가정과 계산식을 함께 씁니다.",
  "- 출처는 근거 자료 맨 앞의 번호([N3] 기사, [O1] 공식 자료, [I2] 사내 자료, [W4] 웹·논문·위키, [P1] 지정·올린 자료·계산)를 문장 끝, 표의 행 끝, 그래프 해석 끝에 그대로 붙여 표시합니다. 한 문장에 근거가 둘이면 [N3][O1]처럼 이어 씁니다. 근거 자료에 있는 번호만 쓰고, 번호 없는 사실은 쓰지 않습니다(계산·추정은 '(추정)'). 매체명·기관명·날짜를 출처 표시로 괄호에 반복하지 않습니다(사건이 일어난 날짜는 본문에 씁니다). 파일 경로·문서 ID·내부 식별자는 쓰지 않습니다.",
  "- [관점 균형] 근거 번호 옆에 '(자사 작성)', '(자사 작성·홍보성)'이 붙은 자료는 자사가 자신을 평가한 글입니다. 그 안의 평가·성과·원인 서술('우수', '선도', '노력', '성공')은 사실이 아니라 '자사 주장'으로 다루고, 수치·일정·제도 같은 확인 가능한 사실만 가져옵니다. 자사 평가를 그대로 옮겨 쓰지 않습니다.",
  "- 당사에 유리한 결론으로 기울지 않습니다. (제3자·언론), (제3자·공식) 근거 중 당사에 불리하거나 비판적인 내용(소송·제재·논란·격차·미이행·피해)이 있으면 유리한 내용과 같은 비중으로 씁니다. 불리한 근거가 없으면 '외부 비판 근거는 찾지 못함'이라고 밝히고, 자사 자료만으로 문제가 없다고 단정하지 않습니다.",
  "- 근거가 모자란 항목을 '자료 없음'·'미확인'으로 끝내지 않습니다. 근거 자료에 있는 대체 지표, 비슷한 기간·업종·사례, 가진 값으로 가능한 계산(합계·비율·증감)으로 분석을 완성하고, 무엇이 빠졌고 그래서 결론이 어디까지 유효한지를 표 아래 한 줄로만 밝힙니다. 근거에 없는 수치를 만들어 채우지는 않습니다.",
  "- 추천은 하지 않고 판단에 필요한 요지와 근거 숫자만 씁니다.",
  "- 제목(#)과 머리말은 쓰지 말고, 요청된 절의 본문 마크다운만 출력합니다.",
  "",
  writingStyleBlock({ charts: true }),
].join("\n");

function newsEvidence(news) {
  if (!news.length)
    return "(외부 뉴스 검색 결과 없음 — 외부 사실은 모두 '미확인')";
  return news
    .map((n, i) => {
      const head = `[외부 ${i + 1}] ${n.date || "날짜 미상"} · ${n.source || "매체 미상"} · ${n.title}`;
      return n.body
        ? `${head}\n${n.body}`
        : `${head}\n(원문을 읽지 못함 — 제목 수준의 정보만 사용)`;
    })
    .join("\n\n");
}

function internalEvidence(internal) {
  if (!internal.passages.length)
    return "(사내 아카이브에서 관련 대목을 찾지 못함 — 사내 수치는 '미확인')";
  return internal.passages
    .map((p, i) => `[사내 ${i + 1}]\n${p.text}`)
    .join("\n\n");
}

const SECTIONS = {
  background: {
    heading: "1. 이슈 배경",
    instruction: [
      "이슈의 시간 흐름을 표로 쓰세요: | 날짜 | 매체 | 핵심 사실 |. 수치가 시점별로 이어지면 그래프(```chart)도 함께 쓰세요.",
      "그 아래에 핵심 사실(수치·일정·주체·요구사항)을 항목으로 정리하세요.",
      "같은 사실이 매체마다 다르면 둘 다 적고 차이를 명시하세요.",
      "원문을 읽지 못한 기사는 '미확인'으로 표시하세요.",
    ].join("\n"),
    evidence: "news",
  },
  law: {
    heading: "2. 법령·제도·판례",
    instruction: [
      "근거 기사에 나온 법령·제도·판례만 다루세요.",
      "법령마다 공포일·시행일·법률 번호는 근거가 있을 때만 쓰고, 없으면 '미확인'으로 쓰세요.",
      "조문 본문은 자동으로 확인하지 못했으므로 '조문 확인 필요'로 두고 법무 확인 항목으로 넘기세요.",
      "과태료·벌금·과징금 금액은 근거에 있을 때만 쓰세요.",
      "타사 사례는 근거에 있는 1~3건만 '참고 예시'로 쓰고, 사례 금액은 출처 기준으로만 쓰세요.",
    ].join("\n"),
    evidence: "news",
  },
  internal: {
    heading: "3. 사내 연계",
    instruction: [
      "사내 근거에서 이슈와 관련된 대목만 요약하세요.",
      "사내 수치는 1~2개 이상 쓰고, 연도·기준 시점을 함께 쓰세요.",
      "사내 수치와 외부 수치가 다르면 직접 비교하지 말고 기준 차이를 적으세요.",
      "근거가 없으면 '사내 관련 자료 미확인'이라고만 쓰세요.",
    ].join("\n"),
    evidence: "internal",
  },
  risk: {
    heading: "4. 당사 관계성과 리스크",
    instruction: [
      "이슈가 당사 사업·점포·가맹과 이어지는 경로를 '규제 → 점포 시설 → 가맹 비용'처럼 경로 단위로 쓰세요.",
      "리스크는 표로 정리하세요: | 계기 | 메커니즘 | 가능성 | 영향 |. 가능성·영향 등급은 판단이라고 명시하세요.",
      "비금전 리스크(국감, 언론, 평판, 자료 신뢰성)는 따로 표로 정리하세요.",
      "금액 계산이 필요하면 가정과 계산식을 함께 쓰고, 법원·기관 판단이 아님을 명시하세요.",
    ].join("\n"),
    evidence: "both",
  },
  options: {
    heading: "5. 선택지 비교",
    instruction: [
      "선택지는 최소 3개(예: 전면 실행 / 단계 실행 / 현행 유지)로 만드세요.",
      "표: | 선택지 | 직접 비용 | 노출 리스크 | 실행 난이도 | 주요 리스크 |. 같은 기준으로 채우고 근거 숫자를 쓰세요. 선택지별 비용이 숫자로 있으면 막대그래프(```chart)로 비교하세요.",
      "추천하지 말고 판단 요지만 쓰세요.",
    ].join("\n"),
    evidence: "both",
  },
  checklist: {
    heading: "6. 검토 체크",
    instruction: [
      "보고 전 확인 목록을 체크박스 형식(- [ ])으로 쓰세요.",
      "포함: 가정치, 미확인 조문, 기설치 현황 최신 배정, 법무 확인 항목, 숫자 일관성(점포 수·금액·기준 연도).",
      "앞선 절에서 쓴 미확인 항목을 빠짐없이 옮기세요.",
    ].join("\n"),
    evidence: "none",
  },
};

const SUMMARY_INSTRUCTION = [
  "맨 앞에 붙을 요약을 씁니다. 아래 형식의 두 열 비교표 하나만 쓰세요:",
  "| 구분 | 실행 시 | 미실행 시 |",
  "빈칸을 두지 말고, 금액을 모르면 '미확인'이라고 쓰세요.",
  "행은 비용·리스크·시간·사내 영향 등 4~6개로 하고, 아래 본문에서 확인된 숫자만 쓰세요.",
  "표 아래에 판단 요지 2~3문장만 덧붙이세요.",
].join("\n");

function userPrompt({ topic, asOf, section, evidenceText, priorText }) {
  return [
    `[이슈] ${topic}`,
    `[기준 날짜] ${asOf}`,
    "",
    `[작성할 절] ${section.heading}`,
    section.instruction,
    "",
    priorText ? `[앞 절까지의 본문 — 숫자 일관성 확인용]\n${priorText}\n` : "",
    evidenceText ? `[근거 자료]\n${evidenceText}` : "",
  ]
    .filter((line) => line !== undefined)
    .join("\n");
}

/**
 * 절 본문 안의 '#'/'##' 소제목을 '###' 로 낮춘다. 본문에 '##' 가 있으면 다음 대화에서 문서를
 * 읽을 때 새 절로 잘못 나뉜다. 코드 블록(```) 안의 줄은 건드리지 않는다.
 */
function demoteHeadings(text = "") {
  let inFence = false;
  return String(text)
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) inFence = !inFence;
      if (inFence) return line;
      const m = line.match(/^#{1,2}\s+(.*)$/);
      return m ? `### ${m[1]}` : line;
    })
    .join("\n");
}

/** 모델이 근거 자료에서 따라 쓸 수 있는 파일 경로·문서 ID·해시를 보고서에서 지운다. */
function scrubInternalIds(text = "") {
  return String(text)
    .replace(
      /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
      ""
    )
    .replace(/\b[0-9a-f]{32,64}\b/gi, "")
    .replace(
      /(?:[\w.\-가-힣]+\/)+[\w.\-가-힣]+\.(?:json|docx?|xlsx?|pptx?|pdf|hwpx?|md|txt)\b/gi,
      ""
    )
    .replace(/[ \t]+([,.)])/g, "$1")
    .replace(/[ \t]{2,}/g, " ");
}

async function ask(LLMConnector, user, system = SYSTEM_PROMPT) {
  const { textResponse } = await LLMConnector.getChatCompletion(
    [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
    { temperature: 0.2 }
  );
  const text = String(textResponse || "").trim();
  if (!text) throw new Error("LLM 응답이 비어 있습니다.");
  // 모델이 절 제목을 한 번 더 붙이는 경우가 많아, 맨 앞의 제목 줄은 떼어 낸다.
  return demoteHeadings(
    scrubInternalIds(text.replace(/^(#{1,2}\s.*\n+)+/, ""))
  ).trim();
}

/**
 * @returns {AsyncGenerator<object>} progress / section / done 이벤트
 */
async function* runAnalysisReport({
  workspace,
  LLMConnector,
  topic,
  asOf,
  keywords = [],
}) {
  const cleanTopic = String(topic || "").trim();
  if (!cleanTopic) throw new Error("이슈를 한두 문장으로 입력해 주세요.");

  yield {
    type: "progress",
    step: "news",
    message: "외부 뉴스를 검색하고 기사 원문을 읽는 중…",
  };
  // 이슈 그대로 + 이슈의 앞 두 단어에 키워드를 붙인 변형 + 쟁점어(소송·판결·과태료)로 넓혀 찾는다.
  const lead = cleanTopic.split(/\s+/).slice(0, 2).join(" ");
  const cleanKeywords = keywords.map((k) => String(k).trim()).filter(Boolean);
  const newsQueries = [
    cleanTopic,
    ...cleanKeywords.slice(0, 3).map((k) => `${lead} ${k}`),
    `${lead} 판결 과태료`,
  ];
  const news = await collectNews(newsQueries, { maxItems: 10, readCount: 7 });
  const readCount = news.filter((n) => n.body).length;
  yield {
    type: "progress",
    step: "news_done",
    message: `뉴스 ${news.length}건 찾음, 원문 ${readCount}건 읽음`,
  };

  yield {
    type: "progress",
    step: "internal",
    message: "사내 아카이브에서 일반(general) 자료를 찾는 중…",
  };
  const queries = [
    cleanTopic,
    ...keywords.map((k) => String(k).trim()).filter(Boolean),
  ].slice(0, 4);
  const internal = await collectInternal({ workspace, LLMConnector, queries });
  yield {
    type: "progress",
    step: "internal_done",
    message: `사내 대목 ${internal.passages.length}건 (일반 문서 ${internal.docCount}건 대상)`,
  };

  const evidence = {
    news: newsEvidence(news),
    internal: internalEvidence(internal),
    both: "",
  };
  evidence.both = `${evidence.news}\n\n${evidence.internal}`;
  const written = {};
  const order = [
    "background",
    "law",
    "internal",
    "risk",
    "options",
    "checklist",
  ];
  for (const key of order) {
    const section = SECTIONS[key];
    yield {
      type: "progress",
      step: key,
      message: `${section.heading} 작성 중…`,
    };
    const prior = order
      .slice(0, order.indexOf(key))
      .filter((k) => written[k])
      .map((k) => `## ${SECTIONS[k].heading}\n${written[k].slice(0, 1200)}`)
      .join("\n\n");
    written[key] = await ask(
      LLMConnector,
      userPrompt({
        topic: cleanTopic,
        asOf,
        section,
        evidenceText:
          section.evidence === "none" ? "" : evidence[section.evidence],
        priorText: key === "checklist" ? prior : "",
      })
    );
    yield {
      type: "section",
      key,
      heading: section.heading,
      body: written[key],
    };
  }

  yield { type: "progress", step: "summary", message: "요약 비교표 작성 중…" };
  const summaryBase = order
    .map((k) => `## ${SECTIONS[k].heading}\n${written[k].slice(0, 1500)}`)
    .join("\n\n");
  const summary = await ask(
    LLMConnector,
    userPrompt({
      topic: cleanTopic,
      asOf,
      section: {
        heading: "요약",
        instruction: SUMMARY_INSTRUCTION,
        evidence: "none",
      },
      priorText: summaryBase,
    })
  );

  const title = `${cleanTopic} 분석 보고서`;
  const markdown = [
    `# ${title}`,
    "",
    `> 내부 분석 자료 · 법무 검토 전 · 외부 공유 금지 · 기준 날짜 ${asOf}`,
    "",
    "## 요약",
    summary,
    "",
    ...order.flatMap((k) => [`## ${SECTIONS[k].heading}`, written[k], ""]),
  ].join("\n");

  yield {
    type: "done",
    title,
    markdown,
    stats: {
      news: news.length,
      newsRead: readCount,
      internal: internal.passages.length,
    },
    unread: news.filter((n) => !n.body).map((n) => n.title),
  };
}

module.exports = {
  runAnalysisReport,
  SECTIONS,
  SYSTEM_PROMPT,
  scrubInternalIds,
  demoteHeadings,
};
