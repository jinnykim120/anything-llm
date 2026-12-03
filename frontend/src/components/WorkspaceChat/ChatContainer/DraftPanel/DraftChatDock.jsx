// [문서 초안 — 대화로 고치기] 초안 아래에 붙는 채팅창.
// 채팅 전체와 사내 자료(자료 범위가 허용하면 외부 자료)를 근거로, 요청과 관련된 절만 다시 쓴다.
// "결론을 더 짧게", "배경에 점포 수 넣어 줘", "1안/2안으로" 처럼 말하면 그 부분만 바뀌고,
// 이전 버전으로 되돌릴 수 있다. 손으로 고친 내용도 다음 요청이 그 위에서 이어진다.
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  CheckCircle,
  CircleNotch,
  ClockCounterClockwise,
  FolderOpen,
  UploadSimple,
  X,
  WarningCircle,
} from "@phosphor-icons/react";
import { ArchiveDocPickerModal } from "./ExtraArchiveDocs";
import useChatUploads, { ACCEPT_UPLOADS } from "./useChatUploads";

const HINTS = [
  "결론을 더 간결하게 줄여 줘",
  "배경에 구체적인 수치를 보강해 줘",
  "1안/2안으로 나눠서 비교해 줘",
  "사내 자료에서 근거를 더 찾아 반영해 줘",
];

