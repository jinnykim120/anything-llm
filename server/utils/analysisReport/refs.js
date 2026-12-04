// [분석보고서] 출처 번호 — 근거 하나하나에 바뀌지 않는 번호를 붙여, 보고서 본문이 [N3]·[O1] 같은 태그로
// 출처를 가리키게 한다. 화면은 이 태그를 작은 표시로 바꿔 마우스를 올리면 출처(제목·기관·날짜·주소)를
// 보여 주고, 내려받는 파일에서는 지운다.
//
//   N 기사 · O 공식 자료(기관·KOSIS) · I 사내 자료 · W 웹(위키·논문·구글뉴스) · P 지정/올린 자료·계산
// 근거 목록은 개수 제한 때문에 오래된 것이 밀려나지만, refs(번호 → 출처 정보)는 지우지 않아
// 이전에 쓴 문장의 태그가 계속 풀린다.
const PREFIX = {
  news: "N",
  official: "O",
  internal: "I",
  web: "W",
  pinned: "P",
};

const describe = {
  news: (n) => ({
    t: "기사",
    side: "제3자",
    title: n.title || "",
    org: n.source || "",
    date: n.date || "",
    link: n.link || "",
  }),
  official: (o) => ({
    t: "공식 자료",
    side: "제3자",
    title: o.title || "",
    org: o.agency || "",
    date: o.date || "",
    link: o.link || "",
  }),
  internal: (p) => ({
    t: "사내 자료",
    side: "자사",
    title: p.title || "사내 자료",
    org: "",
    date: "",
    link: "",
  }),
  web: (w) => ({
    t: w.kind || "웹 자료",
    side: "제3자",
    title: w.title || "",
    org: w.source || "",
    date: w.date || "",
    link: w.link || "",
  }),
  pinned: (p) => ({
    t: p.kind === "calc" ? "통계 계산" : "지정·올린 자료",
    title: p.title || "",
    org: "",
    date: "",
    link: "",
  }),
};

/**
 * 번호가 없는 근거에 번호를 붙이고 refs 를 채운다 (이미 번호가 있으면 그대로 둔다).
 * @param {object} evidence
 * @returns {object} 같은 evidence 에 id·refs·seq 가 더해진 새 객체
 */
function assignIds(evidence = {}) {
  let seq = Number(evidence.seq) || 0;
  const refs = { ...(evidence.refs || {}) };
  const out = { ...evidence };
  for (const kind of Object.keys(PREFIX)) {
    out[kind] = (Array.isArray(evidence[kind]) ? evidence[kind] : []).map(
      (item) => {
        if (item.id) {
          if (!refs[item.id]) refs[item.id] = describe[kind](item);
          return item;
        }
        seq += 1;
        const id = `${PREFIX[kind]}${seq}`;
        refs[id] = describe[kind](item);
        return { ...item, id };
      }
    );
  }
  return { ...out, refs, seq };
}

/** 근거 번호 태그 모양 ([N3] [O12] …). */
const TAG_RE = /\[([NOIWP]\d{1,4})\]/g;

/** 본문에서 쓰인 태그 번호들. */
function tagsIn(text = "") {
  return [...new Set([...String(text).matchAll(TAG_RE)].map((m) => m[1]))];
}

module.exports = { PREFIX, assignIds, tagsIn, TAG_RE };
