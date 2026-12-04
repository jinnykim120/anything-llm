import { ArrowRight, Sparkle } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import useLogo from "@/hooks/useLogo";
import Workspace from "@/models/workspace";
import paths from "@/utils/paths";
import OntologySection from "./OntologySection";
import ExternalDataSources from "./ExternalDataSources";

const ARCHIVE_SLUG = "archive-full";

const FLOW_STEPS = [
  {
    number: "01",
    title: "수집",
    description:
      "내부 문서(PDF·HWP·PPTX 등)를 원본 그대로 보존하며 분류해 담고, 외부 데이터·통계 지표를 함께 모읍니다.",
  },
  {
    number: "02",
    title: "연결",
    description:
      "문서의 구조와 맥락, 데이터 사이의 관계를 신경망처럼 이어 하나의 근거 체계로 만듭니다.",
  },
  {
    number: "03",
    title: "근거",
    description:
      "모든 답변에 출처·페이지·원본 위치를 붙여 할루시네이션 없이 검증할 수 있게 합니다.",
  },
  {
    number: "04",
    title: "생성",
    description:
      "검증된 인사이트를 PPT·Word 문서·통계분석으로 유기적으로 만들어 드립니다.",
  },
];

const MEANINGS = [
  {
    letter: "N",
    word: "Neural",
    note: "내·외부 데이터를 신경망처럼 유기적으로 연결",
  },
  { letter: "E", word: "Expert", note: "자료를 파악하고 분석해 활용" },
  {
    letter: "X",
    word: "eXact",
    note: "할루시네이션 없는 정확한 Fact 기반 검증",
  },
  {
    letter: "U",
    word: "Understanding",
    note: "원천 데이터 수집부터 논리적 추론까지 심층 이해",
  },
  {
    letter: "S",
    word: "Solutions",
    note: "PPT/Word 문서, 정책 제안 등 새로운 시각 도출",
  },
];

const DATA_NODES = [
  { id: "archive", x: 112, y: 132, radius: 45, color: "#f6c84c" },
  { id: "context", x: 104, y: 286, radius: 51, color: "#63d9ad" },
  { id: "source", x: 118, y: 438, radius: 48, color: "#f1787e" },
  { id: "evidence", x: 218, y: 535, radius: 42, color: "#4ac7c6" },
];

const STREAM_COLORS = ["#f6c84c", "#74d9b2", "#f1787e", "#4ac7c6", "#a9a7ff"];

const DATA_STREAMS = DATA_NODES.flatMap((node, nodeIndex) =>
  Array.from({ length: 5 }, (_, streamIndex) => {
    const lane = streamIndex - 2;
    const startX = node.x + node.radius * 0.72;
    const startY = node.y + lane * 6;
    const endX = 650 + (streamIndex % 2) * 18;
    const endY = 86 + ((nodeIndex * 107 + streamIndex * 63) % 440);
    const firstControlX = 230 + nodeIndex * 14;
    const secondControlX = 405 + streamIndex * 12;
    const firstControlY = startY + lane * 24 - nodeIndex * 7;
    const secondControlY = endY - lane * 28 + nodeIndex * 10;

    return {
      id: `${node.id}-${streamIndex}`,
      d: `M ${startX} ${startY} C ${firstControlX} ${firstControlY}, ${secondControlX} ${secondControlY}, ${endX} ${endY}`,
      color: STREAM_COLORS[(nodeIndex + streamIndex) % STREAM_COLORS.length],
      width: streamIndex === 2 ? 2.25 : 1.15,
      opacity: 0.42 + ((nodeIndex + streamIndex) % 3) * 0.1,
    };
  })
);

