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
  FolderOpen,
  UploadSimple,
  Plus,
  X,
  SidebarSimple,
  Trash,
  FileDoc,
  FileHtml,
  FilePpt,
  Stack,
  WarningCircle,
} from "@phosphor-icons/react";
import ArchiveSidebar from "@/components/ArchiveSidebar";
import useChatUploads, {
  ACCEPT_UPLOADS,
} from "@/components/WorkspaceChat/ChatContainer/DraftPanel/useChatUploads";
import { ArchiveDocPickerModal } from "@/components/WorkspaceChat/ChatContainer/DraftPanel/ExtraArchiveDocs";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import StatsChoiceCard from "./StatsChoiceCard";
import ExternalDataSources from "../Main/ExternalDataSources";
import { buildReportHtml } from "./reportHtml";
import {
  documentToHtml,
  documentToMarkdown,
  prepareHtmlForWord,
  stripRefTags,
} from "./exportUtils";

const today = () => new Date().toISOString().slice(0, 10);
const newId = () => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};
const LAST_KEY = (slug) => `analysis-last-session:${slug}`;
const when = (ms) => {
  if (!ms) return "";
  const d = new Date(ms);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay
    ? d.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString("ko-KR", { month: "numeric", day: "numeric" });
};
const TOOL_BTN =
  "flex items-center gap-1 rounded border border-slate-300 px-3 py-1.5 text-xs font-semibold disabled:opacity-50 dark:border-zinc-700";
