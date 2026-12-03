// [분석보고서 tool] 대화로 만들고 대화로 고치는 보고서.
//
// 위: 지금까지 만들어진 보고서(편집·내려받기 가능). 아래: 채팅.
// 첫 질문으로 1차 안이 만들어지고, 이어서 채팅하면 그 요청과 관련된 부분만 조사하고 해당 절만
// 고쳐 쓴다 ("1안/2안으로 나눠 줘", "법령 근거 더 찾아 줘"). 대화 내용 전체가 매번 반영되고,
// 화면에서 손으로 고친 내용도 다음 요청이 그 위에서 이어진다.
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ArrowUp,
  ChartBar,
  CheckCircle,
  CircleNotch,
  ClockCounterClockwise,
  FileDoc,
  FileHtml,
  FilePpt,
  Stack,
  WarningCircle,
} from "@phosphor-icons/react";
import ArchiveSidebar from "@/components/ArchiveSidebar";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import { buildReportHtml } from "./reportHtml";
import {
  documentToHtml,
  documentToMarkdown,
  prepareHtmlForWord,
} from "./exportUtils";

const today = () => new Date().toISOString().slice(0, 10);
const TOOL_BTN =
  "flex items-center gap-1 rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 dark:border-zinc-700";
const FIRST_HINTS = ["GS리테일 장애인 접근권 이슈 상황을 알려줘"];
const FOLLOW_UP_HINTS = [
  "관련 법령과 판례를 더 찾아서 보강해 줘",
  "선택지를 1안/2안으로 나눠서 비교해 줘",
  "당사 리스크를 표로 정리해 줘",
  "사내 자료에서 점포 현황을 찾아 연결해 줘",
];

