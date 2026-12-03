// [분석보고서] 질문에 통계 계산이 필요해 보일 때 채팅 안에 나오는 선택 카드.
//   - 자동으로 진행: 모델이 알맞은 분석 방법을 고르고 필요한 값을 모은 자료에서 찾는다.
//   - 분석 방법 직접 선택: 방법을 고르고, 알고 있는 값·조건을 적을 수 있다.
//   - 통계 없이 진행: 계산 없이 조사와 정리만 한다.
import { useState } from "react";
import { ChartLineUp } from "@phosphor-icons/react";

export default function StatsChoiceCard({ choice, disabled, onChoose }) {
  const [method, setMethod] = useState(choice.suggestedMethod || "");
  const [note, setNote] = useState("");
  const trimmedNote = note.trim();

  return (
    <div className="mt-2 space-y-2 rounded-lg border border-sky-300 bg-sky-50 p-3 text-xs dark:border-sky-900 dark:bg-sky-950/30">
      <p className="flex items-start gap-1.5 font-semibold text-sky-800 dark:text-sky-300">
        <ChartLineUp size={14} className="mt-0.5 shrink-0" />
        {choice.question}
      </p>
      {choice.reason && (
        <p className="text-slate-600 dark:text-zinc-400">{choice.reason}</p>
      )}
      <textarea
        value={note}
        onChange={(e) => setNote(e.target.value)}
        rows={2}
        disabled={disabled}
        placeholder="알고 있는 값이나 조건이 있으면 적어 주세요 (선택). 예: 2023~2025년 취업자 수 2800, 2850, 2900"
        className="w-full resize-none rounded border border-slate-300 bg-white px-2 py-1.5 outline-none focus:border-sky-400 dark:border-zinc-700 dark:bg-zinc-900"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChoose({ mode: "auto", note: trimmedNote })}
          className="rounded-full bg-sky-600 px-3 py-1.5 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
        >
          자동으로 함께 진행
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChoose({ mode: "skip" })}
          className="rounded-full border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-600 hover:border-sky-400 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
        >
          통계 없이 진행
        </button>
      </div>
      <details className="rounded border border-slate-200 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-900">
        <summary className="cursor-pointer font-semibold text-slate-600 dark:text-zinc-300">
          분석 방법을 직접 고를게요
        </summary>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <select
            value={method}
            onChange={(e) => setMethod(e.target.value)}
            disabled={disabled}
            className="rounded border border-slate-300 bg-white px-2 py-1 dark:border-zinc-700 dark:bg-zinc-950"
          >
            <option value="">방법 선택…</option>
            {(choice.methods || []).map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
                {m.key === choice.suggestedMethod ? " (추천)" : ""}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={disabled || !method}
            onClick={() =>
              onChoose({ mode: "method", method, note: trimmedNote })
            }
            className="rounded-full bg-slate-800 px-3 py-1.5 font-semibold text-white hover:bg-slate-900 disabled:opacity-40 dark:bg-zinc-200 dark:text-zinc-900"
          >
            이 방법으로 진행
          </button>
        </div>
        <p className="mt-1.5 text-[11px] text-slate-500 dark:text-zinc-500">
          필요한 값은 수집한 공식 자료·기사·올린 자료에서 찾습니다. 부족하면
          어떤 값이 필요한지 알려 드립니다.
        </p>
      </details>
    </div>
  );
}
