import { ArrowUpRight, Lightbulb, Scales } from "@phosphor-icons/react";

// [NEXUS] 질문 전 대기 화면 하단 중앙의 바로가기 버튼들:
//   - "새로운 인사이트 보기"   → VITE_NEXUS_INSIGHT_URL
//   - "규제/법령 동향 보기"    → VITE_NEXUS_REGULATION_URL (별도 시스템 · 연결 링크만)
// 주소는 소스에 쓰지 않고 frontend/.env 에서 읽는다 (공개 저장소에 사내 주소가 올라가지 않도록).
// 값이 없는 버튼은 그리지 않고, 둘 다 없으면 아무것도 그리지 않는다.
// 새 창(탭)으로 열기 때문에 이 작업 화면은 그대로 남는다.
const INSIGHT_URL = (import.meta.env.VITE_NEXUS_INSIGHT_URL || "").trim();
const REGULATION_URL = (import.meta.env.VITE_NEXUS_REGULATION_URL || "").trim();

const BASE =
  "pointer-events-auto inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-semibold no-underline shadow-lg transition focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-400";

export default function InsightButton() {
  if (!INSIGHT_URL && !REGULATION_URL) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-6 z-10 flex flex-wrap justify-center gap-3 px-4">
      {INSIGHT_URL && (
        <a
          href={INSIGHT_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={`${BASE} bg-blue-600 !text-white hover:bg-blue-700 hover:!text-white`}
        >
          <Lightbulb size={16} weight="fill" />
          새로운 인사이트 보기
          <ArrowUpRight size={14} weight="bold" />
        </a>
      )}
      {REGULATION_URL && (
        <a
          href={REGULATION_URL}
          target="_blank"
          rel="noopener noreferrer"
          className={`${BASE} border border-blue-600 bg-white !text-blue-700 hover:bg-blue-50 hover:!text-blue-800 dark:border-blue-500 dark:bg-zinc-900 dark:!text-blue-300 dark:hover:bg-zinc-800`}
        >
          <Scales size={16} weight="fill" />
          규제/법령 동향 보기
          <ArrowUpRight size={14} weight="bold" />
        </a>
      )}
    </div>
  );
}