export default function AnalysisReport() {
  const { slug } = useParams();
  const [asOf, setAsOf] = useState(today());
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState([]); // {role, text, steps?, changed?, error?}
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState(null); // {markdown, title, draftId}
  const [evidence, setEvidence] = useState({ news: [], internal: [] });
  const [versions, setVersions] = useState([]); // {label, markdown, title, note}
  const [busy, setBusy] = useState(null); // "docx" | "pptx"
  const iframeRef = useRef(null);
  const streamRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => () => streamRef.current?.controller?.abort(), []);
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages]);

  // 날짜를 바꿀 때마다 편집 중인 화면이 다시 그려지지 않도록 보고서 본문이 바뀔 때만 만든다.
  const srcDoc = useMemo(
    () =>
      report
        ? buildReportHtml({
            markdown: report.markdown,
            title: report.title,
            asOf,
          })
        : "",
    [report?.markdown, report?.title]
  );

  // 보고서가 만들어지면 원고(.md)와 같은 비공개 폴더에 HTML 도 함께 둔다.
  useEffect(() => {
    if (report?.draftId && srcDoc)
      Workspace.analysisReportSaveHtml(slug, {
        draftId: report.draftId,
        html: srcDoc,
      });
  }, [report?.draftId, srcDoc, slug]);

  const reportDoc = () => iframeRef.current?.contentDocument || null;
  const currentTitle = (doc) =>
    doc?.getElementById("report-title")?.textContent?.trim() ||
    report?.title ||
    "분석보고서";

  /** 화면에서 손으로 고쳤다면 그 내용을, 아니면 마지막으로 받은 원고를 현재 보고서로 쓴다. */
  function currentMarkdown() {
    const doc = reportDoc();
    if (doc && doc.body?.getAttribute("data-dirty") === "1")
      return documentToMarkdown(doc);
    return report?.markdown || "";
  }

  function updateLast(patch) {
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
    const markdown = currentMarkdown();
    setInput("");
    setRunning(true);
    setMessages((cur) => [
      ...cur,
      { role: "user", text: message },
      { role: "assistant", text: "", steps: [], pending: true },
    ]);
    streamRef.current = Workspace.analysisReportChat(
      slug,
      { message, history, markdown, evidence, asOf },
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
          updateLast({
            text: event.reply,
            pending: false,
            changed: event.changed,
          });
          setEvidence(event.evidence || evidence);
          if (!event.unchanged) {
            setReport({
              markdown: event.markdown,
              title: event.title,
              draftId: event.draftId,
            });
            setVersions((cur) => [
              ...cur,
              {
                label: `v${cur.length + 1}`,
                markdown: event.markdown,
                title: event.title,
                note: message.slice(0, 40),
              },
            ]);
          }
          setRunning(false);
        } else if (event.type === "error") {
          updateLast({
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
    updateLast({ text: "중단했습니다.", pending: false, error: true });
    setRunning(false);
  }

  function restore(label) {
    const v = versions.find((x) => x.label === label);
    if (!v) return;
    setReport((cur) => ({
      markdown: v.markdown,
      title: v.title,
      draftId: cur?.draftId,
    }));
  }

  function downloadHtml() {
    const doc = reportDoc();
    if (!doc) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([documentToHtml(doc)], { type: "text/html;charset=utf-8" })
    );
    a.download = `${currentTitle(doc).replace(/[\\/:*?"<>|]+/g, "_")}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function downloadWord() {
    const doc = reportDoc();
    if (!doc || busy) return;
    setBusy("docx");
    try {
      const { html, converted, failed } = await prepareHtmlForWord(doc);
      const res = await Workspace.downloadHtmlAsDocx({
        title: currentTitle(doc),
        html,
      });
      if (!res.success) return showToast(res.error, "error");
      showToast(
        failed
          ? `Word 로 내려받았습니다. 그림 ${failed}개는 변환하지 못해 자리 표시로 남겼습니다.`
          : converted
            ? `Word 로 내려받았습니다 (그림 ${converted}개 포함).`
            : "Word 로 내려받았습니다.",
        failed ? "warning" : "success"
      );
    } catch (e) {
      showToast(e.message || "Word 변환에 실패했습니다.", "error");
    } finally {
      setBusy(null);
    }
  }

  async function downloadPpt() {
    const doc = reportDoc();
    if (!doc || busy) return;
    setBusy("pptx");
    try {
      const slides = await Workspace.analysisReportSlides(slug, {
        markdown: documentToMarkdown(doc),
        title: currentTitle(doc),
      });
      if (!slides?.success)
        return showToast(
          slides?.error || "슬라이드를 만들지 못했습니다.",
          "error"
        );
      const res = await Workspace.downloadAsPptx({
        slideSpec: slides.slideSpec,
      });
      if (!res?.success)
        return showToast(res?.error || "PPT 변환에 실패했습니다.", "error");
      showToast("PPT 로 내려받았습니다.", "success");
    } catch (e) {
      showToast(e.message || "PPT 변환에 실패했습니다.", "error");
    } finally {
      setBusy(null);
    }
  }

  const hints = report ? FOLLOW_UP_HINTS : FIRST_HINTS;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      <ArchiveSidebar slug={slug} />
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-6 py-3 dark:border-zinc-800">
          <ChartBar size={20} weight="bold" className="text-sky-600" />
          <h1 className="text-base font-bold">분석보고서 tool</h1>
          <span className="text-xs text-slate-500 dark:text-zinc-500">
            질문하면 1차 안이 만들어지고, 채팅으로 계속 고칩니다
          </span>
          <label className="ml-auto flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-500">
            기준 날짜
            <input
              type="date"
              value={asOf}
              onChange={(e) => setAsOf(e.target.value)}
              className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
          </label>
        </header>

        {/* 보고서 */}
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden border-b border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
          {report ? (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-4 py-2 dark:border-zinc-800">
                <span className="mr-auto flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-500">
                  <Stack size={14} />
                  보고서 안의 &quot;편집하기&quot;로 직접 고칠 수도 있습니다
                </span>
                {versions.length > 1 && (
                  <label className="flex items-center gap-1 text-xs text-slate-500 dark:text-zinc-500">
                    <ClockCounterClockwise size={14} />
                    <select
                      value={
                        versions.find((v) => v.markdown === report.markdown)
                          ?.label || ""
                      }
                      onChange={(e) => restore(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-1.5 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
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
                <button
                  type="button"
                  onClick={downloadHtml}
                  className={TOOL_BTN}
                >
                  <FileHtml size={15} /> HTML
                </button>
                <button
                  type="button"
                  onClick={downloadWord}
                  disabled={!!busy}
                  className={TOOL_BTN}
                >
                  {busy === "docx" ? (
                    <CircleNotch size={15} className="animate-spin" />
                  ) : (
                    <FileDoc size={15} />
                  )}{" "}
                  Word
                </button>
                <button
                  type="button"
                  onClick={downloadPpt}
                  disabled={!!busy}
                  className={TOOL_BTN}
                >
                  {busy === "pptx" ? (
                    <CircleNotch size={15} className="animate-spin" />
                  ) : (
                    <FilePpt size={15} />
                  )}{" "}
                  PPT
                </button>
              </div>
              <iframe
                ref={iframeRef}
                title="분석보고서"
                srcDoc={srcDoc}
                sandbox="allow-scripts allow-same-origin allow-downloads allow-modals"
                className="min-h-0 w-full flex-1 bg-white"
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-slate-500 dark:text-zinc-500">
              <ChartBar size={36} className="text-sky-500" />
              <p>
                아래 채팅에 이슈를 물어보세요. 외부 기사와 사내 자료를 찾아
                관련된 부분부터 1차 안을 만듭니다.
              </p>
              <p className="text-xs">
                사내 자료는 잠금 폴더 밖의 일반 문서만 쓰고, 근거가 없는 항목은
                &quot;미확인&quot;으로 표시합니다.
              </p>
            </div>
          )}
        </section>

        {/* 채팅 */}
        <section className="flex shrink-0 flex-col bg-slate-50 dark:bg-zinc-950">
          {messages.length > 0 && (
            <div
              ref={scrollRef}
              className="max-h-[22vh] min-h-[72px] space-y-2.5 overflow-y-auto px-6 py-3"
            >
              {messages.map((m, i) => (
                <div
                  key={i}
                  className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm ${
                      m.role === "user"
                        ? "bg-sky-600 text-white"
                        : m.error
                          ? "border border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300"
                          : "border border-slate-200 bg-white dark:border-zinc-800 dark:bg-zinc-900"
                    }`}
                  >
                    {m.error && (
                      <WarningCircle size={14} className="mr-1 inline" />
                    )}
                    {m.text && <p className="whitespace-pre-wrap">{m.text}</p>}
                    {m.steps?.length > 0 && (
                      <ul className="mt-1 space-y-0.5 text-[11px] text-slate-500 dark:text-zinc-500">
                        {m.steps.map((s, k) => (
                          <li key={k} className="flex items-start gap-1">
                            {k === m.steps.length - 1 && m.pending ? (
                              <CircleNotch
                                size={12}
                                className="mt-0.5 shrink-0 animate-spin text-sky-600"
                              />
                            ) : (
                              <CheckCircle
                                size={12}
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
                      <p className="mt-1 text-[11px] text-sky-600 dark:text-sky-400">
                        반영: {m.changed.join(" · ")}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="px-6 pb-4 pt-2">
            {!running && (
              <div className="mb-2 flex flex-wrap gap-1.5">
                {hints.map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => send(h)}
                    className="rounded-full border border-slate-300 bg-white px-3 py-1 text-[11px] text-slate-600 hover:border-sky-400 hover:text-sky-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400"
                  >
                    {h}
                  </button>
                ))}
              </div>
            )}
            <div className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900">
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
                placeholder={
                  report
                    ? "고치고 싶은 부분을 말해 주세요 (예: 선택지를 1안/2안으로 나눠 줘)"
                    : "이슈를 물어보세요 (예: GS리테일 장애인 접근권 이슈 상황을 알려줘)"
                }
                className="max-h-32 min-h-[44px] flex-1 resize-none bg-transparent text-sm outline-none"
              />
              {running ? (
                <button
                  type="button"
                  onClick={stop}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold dark:border-zinc-700"
                >
                  중단
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => send()}
                  disabled={!input.trim()}
                  aria-label="보내기"
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-sky-600 text-white hover:bg-sky-700 disabled:opacity-40"
                >
                  <ArrowUp size={18} weight="bold" />
                </button>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