export default function DraftChatDock({
  workspace,
  markdown,
  // 한 턴을 서버에 보내는 함수: (payload, onEvent) => {controller}. 문서 종류마다 다르다.
  startTurn,
  // 결과를 화면에 반영: (event) => void  (event.markdown 이 새 문서)
  onApply,
  tone = "blue",
  // 처음 문서에 해당하는 이벤트(예: 절 구조) — 처음 버전으로 되돌릴 때 그대로 돌려준다.
  baseEvent = null,
}) {
  const T =
    tone === "violet"
      ? { solid: "bg-violet-600", solidHover: "hover:bg-violet-700" }
      : { solid: "bg-blue-600", solidHover: "hover:bg-blue-700" };
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]);
  const [running, setRunning] = useState(false);
  // 이번 요청에서 직접 지정한 내부 자료 [{id, title}] — 서버가 다음 요청에도 이어서 쓴다.
  const [pinnedDocs, setPinnedDocs] = useState([]);
  const [showPicker, setShowPicker] = useState(false);
  const chatUploads = useChatUploads(workspace.slug);
  const fileInputRef = useRef(null);
  const [evidence, setEvidence] = useState({ news: [], internal: [] });
  const [versions, setVersions] = useState(() => [
    {
      label: "처음",
      markdown,
      note: "처음 만든 초안",
      event: baseEvent ? { ...baseEvent, markdown } : null,
    },
  ]);
  const streamRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => () => streamRef.current?.controller?.abort(), []);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  function patchLast(patch) {
    setMessages((cur) => {
      const next = [...cur];
      next[next.length - 1] = { ...next[next.length - 1], ...patch };
      return next;
    });
  }

  function send(text) {
    const message = (text ?? input).trim();
    if (!message || running) return;
    const history = messages
      .filter((m) => m.text && !m.error)
      .map((m) => ({ role: m.role, text: m.text }));
    const pinnedForSend = pinnedDocs;
    const uploadsForSend = chatUploads.uploads;
    setInput("");
    setPinnedDocs([]);
    chatUploads.clear();
    setRunning(true);
    setMessages((cur) => [
      ...cur,
      {
        role: "user",
        text: message,
        pinned:
          pinnedForSend.length || uploadsForSend.length
            ? [
                ...pinnedForSend.map((d) => d.title),
                ...uploadsForSend.map((u) => `${u.title}(올림)`),
              ]
            : undefined,
      },
      { role: "assistant", text: "", steps: [], pending: true },
    ]);
    streamRef.current = startTurn(
      {
        message,
        history,
        markdown, // 화면에서 손으로 고친 내용도 이 값에 이미 들어 있다
        evidence,
        pinnedDocIds: pinnedForSend.map((d) => d.id),
        uploadedDocs: uploadsForSend.map((u) => ({
          title: u.title,
          text: u.text,
        })),
      },
      (event) => {
        if (event.type === "progress")
          setMessages((cur) => {
            const next = [...cur];
            const last = next[next.length - 1];
            next[next.length - 1] = {
              ...last,
              steps: [...(last.steps || []), event.message],
            };
            return next;
          });
        else if (event.type === "done") {
          patchLast({
            text: event.reply,
            pending: false,
            changed: event.changed,
          });
          setEvidence(event.evidence || evidence);
          if (!event.unchanged) {
            setVersions((cur) => [
              ...cur,
              {
                label: `v${cur.length}`,
                markdown: event.markdown,
                note: message.slice(0, 36),
                event,
              },
            ]);
            onApply(event);
          }
          setRunning(false);
        } else if (event.type === "error") {
          patchLast({
            text: event.error || "처리하지 못했습니다.",
            pending: false,
            error: true,
          });
          setRunning(false);
        }
      }
    );
  }

  function stop() {
    streamRef.current?.controller?.abort();
    patchLast({ text: "중단했습니다.", pending: false, error: true });
    setRunning(false);
  }

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 dark:border-zinc-800 dark:bg-zinc-950">
      <div className="flex items-center gap-2 border-b border-slate-200 px-3 py-2 text-xs font-semibold dark:border-zinc-800">
        대화로 고치기
        <span className="font-normal text-slate-500 dark:text-zinc-500">
          채팅 내용 전체와 사내 자료를 근거로, 말한 부분만 고칩니다
        </span>
        {versions.length > 1 && (
          <label className="ml-auto flex items-center gap-1 font-normal text-slate-500 dark:text-zinc-500">
            <ClockCounterClockwise size={13} />
            <select
              value={versions.find((v) => v.markdown === markdown)?.label || ""}
              onChange={(e) => {
                const v = versions.find((x) => x.label === e.target.value);
                if (v)
                  onApply(v.event || { markdown: v.markdown, restored: true });
              }}
              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[11px] dark:border-zinc-700 dark:bg-zinc-900"
            >
              <option value="" disabled>
                이전 버전
              </option>
              {versions.map((v) => (
                <option key={v.label} value={v.label}>
                  {v.label} · {v.note}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {messages.length > 0 && (
        <div
          ref={scrollRef}
          className="max-h-48 space-y-2 overflow-y-auto px-3 py-2"
        >
          {messages.map((m, i) => (
            <div
              key={i}
              className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs ${
                  m.role === "user"
                    ? T.solid + " text-white"
                    : m.error
                      ? "border border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                      : "border border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                }`}
              >
                {m.error && <WarningCircle size={12} className="mr-1 inline" />}
                {m.text && <p className="whitespace-pre-wrap">{m.text}</p>}
                {m.pinned?.length > 0 && (
                  <p className="mt-1 flex items-start gap-1 text-[10px] opacity-90">
                    <FolderOpen size={11} className="mt-0.5 shrink-0" />
                    지정 자료: {m.pinned.join(", ")}
                  </p>
                )}
                {m.steps?.length > 0 && (
                  <ul className="mt-1 space-y-0.5 text-[10px] text-slate-500 dark:text-zinc-500">
                    {m.steps.map((s, k) => (
                      <li key={k} className="flex items-start gap-1">
                        {k === m.steps.length - 1 && m.pending ? (
                          <CircleNotch
                            size={11}
                            className="mt-0.5 shrink-0 animate-spin text-blue-600"
                          />
                        ) : (
                          <CheckCircle
                            size={11}
                            weight="fill"
                            className="mt-0.5 shrink-0 text-emerald-600"
                          />
                        )}
                        {s}
                      </li>
                    ))}
                  </ul>
                )}
                {m.changed?.length > 0 && (
                  <p className="mt-1 text-[10px] text-blue-600 dark:text-blue-400">
                    반영: {m.changed.join(" · ")}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="px-3 pb-3 pt-2">
        {!running && messages.length === 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {HINTS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => send(h)}
                className="rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] text-slate-600 hover:border-blue-400 hover:text-blue-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
              >
                {h}
              </button>
            ))}
          </div>
        )}
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setShowPicker(true)}
            disabled={running}
            title="아카이브의 문서를 골라 이번 요청에 연결하거나, 그 문서를 분석해 내용을 추가합니다"
            className="flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          >
            <FolderOpen size={12} /> 내부 자료 지정
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={running || chatUploads.uploading}
            title="내 컴퓨터의 파일을 바로 올려 이번 문서에만 씁니다 (아카이브에는 저장되지 않습니다)"
            className="flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          >
            {chatUploads.uploading ? (
              <CircleNotch size={12} className="animate-spin" />
            ) : (
              <UploadSimple size={12} />
            )}{" "}
            {chatUploads.uploading ? "읽는 중…" : "자료 올리기"}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPT_UPLOADS}
            className="hidden"
            onChange={(e) => {
              chatUploads.addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {chatUploads.uploads.map((u) => (
            <span
              key={u.id}
              className="flex max-w-[240px] items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
              title="올린 파일 — 이번 문서에만 쓰입니다"
            >
              <UploadSimple size={10} className="shrink-0" />
              <span className="truncate">{u.title}</span>
              <button
                type="button"
                onClick={() => chatUploads.remove(u.id)}
                aria-label={`${u.title} 올린 자료 해제`}
              >
                <X size={10} />
              </button>
            </span>
          ))}
          {pinnedDocs.map((d) => (
            <span
              key={d.id}
              className="flex max-w-[240px] items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-[11px] text-blue-800 dark:bg-blue-950/50 dark:text-blue-300"
            >
              <span className="truncate">{d.title}</span>
              <button
                type="button"
                onClick={() =>
                  setPinnedDocs((cur) => cur.filter((x) => x.id !== d.id))
                }
                aria-label={`${d.title} 지정 해제`}
              >
                <X size={10} />
              </button>
            </span>
          ))}
        </div>
        <div className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 dark:border-zinc-700 dark:bg-zinc-900">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing
              ) {
                e.preventDefault();
                send();
              }
            }}
            rows={2}
            placeholder="고치고 싶은 부분을 말해 주세요 (예: 배경에 점포 수를 넣어 줘)"
            className="max-h-24 min-h-[38px] flex-1 resize-none bg-transparent text-xs outline-none"
          />
          {running ? (
            <button
              type="button"
              onClick={stop}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] font-semibold dark:border-zinc-700"
            >
              중단
            </button>
          ) : (
            <button
              type="button"
              onClick={() => send()}
              disabled={!input.trim()}
              aria-label="보내기"
              className={`flex h-8 w-8 items-center justify-center rounded-full ${T.solid} text-white ${T.solidHover} disabled:opacity-40`}
            >
              <ArrowUp size={16} weight="bold" />
            </button>
          )}
        </div>
      </div>
      {showPicker && (
        <ArchiveDocPickerModal
          workspace={workspace}
          alreadyPicked={pinnedDocs}
          onClose={() => setShowPicker(false)}
          onConfirm={(docs) => {
            setPinnedDocs((cur) => [...cur, ...docs].slice(0, 5));
            setShowPicker(false);
          }}
        />
      )}
    </div>
  );
}
