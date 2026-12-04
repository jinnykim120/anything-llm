// [외부 데이터 연결] NEXUS 가 어디에서 자료를 가져오는지 한눈에 보여 주는 목록.
// 메인 화면(생태계 구역 아래)과 분석보고서 첫 화면에서 같이 쓴다.
export const DATA_SOURCES = [
  {
    name: "통계청 KOSIS",
    what: "통계표(인구·가구·물가·산업 등) 최근 값",
    how: "오픈 API",
  },
  {
    name: "한국은행 ECOS",
    what: "기준금리·물가·환율·통화 통계와 100대 지표",
    how: "오픈 API",
  },
  {
    name: "국가법령정보",
    what: "법령 조문과 법원 판례(판시사항·판결요지)",
    how: "오픈 API",
  },
  {
    name: "국회 의안",
    what: "법안·의안 동향 — 규제 시스템(Regulation Watch)이 모아 NEXUS에 쌓음",
    how: "규제 시스템 연동",
  },
  {
    name: "공정위·개인정보위",
    what: "보도자료·의결·처분 게시판",
    how: "게시판 수집",
  },
  {
    name: "뉴스·위키백과·논문",
    what: "기사, 위키백과(한·영), 학술 논문 초록(OpenAlex)",
    how: "검색·RSS",
  },
];

export default function ExternalDataSources({ compact = false }) {
  return (
    <ul
      className={`grid gap-2 text-left ${
        compact ? "sm:grid-cols-2" : "sm:grid-cols-2 lg:grid-cols-3"
      }`}
    >
      {DATA_SOURCES.map((s) => (
        <li
          key={s.name}
          className="rounded-lg border border-slate-200 bg-white/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60"
        >
          <p className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-800 dark:text-zinc-200">
            {s.name}
            <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-zinc-800 dark:text-zinc-400">
              {s.how}
            </span>
          </p>
          <p
            className={`mt-0.5 leading-5 text-slate-500 dark:text-zinc-400 ${
              compact ? "text-[11px]" : "text-xs"
            }`}
          >
            {s.what}
          </p>
        </li>
      ))}
    </ul>
  );
}