const FIRST_HINTS = [
  "최근 편의점 업계 규제 동향과 우리 영향을 알려줘",
  "개인정보 보호 관련 법·판례 흐름을 정리해줘",
  "소비·물가 지표로 본 유통업 환경을 분석해줘",
];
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
  // 보고서 양식: null(아직 안 고름) | "module"(정해 둔 절 구조) | "free"(요청에 맞춘 표·그래프 중심)
  const [format, setFormat] = useState(null);
  const [versions, setVersions] = useState([]); // {label, markdown, title, note}
  const [busy, setBusy] = useState(null); // "docx" | "pptx"
  const iframeRef = useRef(null);
  const streamRef = useRef(null);
  const scrollRef = useRef(null);
  // 보고서와 채팅 사이 경계를 끌어 높이를 바꾼다 (값은 이 브라우저에 기억).
  const [chatHeight, setChatHeight] = useState(() => {
    const saved = Number(window.localStorage.getItem("analysis-chat-height"));
    return Number.isFinite(saved) && saved >= 140 ? saved : 300;
  });
  const [dragging, setDragging] = useState(false);
  // 이번 요청에서 직접 지정한 내부 자료 [{id, title}] — 보내면 비워지고, 서버가 다음 요청에도 이어 쓴다.
  const [pinnedDocs, setPinnedDocs] = useState([]);
  const [showPicker, setShowPicker] = useState(false);
  // 컴퓨터의 파일을 바로 올려 이번 보고서에만 쓴다 (아카이브에는 저장하지 않음).
  const chatUploads = useChatUploads(slug);
  const fileInputRef = useRef(null);
  // 왼쪽 사이드바 전체를 접어 작업 화면을 화면 가득 쓴다 (값은 브라우저에 기억).
  const [sidebarHidden, setSidebarHidden] = useState(
    () => window.localStorage.getItem("analysis-sidebar-hidden") === "1"
  );
  useEffect(() => {
    window.localStorage.setItem(
      "analysis-sidebar-hidden",
      sidebarHidden ? "1" : "0"
    );
  }, [sidebarHidden]);
  // 작성 이력 — 옆 목록에서 골라 이어 쓴다.
  const [sessionId, setSessionId] = useState(newId);
  const [sessions, setSessions] = useState([]);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  function startResize(e) {
    e.preventDefault();
    const startY = e.clientY;
    const startH = chatHeight;
    const max = Math.round(window.innerHeight * 0.75);
    setDragging(true);
    const move = (ev) =>
      setChatHeight(
        Math.min(max, Math.max(140, startH + (startY - ev.clientY)))
      );
    const up = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }
  useEffect(() => {
    if (!dragging)
      window.localStorage.setItem("analysis-chat-height", String(chatHeight));
  }, [dragging, chatHeight]);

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
            refs: evidence?.refs,
          })
        : "",
    [report?.markdown, report?.title, evidence?.refs]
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

  const historyOf = (list) =>
    list
      .filter((m) => m.text && !m.error && !m.choice && !m.formatChoice)
      .map((m) => ({
        role: m.role,
        text: m.pinned?.length
          ? `${m.text} (지정 자료: ${m.pinned.join(", ")})`
          : m.text,
      }));

  /**
   * 서버에 한 턴을 보낸다.
   * keep: 화면에 이미 있는 대화 앞부분(이 뒤에 새 답변 말풍선을 붙인다)
   * statsMode: 통계 분석을 함께 할지에 대한 사용자의 선택 (처음에는 null → 필요하면 서버가 묻는다)
   */
  function runTurn({
    message,
    keep,
    history,
    payload,
    statsMode = null,
    fmt = format,
  }) {
    const markdown = currentMarkdown();
    setRunning(true);
    setMessages([
      ...keep,
      { role: "assistant", text: "", steps: [], pending: true },
    ]);
    streamRef.current = Workspace.analysisReportChat(
      slug,
      {
        message,
        history,
        markdown,
        evidence,
        asOf,
        pinnedDocIds: payload.pinnedDocIds,
        uploadedDocs: payload.uploadedDocs,
        statsMode,
        format: fmt || "free",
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
        else if (event.type === "choice")
          // 통계 분석을 함께 할지 묻는 카드 — 고르면 같은 요청을 선택값과 함께 다시 보낸다.
          updateLast({ choice: event, choiceRequest: { message, payload } });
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

  function send(text) {
    const message = (text ?? input).trim();
    if (!message || running) return;
    const pinnedForSend = pinnedDocs;
    const uploadsForSend = chatUploads.uploads;
    const payload = {
      pinnedDocIds: pinnedForSend.map((d) => d.id),
      uploadedDocs: uploadsForSend.map((u) => ({
        title: u.title,
        text: u.text,
      })),
    };
    const userMessage = {
      role: "user",
      text: message,
      pinned:
        pinnedForSend.length || uploadsForSend.length
          ? [
              ...pinnedForSend.map((d) => d.title),
              ...uploadsForSend.map((u) => `${u.title}(올림)`),
            ]
          : undefined,
      payload,
    };
    const history = historyOf(messages);
    setInput("");
    setPinnedDocs([]);
    chatUploads.clear();
    if (!format) {
      // 처음 요청이면 양식부터 고르게 한다 — 서버는 고른 뒤에 부른다.
      setMessages([
        ...messages,
        userMessage,
        {
          role: "assistant",
          text: "어떤 양식으로 만들까요?",
          formatChoice: { message, history, payload },
        },
      ]);
      return;
    }
    runTurn({ message, keep: [...messages, userMessage], history, payload });
  }

  /** 양식 선택 버튼 — 고른 양식으로 처음 요청을 보내고, 이후 요청도 같은 양식을 쓴다. */
  function answerFormat(index, fmt) {
    if (running) return;
    const req = messages[index]?.formatChoice;
    if (!req) return;
    setFormat(fmt);
    runTurn({
      message: req.message,
      keep: messages.slice(0, index),
      history: req.history,
      payload: req.payload,
      fmt,
    });
  }

  /** 통계 분석 선택 카드에서 고른 값으로, 같은 요청을 다시 보낸다 (사용자 말풍선은 그대로 두고 답변만 바꾼다). */
  function answerStatsChoice(index, statsMode) {
    if (running) return;
    const card = messages[index];
    const req = card?.choiceRequest;
    if (!req) return;
    const keep = messages.slice(0, index); // 요청한 사용자 말풍선까지
    runTurn({
      message: req.message,
      keep,
      history: historyOf(keep.slice(0, -1)), // 사용자 말풍선 자신은 새 요청으로 따로 보낸다
      payload: req.payload,
      statsMode,
    });
  }

  function stop() {
    streamRef.current?.controller?.abort();
    updateLast({ text: "중단했습니다.", pending: false, error: true });
    setRunning(false);
  }

  // ------------------------------------------------------------ 작성 이력
  const skipSaveRef = useRef(false); // 이력을 불러온 직후의 자동 저장은 건너뛴다
  const refreshSessions = async () =>
    setSessions(await Workspace.analysisSessions.list(slug));

  const snapshot = (over = {}) => ({
    title:
      over.title ??
      report?.title ??
      messages.find((m) => m.role === "user")?.text?.slice(0, 60) ??
      "",
    asOf,
    messages: messages
      .filter((m) => !m.pending)
      .map(({ role, text, steps, changed, error, pinned, formatChoice }) => ({
        role,
        text,
        steps,
        changed,
        error,
        pinned,
        formatChoice,
      })),
    markdown: over.markdown ?? report?.markdown ?? "",
    evidence,
    format,
    versions: over.versions ?? versions,
    draftId: report?.draftId,
  });

  function applySession(id, data) {
    skipSaveRef.current = true;
    setSessionId(id);
    setMessages(data.messages || []);
    setEvidence(data.evidence || { news: [], internal: [] });
    // 양식 기록이 없는 예전 이력은 자유 양식으로 이어 쓴다.
    setFormat(data.format || (data.markdown ? "free" : null));
    setVersions(data.versions || []);
    setAsOf(data.asOf || today());
    setReport(
      data.markdown
        ? {
            markdown: data.markdown,
            title: data.title || "분석 보고서",
            draftId: data.draftId,
          }
        : null
    );
    window.localStorage.setItem(LAST_KEY(slug), id);
  }

  /** 다른 보고서로 옮기기 전에, 화면에서 손으로 고친 내용이 있으면 지금 보고서 이력에 남긴다. */
  async function flushEdits() {
    const doc = reportDoc();
    if (!report || !doc || doc.body?.getAttribute("data-dirty") !== "1") return;
    const markdown = documentToMarkdown(doc);
    const nextVersions = [
      ...versions,
      {
        label: `v${versions.length + 1}`,
        markdown,
        title: report.title,
        note: "손으로 고친 내용",
      },
    ];
    await Workspace.analysisSessions.save(
      slug,
      sessionIdRef.current,
      snapshot({ markdown, versions: nextVersions })
    );
  }

  async function openSession(id) {
    if (running || id === sessionId) return;
    await flushEdits();
    const data = await Workspace.analysisSessions.get(slug, id);
    if (!data) return showToast("이력을 불러오지 못했습니다.", "error");
    applySession(id, data);
    refreshSessions();
  }

  async function newReport() {
    if (running) return;
    await flushEdits();
    const id = newId();
    setSessionId(id);
    setMessages([]);
    setReport(null);
    setFormat(null);
    setEvidence({ news: [], internal: [] });
    setVersions([]);
    setInput("");
    window.localStorage.setItem(LAST_KEY(slug), id);
    refreshSessions();
  }

  async function removeSession(id) {
    if (running && id === sessionId) return;
    if (!window.confirm("이 작성 이력을 삭제할까요? 되돌릴 수 없습니다."))
      return;
    await Workspace.analysisSessions.remove(slug, id);
    if (id === sessionId) await newReport();
    refreshSessions();
  }

  // 처음 열 때: 목록을 읽고, 마지막으로 보던 보고서가 있으면 이어서 연다.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = await Workspace.analysisSessions.list(slug);
      if (cancelled) return;
      setSessions(list);
      const last = window.localStorage.getItem(LAST_KEY(slug));
      if (last && list.some((x) => x.id === last)) {
        const data = await Workspace.analysisSessions.get(slug, last);
        if (!cancelled && data) applySession(last, data);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // 대화·보고서·버전이 바뀌고 작업이 멈춘 뒤에 자동 저장한다.
  useEffect(() => {
    if (running || messages.length === 0) return;
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return;
    }
    const timer = setTimeout(async () => {
      await Workspace.analysisSessions.save(
        slug,
        sessionIdRef.current,
        snapshot()
      );
      window.localStorage.setItem(LAST_KEY(slug), sessionIdRef.current);
      refreshSessions();
    }, 500);
    return () => clearTimeout(timer);
  }, [messages, report, versions, evidence, running, format]);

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
        markdown: stripRefTags(documentToMarkdown(doc)),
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

  const historyPanel = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between px-1 pb-2 pt-1">
        <span className="flex items-center gap-1.5 text-xs font-bold">
          <ClockCounterClockwise size={14} /> 작성 이력
        </span>
        <button
          type="button"
          onClick={newReport}
          disabled={running}
          title="새 보고서 시작"
          className="flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold hover:border-sky-400 hover:text-sky-700 disabled:opacity-50 dark:border-zinc-700"
        >
          <Plus size={12} weight="bold" /> 새 보고서
        </button>
      </div>
      <ul className="min-h-0 flex-1 space-y-1 overflow-y-auto px-0 pb-3">
        {sessions.length === 0 && (
          <li className="px-2 py-3 text-[11px] leading-snug text-slate-500 dark:text-zinc-500">
            아직 이력이 없습니다. 질문하면 여기에 쌓이고, 다른 일을 하다
            돌아와도 이어서 쓸 수 있습니다.
          </li>
        )}
        {sessions.map((x) => (
          <li key={x.id}>
            <div
              className={`group flex items-start gap-1 rounded-lg px-2 py-2 ${
                x.id === sessionId
                  ? "bg-sky-50 dark:bg-sky-950/30"
                  : "hover:bg-slate-50 dark:hover:bg-zinc-900"
              }`}
            >
              <button
                type="button"
                onClick={() => openSession(x.id)}
                className="min-w-0 flex-1 text-left"
              >
                <span className="line-clamp-2 text-xs font-medium">
                  {x.title}
                </span>
                <span className="mt-0.5 block text-[10px] text-slate-400 dark:text-zinc-600">
                  {when(x.updatedAt)} · 대화 {x.turns}회
                  {x.hasReport ? "" : " · 보고서 없음"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => removeSession(x.id)}
                title="이력 삭제"
                className="shrink-0 rounded p-1 text-slate-400 opacity-0 hover:text-red-500 group-hover:opacity-100"
              >
                <Trash size={13} />
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900 dark:bg-zinc-950 dark:text-zinc-100">
      {!sidebarHidden && (
        <ArchiveSidebar slug={slug} middleSlot={historyPanel} />
      )}
      <div className="flex min-w-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <header className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-6 py-3 dark:border-zinc-800">
            <button
              type="button"
              onClick={() => setSidebarHidden((v) => !v)}
              title={
                sidebarHidden
                  ? "사이드바 펼치기"
                  : "사이드바 접고 화면 넓게 쓰기"
              }
              className="mr-1 flex h-7 w-7 items-center justify-center rounded border border-slate-300 text-slate-500 hover:border-sky-400 hover:text-sky-700 dark:border-zinc-700"
            >
              <SidebarSimple size={15} />
            </button>
            <ChartBar size={20} weight="bold" className="text-sky-600" />
            <h1 className="text-base font-bold">분석보고서 tool</h1>
            <span className="text-xs text-slate-500 dark:text-zinc-500">
              질문하면 1차 안이 만들어지고, 채팅으로 계속 고칩니다
            </span>
            {sidebarHidden && (
              <div className="ml-auto flex items-center gap-1.5">
                <select
                  value={sessionId}
                  onChange={(e) => openSession(e.target.value)}
                  className="max-w-[220px] rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-zinc-700 dark:bg-zinc-950"
                >
                  <option value={sessionId}>
                    {report?.title || "현재 작성 중"}
                  </option>
                  {sessions
                    .filter((x) => x.id !== sessionId)
                    .map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.title}
                      </option>
                    ))}
                </select>
                <button
                  type="button"
                  onClick={newReport}
                  disabled={running}
                  className="flex items-center gap-1 rounded border border-slate-300 px-2 py-1 text-[11px] font-semibold hover:border-sky-400 hover:text-sky-700 disabled:opacity-50 dark:border-zinc-700"
                >
                  <Plus size={12} weight="bold" /> 새 보고서
                </button>
              </div>
            )}
            <label
              className={`${sidebarHidden ? "" : "ml-auto"} flex items-center gap-1.5 text-xs text-slate-500 dark:text-zinc-500`}
            >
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
                  className={`min-h-0 w-full flex-1 bg-white ${dragging ? "pointer-events-none" : ""}`}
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
                  사내 자료는 잠금 폴더 밖의 일반 문서만 쓰고, 근거가 없는
                  항목은 &quot;미확인&quot;으로 표시합니다.
                </p>
                <div className="mt-3 w-full max-w-2xl">
                  <p className="mb-1.5 text-[11px] font-semibold text-slate-500 dark:text-zinc-400">
                    자료를 가져오는 곳
                  </p>
                  <ExternalDataSources compact />
                </div>
              </div>
            )}
          </section>

          {/* 경계 — 위아래로 끌어 보고서와 채팅의 크기를 바꾼다 */}
          {messages.length > 0 && (
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label="보고서와 채팅 크기 조절"
              title="위아래로 끌어서 크기 조절"
              onPointerDown={startResize}
              className="group flex h-2 shrink-0 cursor-row-resize items-center justify-center bg-slate-100 hover:bg-sky-100 dark:bg-zinc-900 dark:hover:bg-sky-950"
            >
              <span className="h-0.5 w-10 rounded bg-slate-300 group-hover:bg-sky-500 dark:bg-zinc-700" />
            </div>
          )}

          {/* 채팅 */}
          <section
            style={messages.length > 0 ? { height: chatHeight } : undefined}
            className="flex shrink-0 flex-col bg-slate-50 dark:bg-zinc-950"
          >
            {messages.length > 0 && (
              <div
                ref={scrollRef}
                className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-6 py-3"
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
                      {m.text && (
                        <p className="whitespace-pre-wrap">{m.text}</p>
                      )}
                      {m.pinned?.length > 0 && (
                        <p className="mt-1 flex items-start gap-1 text-[11px] opacity-90">
                          <FolderOpen size={12} className="mt-0.5 shrink-0" />
                          지정 자료: {m.pinned.join(", ")}
                        </p>
                      )}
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
                      {m.formatChoice &&
                        !format &&
                        i === messages.length - 1 && (
                          <div className="mt-2 flex flex-wrap gap-2">
                            <button
                              type="button"
                              disabled={running}
                              onClick={() => answerFormat(i, "module")}
                              title="요약 + 이슈 배경, 법령·제도·판례, 사내 연계, 당사 관계성과 리스크, 선택지 비교, 검토 체크"
                              className="rounded-lg border border-sky-300 bg-white px-3 py-1.5 text-xs font-semibold text-sky-700 hover:bg-sky-50 disabled:opacity-50 dark:border-sky-800 dark:bg-zinc-900 dark:text-sky-300"
                            >
                              모듈양식으로 만들기
                            </button>
                            <button
                              type="button"
                              disabled={running}
                              onClick={() => answerFormat(i, "free")}
                              title="요청에 맞춰 절을 정하고 표·그래프를 중심으로, 기사 외 자료도 넓게 찾습니다"
                              className="rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
                            >
                              자유양식으로 만들기
                            </button>
                          </div>
                        )}
                      {m.choice && i === messages.length - 1 && (
                        <StatsChoiceCard
                          choice={m.choice}
                          disabled={running}
                          onChoose={(mode) => answerStatsChoice(i, mode)}
                        />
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

            <div className="shrink-0 pb-4 pl-6 pr-28 pt-2">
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
              <div className="mb-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowPicker(true)}
                  disabled={running}
                  title="아카이브의 문서를 골라 이번 요청에 연결하거나, 그 문서를 분석해 내용을 추가합니다"
                  className="flex items-center gap-1 rounded-full border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold text-slate-600 hover:border-sky-400 hover:text-sky-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  <FolderOpen size={13} /> 내부 자료 지정
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={running || chatUploads.uploading}
                  title="내 컴퓨터의 파일을 바로 올려 이번 보고서에만 씁니다 (아카이브에는 저장되지 않습니다)"
                  className="flex items-center gap-1 rounded-full border border-slate-300 bg-white px-3 py-1 text-[11px] font-semibold text-slate-600 hover:border-sky-400 hover:text-sky-700 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  {chatUploads.uploading ? (
                    <CircleNotch size={13} className="animate-spin" />
                  ) : (
                    <UploadSimple size={13} />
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
                {pinnedDocs.map((d) => (
                  <span
                    key={d.id}
                    className="flex max-w-[260px] items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 text-[11px] text-sky-800 dark:bg-sky-950/50 dark:text-sky-300"
                  >
                    <span className="truncate">{d.title}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setPinnedDocs((cur) => cur.filter((x) => x.id !== d.id))
                      }
                      aria-label={`${d.title} 지정 해제`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {chatUploads.uploads.map((u) => (
                  <span
                    key={u.id}
                    className="flex max-w-[260px] items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                    title="올린 파일 — 이번 보고서에만 쓰입니다"
                  >
                    <UploadSimple size={11} className="shrink-0" />
                    <span className="truncate">{u.title}</span>
                    <button
                      type="button"
                      onClick={() => chatUploads.remove(u.id)}
                      aria-label={`${u.title} 올린 자료 해제`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
                {pinnedDocs.length > 0 && (
                  <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                    이 자료를 읽고 요청대로 반영합니다 (예: &quot;이 자료를
                    분석해 사내 연계에 추가해 줘&quot;)
                  </span>
                )}
              </div>
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!running) chatUploads.addFiles(e.dataTransfer.files);
                }}
                className="flex items-end gap-2 rounded-2xl border border-slate-300 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-900"
              >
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
                      : "이슈를 물어보세요 (예: 최근 편의점 업계 규제 동향과 우리 영향을 알려줘)"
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
      {showPicker && (
        <ArchiveDocPickerModal
          workspace={{ slug }}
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