const DATA_BUBBLES = [
  { x: 522, y: 102, radius: 42, color: "#f6c84c", opacity: 0.18 },
  { x: 585, y: 130, radius: 63, color: "#74d9b2", opacity: 0.16 },
  { x: 660, y: 100, radius: 34, color: "#a9a7ff", opacity: 0.2 },
  { x: 470, y: 188, radius: 30, color: "#f1787e", opacity: 0.16 },
  { x: 545, y: 210, radius: 72, color: "#4ac7c6", opacity: 0.13 },
  { x: 646, y: 228, radius: 56, color: "#74d9b2", opacity: 0.18 },
  { x: 721, y: 194, radius: 30, color: "#f6c84c", opacity: 0.18 },
  { x: 503, y: 298, radius: 52, color: "#a9a7ff", opacity: 0.14 },
  { x: 600, y: 316, radius: 81, color: "#f1787e", opacity: 0.13 },
  { x: 695, y: 300, radius: 45, color: "#4ac7c6", opacity: 0.18 },
  { x: 454, y: 400, radius: 34, color: "#74d9b2", opacity: 0.15 },
  { x: 528, y: 415, radius: 63, color: "#f6c84c", opacity: 0.15 },
  { x: 640, y: 422, radius: 70, color: "#a9a7ff", opacity: 0.14 },
  { x: 718, y: 410, radius: 28, color: "#f1787e", opacity: 0.2 },
  { x: 502, y: 506, radius: 42, color: "#4ac7c6", opacity: 0.16 },
  { x: 584, y: 520, radius: 61, color: "#74d9b2", opacity: 0.13 },
  { x: 682, y: 510, radius: 48, color: "#f6c84c", opacity: 0.15 },
];

