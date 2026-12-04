// [분석보고서] 통계 분석 단계 — 넥서스의 통계 모듈(endpoints/statsAnalysis.js 의 runStatsPipeline)을
// 대화 한 턴 안에서 쓴다. 숫자를 만드는 것은 파이썬 계산뿐이고, 모델은 값을 근거에서 "그대로" 뽑고
// 계산 결과를 서술만 한다. 값이 부족하면 지어내지 않고 무엇이 필요한지 알려 준다.
//
// 진행 방식(사용자 선택):
//   - 질문에 통계 계산이 필요해 보이면 먼저 "함께 진행할까요?"를 묻는다 (엔진이 choice 이벤트를 보낸다).
//   - 자동: 모델이 알맞은 분석 방법을 고르고 필요한 값을 모은 근거에서 찾는다.
//   - 직접 선택: 사용자가 방법을 고르고, 원하면 값·조건을 직접 적는다.
const { METHOD_SCHEMAS } = require("../stats/methodSchemas");

const STATS_HEADING = "통계 분석";

/** 선택 창에 보여 줄 분석 방법 목록. */
function methodList() {
  return Object.entries(METHOD_SCHEMAS).map(([key, v]) => ({
    key,
    label: v.label,
  }));
}

/** 계획의 stats 항목을 정리한다. 필요 없으면 null. */
function normalizeStatsPlan(raw) {
  if (!raw || raw.needed !== true) return null;
  const suggested = METHOD_SCHEMAS[raw.suggestedMethod]
    ? raw.suggestedMethod
    : null;
  return {
    needed: true,
    task: String(raw.task || "").trim(),
    reason: String(raw.reason || "").trim(),
    suggestedMethod: suggested,
  };
}

/** 시점 라벨 뒤에 이어질 예측 라벨. 연도·연월은 숫자로 이어 가고, 아니면 "예측1…". */
function nextLabels(last, count) {
  const out = [];
  const year = /^(\d{4})$/.exec(last || "");
  const ym = /^(\d{4})[-./](\d{1,2})$/.exec(last || "");
  for (let i = 1; i <= count; i++) {
    if (year) out.push(String(Number(year[1]) + i));
    else if (ym) {
      const total = Number(ym[1]) * 12 + (Number(ym[2]) - 1) + i;
      out.push(
        `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`
      );
    } else out.push(`예측${i}`);
  }
  return out;
}

/** 시계열 결과를 선 그래프 코드 블록으로. 시계열이 아니면 빈 문자열. */
function statsChartBlock(outcome) {
  if (outcome?.method !== "time_series") return "";
  const series = outcome.input?.data?.series;
  const forecast = outcome.result?.forecast;
  if (!Array.isArray(series) || series.length < 2) return "";
  const actual = series.map((p) => Number(p.value));
  if (actual.some((v) => !Number.isFinite(v))) return "";
  const labels = series.map((p) => String(p.period));
  const preds = Array.isArray(forecast)
    ? forecast.map(Number).filter(Number.isFinite)
    : [];
  const futureLabels = nextLabels(labels[labels.length - 1], preds.length).map(
    (l) => `${l}(예측)`
  );
  const spec = {
    type: "line",
    title: `${outcome.methodLabel}: 실적과 예측값(뒤 ${preds.length}개는 예측)`,
    unit: "",
    labels: [...labels, ...futureLabels],
    series: [
      {
        name: "실적·예측",
        values: [...actual, ...preds.map((v) => Math.round(v * 100) / 100)],
      },
    ],
  };
  return "```chart\n" + JSON.stringify(spec) + "\n```";
}

/** 분석에 쓴 값을 표로 (시계열만 — 다른 방법은 값이 너무 많아 서술에 맡긴다). */
function statsInputTable(outcome) {
  const series = outcome?.input?.data?.series;
  if (
    outcome?.method !== "time_series" ||
    !Array.isArray(series) ||
    series.length > 30
  )
    return "";
  return [
    "**분석에 쓴 값**",
    "",
    "| 시점 | 값 |",
    "| --- | --- |",
    ...series.map((p) => `| ${p.period} | ${p.value} |`),
  ].join("\n");
}

/** "통계 분석" 절 본문. */
function statsSectionBody(outcome, refTag = null) {
  const demoted = String(outcome.revised || "")
    .split("\n")
    .map((l) => (/^#{1,2}\s/.test(l) ? l.replace(/^#{1,2}\s+/, "### ") : l))
    .join("\n")
    .trim();
  return [
    `**분석 방법:** ${outcome.methodLabel} (값은 파이썬 통계 라이브러리로 계산)${refTag ? ` [${refTag}]` : ""}`,
    statsChartBlock(outcome),
    demoted,
    statsInputTable(outcome),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * 통계 분석 한 번을 돌린다.
 * @returns {AsyncGenerator} progress 이벤트를 흘리고, 마지막 값으로 결과를 돌려준다.
 *   {ok:true, ...pipelineOutput} | {ok:false, missing?:string, error?:string}
 */
async function* runStatsStep({
  LLMConnector,
  request,
  statsPlan,
  statsMode,
  sourceText,
  uploadedData,
  runPipeline,
}) {
  const pipeline =
    runPipeline || require("../../endpoints/statsAnalysis").runStatsPipeline;
  const method =
    statsMode?.mode === "method" && METHOD_SCHEMAS[statsMode.method]
      ? statsMode.method
      : "auto";
  const label =
    method === "auto" ? "알맞은 방법을 골라" : METHOD_SCHEMAS[method].label;
  const note = String(statsMode?.note || "").trim();
  const instruction = [
    statsPlan?.task || request,
    method === "auto" && statsPlan?.suggestedMethod
      ? `(분석 방법 후보: ${METHOD_SCHEMAS[statsPlan.suggestedMethod].label})`
      : "",
    note ? `사용자가 알려 준 값·조건: ${note}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  yield {
    type: "progress",
    step: "stats",
    message: `통계 분석: ${label} 필요한 값을 근거에서 찾는 중…`,
  };
  try {
    const out = await pipeline({
      instruction,
      method,
      sourceText,
      uploadedData,
      LLMConnector,
    });
    yield {
      type: "progress",
      step: "stats_done",
      message: `통계 분석 완료: ${out.methodLabel}`,
    };
    return { ok: true, ...out };
  } catch (e) {
    const missing = /분석에 필요한 자료가 부족합니다:\s*([\s\S]*)$/
      .exec(e.message)?.[1]
      ?.trim();
    yield {
      type: "progress",
      step: "stats_failed",
      message: missing
        ? `통계 분석에 필요한 값이 부족합니다: ${missing}`
        : `통계 분석을 하지 못했습니다: ${e.message}`,
    };
    return { ok: false, missing: missing || null, error: e.message };
  }
}

module.exports = {
  STATS_HEADING,
  methodList,
  normalizeStatsPlan,
  statsChartBlock,
  statsSectionBody,
  runStatsStep,
  nextLabels,
};