export default function LandingPage() {
  const navigate = useNavigate();
  const { logo } = useLogo();
  const [docCount, setDocCount] = useState(null);

  useEffect(() => {
    let alive = true;
    Workspace.bySlug(ARCHIVE_SLUG).then((workspace) => {
      if (alive && Array.isArray(workspace?.documents))
        setDocCount(workspace.documents.length);
    });
    return () => {
      alive = false;
    };
  }, []);

  function openArchive() {
    navigate(paths.workspace.chat(ARCHIVE_SLUG));
  }

  function openLibrary() {
    navigate(paths.workspace.library(ARCHIVE_SLUG));
  }

  return (
    <main className="relative min-h-screen overflow-hidden bg-slate-50 text-slate-950 light:bg-slate-50 dark:bg-zinc-950 dark:text-white">
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_75%_14%,rgba(15,98,254,0.12),transparent_34%),linear-gradient(135deg,rgba(15,98,254,0.04),transparent_45%)]" />
      <header className="relative z-10 mx-auto flex w-full max-w-7xl items-center justify-between px-6 py-6 lg:px-10">
        <button
          type="button"
          onClick={() => navigate(paths.home())}
          className="rounded border-0 bg-transparent p-0"
          aria-label="NEXUS 홈"
        >
          {logo ? (
            <img src={logo} alt="NEXUS" className="h-11 w-auto" />
          ) : (
            <span className="text-sm font-semibold tracking-wide">NEXUS</span>
          )}
        </button>
      </header>

      <section className="relative z-10 mx-auto grid w-full max-w-7xl gap-14 px-6 pb-20 pt-12 lg:grid-cols-[1.05fr_0.95fr] lg:items-center lg:px-10 lg:pb-28 lg:pt-20">
        <div className="relative z-10 max-w-2xl">
          <div className="mb-7 inline-flex items-center gap-2 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-blue-600 light:border-slate-200 light:bg-white light:text-blue-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-blue-500">
            <Sparkle size={13} weight="fill" />
            통합 · 근거형 질의 · 문서/통계 생성
          </div>
          <h1 className="text-5xl font-semibold leading-[0.98] tracking-[-0.06em] text-slate-950 sm:text-6xl lg:text-8xl light:text-slate-950 dark:text-white">
            NEX
            <span className="text-blue-600 light:text-blue-600 dark:text-blue-300">
              US
            </span>
          </h1>
          <ul className="mt-6 flex flex-col gap-1">
            {MEANINGS.map(({ letter, word, note }) => (
              <li
                key={word}
                className="flex items-center gap-3 text-[13px] leading-5"
              >
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-blue-600/10 text-xs font-bold text-blue-600 light:text-blue-600 dark:bg-blue-400/10 dark:text-blue-300">
                  {letter}
                </span>
                <span className="w-[104px] shrink-0 font-semibold tracking-tight text-slate-800 light:text-slate-800 dark:text-zinc-100">
                  {word}
                </span>
                <span className="text-slate-500 light:text-slate-500 dark:text-zinc-400">
                  {note}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-10 max-w-xl lg:ml-auto lg:text-right">
            <h2 className="text-2xl font-medium leading-[1.25] tracking-[-0.03em] text-slate-900 sm:text-3xl light:text-slate-900 dark:text-white">
              흩어진 데이터를 신경망처럼 잇고,
              <br />
              <span className="text-blue-600 light:text-blue-600 dark:text-blue-300">
                근거를 통해 새로운 시각을 도출합니다.
              </span>
            </h2>
          </div>
          <div className="mt-9 flex flex-wrap items-end gap-5 lg:justify-end">
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openArchive}
                className="inline-flex h-12 items-center gap-2 rounded-md bg-blue-600 px-5 text-sm font-semibold text-white transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 light:bg-blue-600 light:hover:bg-blue-700"
              >
                시작하기 <ArrowRight size={18} weight="bold" />
              </button>
            </div>
          </div>
          <p className="mt-5 text-xs leading-6 text-slate-500 light:text-slate-500 dark:text-zinc-500">
            현재 연결된 아카이브
            {docCount !== null &&
              ` · 문서 ${docCount.toLocaleString("ko-KR")}개`}
            {" · 원본 위치 추적 가능"}
          </p>
        </div>

        <div className="mx-auto w-full max-w-[540px] lg:justify-self-end">
          <div
            className="relative mx-auto h-[470px] w-full max-w-[540px] overflow-hidden lg:h-[600px]"
            role="img"
            aria-label="왼쪽의 컬러 데이터 노드에서 곡선이 흐르고 오른쪽의 근거 버블로 모이는 지식 그래픽"
          >
            <div className="pointer-events-none absolute inset-0 z-0 opacity-95">
              <svg
                viewBox="0 0 760 600"
                preserveAspectRatio="xMidYMid meet"
                className="h-full w-full"
                aria-hidden="true"
              >
                <defs>
                  <radialGradient id="data-halo" cx="62%" cy="50%" r="72%">
                    <stop offset="0" stopColor="#3aabb0" stopOpacity="0.34" />
                    <stop
                      offset="0.28"
                      stopColor="#1d7781"
                      stopOpacity="0.24"
                    />
                    <stop
                      offset="0.62"
                      stopColor="#12485b"
                      stopOpacity="0.12"
                    />
                    <stop
                      offset="0.86"
                      stopColor="#0b2335"
                      stopOpacity="0.05"
                    />
                    <stop offset="1" stopColor="#061321" stopOpacity="0" />
                  </radialGradient>
                  <radialGradient id="bubble-glass" cx="32%" cy="26%" r="74%">
                    <stop offset="0" stopColor="#ffffff" stopOpacity="0.3" />
                    <stop
                      offset="0.48"
                      stopColor="#ffffff"
                      stopOpacity="0.04"
                    />
                    <stop offset="1" stopColor="#061b2b" stopOpacity="0.08" />
                  </radialGradient>
                  <filter
                    id="node-glow"
                    x="-60%"
                    y="-60%"
                    width="220%"
                    height="220%"
                  >
                    <feGaussianBlur stdDeviation="8" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  <filter
                    id="stream-glow"
                    x="-10%"
                    y="-20%"
                    width="120%"
                    height="140%"
                  >
                    <feGaussianBlur stdDeviation="1.4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                </defs>

                <ellipse
                  cx="488"
                  cy="300"
                  rx="340"
                  ry="330"
                  fill="url(#data-halo)"
                />

                <g fill="none" stroke="#8de8e4" strokeOpacity="0.14">
                  <ellipse
                    cx="557"
                    cy="300"
                    rx="188"
                    ry="244"
                    strokeWidth="1"
                  />
                  <ellipse
                    cx="557"
                    cy="300"
                    rx="134"
                    ry="185"
                    strokeWidth="0.8"
                    strokeDasharray="2 13"
                  />
                  <path
                    d="M 268 66 C 412 112 554 76 724 132"
                    strokeWidth="0.7"
                    strokeDasharray="1 10"
                  />
                  <path
                    d="M 290 550 C 432 478 568 536 736 470"
                    strokeWidth="0.7"
                    strokeDasharray="1 11"
                  />
                </g>

                <g>
                  {DATA_BUBBLES.map(
                    ({ x, y, radius, color, opacity }, index) => (
                      <g key={`data-bubble-${index}`}>
                        <circle
                          cx={x}
                          cy={y}
                          r={radius}
                          fill={color}
                          fillOpacity={opacity}
                          stroke={color}
                          strokeOpacity={opacity + 0.1}
                          strokeWidth="1"
                        />
                        <circle
                          cx={x - radius * 0.2}
                          cy={y - radius * 0.2}
                          r={radius * 0.82}
                          fill="url(#bubble-glass)"
                          opacity="0.42"
                        />
                      </g>
                    )
                  )}
                </g>

                <g fill="none" strokeLinecap="round" filter="url(#stream-glow)">
                  {DATA_STREAMS.map(({ id, d, color, width, opacity }) => (
                    <path
                      key={`data-stream-${id}`}
                      d={d}
                      stroke={color}
                      strokeWidth={width}
                      strokeOpacity={opacity}
                    />
                  ))}
                </g>

                <g fill="none" strokeLinecap="round" opacity="0.34">
                  <path
                    d="M 147 112 C 282 75 401 126 684 74"
                    stroke="#d8ffff"
                    strokeWidth="0.9"
                    strokeDasharray="1 10"
                  />
                  <path
                    d="M 143 305 C 316 266 434 348 704 262"
                    stroke="#d8ffff"
                    strokeWidth="0.9"
                    strokeDasharray="1 12"
                  />
                  <path
                    d="M 154 462 C 320 448 458 528 716 438"
                    stroke="#d8ffff"
                    strokeWidth="0.9"
                    strokeDasharray="1 11"
                  />
                </g>

                <g filter="url(#node-glow)">
                  {DATA_NODES.map(({ id, x, y, radius, color }) => (
                    <g key={`data-node-${id}`}>
                      <circle
                        cx={x}
                        cy={y}
                        r={radius + 10}
                        fill={color}
                        fillOpacity="0.1"
                      />
                      <circle
                        cx={x}
                        cy={y}
                        r={radius}
                        fill={color}
                        fillOpacity="0.8"
                      />
                      <circle
                        cx={x - radius * 0.2}
                        cy={y - radius * 0.24}
                        r={radius * 0.67}
                        fill="#ffffff"
                        fillOpacity="0.08"
                      />
                      <circle
                        cx={x}
                        cy={y}
                        r={radius * 0.24}
                        fill="#071a29"
                        fillOpacity="0.56"
                      />
                      <circle
                        cx={x}
                        cy={y}
                        r={radius * 0.1}
                        fill="#ffffff"
                        fillOpacity="0.72"
                      />
                      <circle
                        cx={x}
                        cy={y}
                        r={radius + 4}
                        fill="none"
                        stroke={color}
                        strokeOpacity="0.55"
                        strokeWidth="1"
                      />
                    </g>
                  ))}
                </g>

                <g fill="#c8ffff" opacity="0.64">
                  <circle cx="416" cy="112" r="2" />
                  <circle cx="462" cy="192" r="1.6" />
                  <circle cx="548" cy="270" r="2.2" />
                  <circle cx="626" cy="360" r="1.8" />
                  <circle cx="694" cy="482" r="2.1" />
                </g>
              </svg>
            </div>
          </div>
          <div className="-mt-6 text-center lg:-mt-16 lg:text-right">
            <p className="relative z-10 text-sm leading-6 text-slate-600 light:text-slate-600 dark:text-zinc-300">
              내부·외부 데이터와 통계를 연결해, 할루시네이션 없는 인사이트를
              제공합니다.
            </p>
            <p className="relative z-10 text-sm leading-6 text-slate-600 light:text-slate-600 dark:text-zinc-300">
              PPT·Word 문서·통계분석까지, 원본 근거를 따라 유기적으로
              생성합니다.
            </p>
          </div>
        </div>
      </section>

      <section
        id="how-it-works"
        className="relative z-10 border-t border-slate-200/80 bg-white/55 light:border-slate-200/80 light:bg-white/55 dark:border-zinc-800 dark:bg-zinc-900/40"
      >
        <div className="mx-auto grid w-full max-w-7xl gap-8 px-6 py-14 lg:grid-cols-[0.95fr_1.05fr] lg:px-10 lg:py-20">
          <div>
            <p className="text-sm font-semibold text-blue-600 dark:text-blue-500">
              How it works
            </p>
            <h2 className="mt-3 text-2xl font-semibold tracking-[-0.03em] text-slate-950 light:text-slate-950 dark:text-white">
              연결된 데이터로 만드는 근거 기반 인사이트
            </h2>
            <p className="mt-4 max-w-xl text-sm leading-7 text-slate-600 light:text-slate-600 dark:text-zinc-400">
              <span className="block">
                내부 수집 자료와 외부 데이터, 통계 지표를 한곳에 연결하고,
              </span>
              <span className="block">
                질문에는 원본 근거를 밝혀 할루시네이션 없이 답변합니다.
              </span>
              <span className="block">
                근거를 재검토·검수해 신뢰할 수 있는 해석을 확정하고,
              </span>
              <span className="block">
                PPT·Word 문서·통계분석으로 유기적으로 생성합니다.
              </span>
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {FLOW_STEPS.map((step) => (
              <article
                key={step.number}
                className="rounded-lg border border-slate-200 bg-white p-5 light:border-slate-200 light:bg-white dark:border-zinc-800 dark:bg-zinc-900"
              >
                <span className="text-sm font-semibold text-blue-600">
                  {step.number}
                </span>
                <h3 className="mt-2 text-lg font-semibold text-slate-900 light:text-slate-900 dark:text-white">
                  {step.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-slate-600 light:text-slate-600 dark:text-zinc-400">
                  {step.description}
                </p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section
        id="ecosystem"
        className="relative z-10 border-t border-slate-200/80 light:border-slate-200/80 dark:border-zinc-800"
      >
        <div className="mx-auto w-full max-w-7xl px-6 py-14 lg:px-10 lg:py-20">
          <p className="text-sm font-semibold text-blue-600 dark:text-blue-500">
            Ecosystem
          </p>
          <h2 className="mt-3 text-2xl font-semibold tracking-[-0.03em] text-slate-950 light:text-slate-950 dark:text-white">
            NEXUS 생태계와 데이터 온톨로지
          </h2>
          <p className="mt-4 max-w-2xl text-sm leading-7 text-slate-600 light:text-slate-600 dark:text-zinc-400">
            NEXUS를 중심으로 인사이트·규제·리스크 시스템이 자료를 조회하고,
            만들어진 결과를 다시 NEXUS에 쌓아 다음 작업의 근거로 씁니다. 시스템
            카드를 누르면 4단계 순환 구조를 볼 수 있습니다.
          </p>
          <div className="mt-8">
            <OntologySection />
          </div>
          <h3 className="mt-12 text-lg font-semibold tracking-[-0.02em] text-slate-950 light:text-slate-950 dark:text-white">
            연결된 외부 데이터
          </h3>
          <p className="mt-2 max-w-2xl text-sm leading-7 text-slate-600 light:text-slate-600 dark:text-zinc-400">
            분석보고서가 근거를 찾을 때 아래 공식 데이터를 직접 조회합니다.
            보고서 안의 출처 번호에 마우스를 올리면 어느 자료인지 볼 수
            있습니다.
          </p>
          <div className="mt-4">
            <ExternalDataSources />
          </div>
        </div>
      </section>

      <footer className="relative z-10 mx-auto flex w-full max-w-7xl flex-col gap-2 px-6 py-7 text-xs text-slate-500 light:text-slate-500 sm:flex-row sm:items-center sm:justify-between lg:px-10 dark:text-zinc-500">
        <span>정책지원팀이 자료 기반 업무의 효율화를 위해 설계했습니다.</span>
        <button
          type="button"
          onClick={openLibrary}
          className="w-fit border-0 bg-transparent p-0 font-medium text-blue-600 hover:text-blue-700"
        >
          문서함 열기 →
        </button>
      </footer>
    </main>
  );
}
