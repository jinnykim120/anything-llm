import { useEffect, useMemo, useRef, useState } from "react";
import {
  X,
  ArrowLeft,
  ArrowsIn,
  ArrowsOut,
  Sparkle,
  FileHtml,
  FileDoc,
  FileXls,
  FilePpt,
  Presentation,
  CircleNotch,
  PencilSimple,
  Eye,
  FolderOpen,
} from "@phosphor-icons/react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";
import DOMPurify from "@/utils/chat/purify";
import {
  draftBodyHtmlBlocks,
  downloadDraftHtml,
  extractDraftTitle,
  detectDesignRequest,
  DRAFT_ACCENT,
  slideSpecToMarkdown,
} from "./exporters";
import ScopedEditOverlay, { computeRelativeRect } from "./ScopedEditOverlay";
import { patchSlideSpec } from "./pptSlideSpecPatch";
import StatsMethodPicker from "./StatsMethodPicker";
import {
  DATA_SCOPES,
  DATA_SCOPE_LABEL,
  REPORT_TYPES,
  REPORT_TYPE_LABEL,
  PPT_TEMPLATES,
  PPT_TEMPLATE_LABEL,
  MIN_SLIDE_COUNT,
  MAX_SLIDE_COUNT,
} from "./panelConstants";
import PptSlideCard from "./PptSlideCard";
import DraftCover from "./DraftCover";
import DraftChatDock from "./DraftChatDock";
import { ExtraArchiveDocsRow, ArchiveDocPickerModal } from "./ExtraArchiveDocs";

// [auto-docu 목표 3] 검색 답변 아래에서 열리는 하단 분할 패널.
// 답변 액션줄의 "문서 작성" 버튼이 아래 이벤트를 쏘면 ChatContainer 가 이 패널을 띄운다.
export const ARCHIVE_DRAFT_EVENT = "archive-open-draft";

export function openDraftPanel({ message, sources = [], chatId = null }) {
  window.dispatchEvent(
    new CustomEvent(ARCHIVE_DRAFT_EVENT, {
      detail: { message, sources, chatId },
    })
  );
}

// 드래그로 패널 높이를 조절할 수 있게 — 마지막 높이는 기억해둔다.
const PANEL_HEIGHT_STORAGE_KEY = "archive-draft-panel-height";
const MIN_PANEL_HEIGHT = 220;

function clampPanelHeight(height) {
  const max = Math.round(window.innerHeight * 0.85);
  return Math.min(Math.max(height, MIN_PANEL_HEIGHT), max);
}

const PRIOR_TURN_CHARS = 3500; // 앞선 답변 하나에서 읽는 글자 수
const MAX_SOURCE_CHARS = 30000;

/**
 * 보고서의 근거로 쓸 내용을 만든다. 마지막 답변만이 아니라 앞선 질문·답변도 함께 넣는다
 * (보고서는 대화 전체의 결론인 경우가 많다). 마지막 답변은 잘라 내지 않는다.
 * @param {{message:string, sources:Array}} source 마지막 답변
 * @param {Array<{role:string,text:string,sources?:Array}>} thread 그 답변까지의 대화
 */
export function buildDraftSource(source, thread = [], includePrior = true) {
  // 기록에서 다시 연 보고서는 이미 합쳐진 근거를 그대로 쓴다.
  if (source.restoreRecord)
    return { message: source.message, sources: [], priorCount: 0 };
  const turns = (Array.isArray(thread) ? thread : []).filter((m) => m?.text);
  const priorUserCount = turns.filter((m) => m.role === "user").length - 1;
  if (!includePrior || priorUserCount < 1)
    return {
      message: source.message,
      sources: source.sources || [],
      priorCount: 0,
    };

  // 마지막 답변(= source.message)과 그 질문 바로 앞까지가 "앞선 대화"
  let end = turns.length;
  for (let i = turns.length - 1; i >= 0; i--)
    if (turns[i].role === "assistant" && turns[i].text === source.message) {
      end = i;
      break;
    }
  const upToAnswer = turns.slice(0, end + 1);
  const lastUserIdx = upToAnswer.map((m) => m.role).lastIndexOf("user");
  const prior = upToAnswer.slice(0, lastUserIdx);
  const lines = [];
  let n = 0;
  for (const m of prior) {
    if (m.role === "user") {
      n += 1;
      lines.push(`[질문 ${n}] ${m.text}`);
    } else lines.push(`[답변 ${n}] ${m.text.slice(0, PRIOR_TURN_CHARS)}`);
  }
  const lastQuestion = upToAnswer[lastUserIdx]?.text || "";
  const message = [
    "아래는 한 대화의 앞선 질문·답변과 마지막 질문·답변이다. 보고서는 대화 전체를 근거로 쓰고, 마지막 답변을 중심에 둔다.",
    lines.join("\n\n"),
    `[마지막 질문] ${lastQuestion}`,
    `[마지막 답변 — 보고서의 중심]\n${source.message}`,
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, MAX_SOURCE_CHARS);

  // 앞선 답변들의 출처도 함께 (같은 문서는 한 번만)
  const seen = new Set();
  const sources = [];
  for (const s of [
    ...prior.flatMap((m) => m.sources || []),
    ...(source.sources || []),
  ]) {
    const key =
      s?.doc_id || s?.id || s?.title || JSON.stringify(s).slice(0, 80);
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push(s);
  }
  return { message, sources: sources.slice(0, 60), priorCount: n };
}

const newRecordId = () => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

export default function DraftPanel({
  source,
  workspace,
  onClose,
  // [auto-docu PPT 별도 창] "이 내용으로 PPT 만들기"는 기존 분석 화면을 그대로 둔
  // 채, 그 위에 새 창을 하나 더 띄워 PPT 작업을 따로 보여준다 — 같은
  // 컴포넌트를 PPT 흐름으로 시작시켜(stacked) 다시 쓴다.
  initialOutputFormat = null,
  initialPptSourceOverride = null,
  stacked = false,
  // [문서 초안 — 대화로 고치기] 이 초안을 만들게 된 채팅 대화 전체 [{role, text}]
  threadMessages = [],
  // 이 초안이 만들어진 대화(스레드) — 기록 목록에서 이 보고서로 다시 돌아오는 데 쓴다.
  threadSlug = null,
}) {
  // [auto-docu PPT 생성 Phase 1] 무엇을 만들지부터 고른다 — "doc"(기존 문서
  // 초안 흐름) | "ppt"(새 PPT 흐름). null이면 아직 선택 전(0단계).
  const [outputFormat, setOutputFormat] = useState(initialOutputFormat);
  const [dataScope, setDataScope] = useState(null);
  const [reportType, setReportType] = useState(null);
  const [instructions, setInstructions] = useState("");
  const [generating, setGenerating] = useState(false);
  const [draft, setDraft] = useState(null); // { markdown, title, designed }
  // [대화 전체를 근거로] 마지막 답변만이 아니라 앞선 질문·답변도 함께 근거로 쓴다 (끌 수 있음).
  const [includePrior, setIncludePrior] = useState(true);
  const effectiveSource = useMemo(
    () => buildDraftSource(source, threadMessages, includePrior),
    [source, threadMessages, includePrior]
  );
  const priorAvailable = useMemo(
    () => buildDraftSource(source, threadMessages, true).priorCount,
    [source, threadMessages]
  );
  // [보고서 기록] 만들어진 보고서를 그 대화와 연결해 보관한다 — 왼쪽 기록에서 다시 열 수 있다.
  const recordIdRef = useRef(source.restoreRecord?.id || newRecordId());
  const restoredRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [exportingDocx, setExportingDocx] = useState(false);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [pptPurpose, setPptPurpose] = useState(null);
  const [slideCount, setSlideCount] = useState(8);
  const [pptInstructions, setPptInstructions] = useState("");
  const [generatingPpt, setGeneratingPpt] = useState(false);
  const [pptDraft, setPptDraft] = useState(null); // { slideSpec, title, purpose, slideCount }
  const [exportingPptx, setExportingPptx] = useState(false);
  // [auto-docu 통계분석] 마법사 단계에서 "통계분석" 보고서를 고른 경우의
  // 방법 선택 + 요청사항 — 생성되면 draft.markdown에 서술이 들어가고, 그
  // 뒤로는 기본/분석보고서와 완전히 같은 미리보기·클릭편집·내보내기를 탄다.
  const [statsMethod, setStatsMethod] = useState(null);
  const [statsInstruction, setStatsInstruction] = useState("");
  const [generatingStats, setGeneratingStats] = useState(false);
  // [auto-docu 통계분석] 근거 자료(채팅 답변)에 없는 원자료가 필요하면 파일을
  // 올려서 params 추출 LLM에게 그대로 넘긴다 — "자료 추출하기"가 이미 쓰는
  // 범용 업로드+파싱(collector, PDF·엑셀·워드·HWP 등 지원)을 그대로 재사용.
  const [statsUploadedData, setStatsUploadedData] = useState([]); // [{filename, text}]
  const [statsUploading, setStatsUploading] = useState(false);
  // [auto-docu 통계분석] 새 업로드뿐 아니라 이미 아카이브에 있는 문서도
  // 근거 자료로 고를 수 있게 — PrioritySourcesBar의 아카이브 선택과 같은
  // 패턴(검색+목록)이지만, 한 번에 여러 개를 고를 수 있는 다중 선택.
  const [statsArchiveDocs, setStatsArchiveDocs] = useState([]); // [{id, title}]
  const [showStatsArchivePicker, setShowStatsArchivePicker] = useState(false);
  // [auto-docu 문서/PPT 근거 문서 추가] 통계분석의 아카이브 선택과 같은
  // ArchiveDocPickerModal을 재사용한다 — 생성 전 단계뿐 아니라, 이미 만들어진
  // 초안/PPT를 보는 "작성중" 화면에서도 자료를 더 골라 그 자리에서 다시
  // 생성할 수 있어야 한다는 요구사항 때문에, 문서/PPT 두 흐름이 공유하는
  // 하나의 상태로 둔다(둘은 동시에 쓰이지 않음 — outputFormat으로 갈림).
  const [extraArchiveDocs, setExtraArchiveDocs] = useState([]); // [{id, title}]
  const [showExtraArchivePicker, setShowExtraArchivePicker] = useState(false);
  // [auto-docu 통계분석] 블록별 "통계 분석" 애드혹 요청 — 3a(HTML) 전용,
  // ScopedEditOverlay의 텍스트 입력 옆에 보조 버튼으로 뜬다.
  const [blockStatsMode, setBlockStatsMode] = useState(false);
  const [blockStatsMethod, setBlockStatsMethod] = useState(null);
  // [auto-docu HTML→PPT 연결] "이 내용으로 PPT 만들기" — 원본 채팅 답변
  // 대신, 지금 화면에 있는(통계분석 결과가 반영됐을 수도, 손으로 고쳤을
  // 수도 있는) draft.markdown을 PPT 생성의 근거로 쓴다.
  const [pptSourceOverride, setPptSourceOverride] = useState(
    initialPptSourceOverride
  );
  const [pptWindowSource, setPptWindowSource] = useState(null);
  const [panelHeight, setPanelHeight] = useState(() => {
    const stored = Number(localStorage.getItem(PANEL_HEIGHT_STORAGE_KEY));
    return clampPanelHeight(
      stored > 0 ? stored : Math.round(window.innerHeight * 0.5)
    );
  });
  // [auto-docu 문서 작성 전체화면] 만들기 창은 넓은 시야가 필요해서 열릴 때
  // 마다 항상 전체화면으로 시작하고, 오른쪽 상단 버튼으로 평소 크기의
  // 하단 패널(위 panelHeight/드래그 리사이즈)로 줄이거나 다시 늘릴 수 있다.
  const [fullScreen, setFullScreen] = useState(true);

  function startResize(event) {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = panelHeight;
    function onMove(moveEvent) {
      setPanelHeight(
        clampPanelHeight(startHeight - (moveEvent.clientY - startY))
      );
    }
    function onUp() {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setPanelHeight((current) => {
        localStorage.setItem(PANEL_HEIGHT_STORAGE_KEY, String(current));
        return current;
      });
    }
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  }

  const designed = !!draft?.designed;
  const accent = DRAFT_ACCENT[reportType] || DRAFT_ACCENT.basic;
  const comboLabel =
    dataScope && reportType
      ? `${DATA_SCOPE_LABEL[dataScope]} · ${REPORT_TYPE_LABEL[reportType]}`
      : null;
  const headerLabel =
    comboLabel ||
    (dataScope ? DATA_SCOPE_LABEL[dataScope] : null) ||
    (pptPurpose ? `PPT · ${PPT_TEMPLATE_LABEL[pptPurpose]}` : null);
  const displayTitle = draft
    ? extractDraftTitle(draft.markdown, draft.title)
    : "";

  // [보고서 기록] 기록에서 다시 연 경우: 저장된 보고서를 그대로 열어 이어서 고칠 수 있게 한다.
  useEffect(() => {
    const r = source.restoreRecord;
    if (!r || restoredRef.current) return;
    restoredRef.current = true;
    setOutputFormat("doc");
    setDataScope(r.dataScope);
    setReportType(r.reportType);
    setDraft({
      markdown: r.markdown,
      title: r.title,
      designed: r.designed !== false,
    });
  }, []);

  // [보고서 기록] 만들어지거나 고쳐진 보고서를 그 대화와 연결해 저장한다 (왼쪽 기록 목록에 나타남).
  useEffect(() => {
    if (!draft?.markdown || outputFormat !== "doc") return undefined;
    if (restoredRef.current) {
      restoredRef.current = false; // 방금 불러온 내용은 다시 저장하지 않는다
      return undefined;
    }
    const timer = setTimeout(async () => {
      const ok = await Workspace.draftRecords.save(
        workspace.slug,
        recordIdRef.current,
        {
          title: displayTitle || "보고서",
          threadSlug,
          markdown: draft.markdown,
          dataScope,
          reportType,
          designed: draft.designed !== false,
          sourceText: effectiveSource.message,
        }
      );
      if (ok) window.dispatchEvent(new Event("archive-draft-records-changed"));
    }, 800);
    return () => clearTimeout(timer);
  }, [draft?.markdown]);
  // [auto-docu 화면 편집 Phase 3a] 블록별 data-block-id + 원본 마크다운 위치
  // — 클릭한 블록만 스코프 잡아 대화로 수정하는 데 쓴다.
  const previewData = useMemo(() => {
    if (!draft) return { html: "", blocks: [] };
    const { html, blocks } = draftBodyHtmlBlocks(draft.markdown);
    return { html: DOMPurify.sanitize(html), blocks };
  }, [draft]);
  const previewHtml = previewData.html;
  const previewWrapperRef = useRef(null);
  const [activeBlock, setActiveBlock] = useState(null); // {id, source, startLine, endLine, rect}
  const [blockInstruction, setBlockInstruction] = useState("");
  const [revisingBlock, setRevisingBlock] = useState(false);
  const [blockUndoStack, setBlockUndoStack] = useState([]); // markdown 스냅샷 배열
  // [auto-docu PPT 화면 편집 Phase 3b] PPT 목록 미리보기 쪽의 같은 흐름 —
  // 스타일은 기존 목록 미리보기 그대로 두고, 요소별 클릭 편집만 추가한다.
  const pptPreviewWrapperRef = useRef(null);
  const [pptActiveBlock, setPptActiveBlock] = useState(null); // {id, text, rect}
  const [pptBlockInstruction, setPptBlockInstruction] = useState("");
  const [pptRevisingBlock, setPptRevisingBlock] = useState(false);

  // [auto-docu 근거 문서 추가] archiveDocsOverride가 있으면(작성중 화면에서
  // 방금 자료를 더 골라 즉시 다시 생성하는 경우) 그걸 쓰고, 없으면 현재
  // extraArchiveDocs 상태를 쓴다 — setState 직후 같은 틱에서 읽으면 옛
  // 값을 보게 되므로, 그 흐름에서는 병합된 배열을 직접 넘겨받는다.
  async function generate(archiveDocsOverride) {
    if (!dataScope || !reportType) return;
    const archiveDocsForRun = archiveDocsOverride ?? extraArchiveDocs;
    setGenerating(true);
    setDraft(null);
    setEditing(false);
    const res = await Workspace.generateDraft(workspace.slug, {
      sourceText: effectiveSource.message,
      citations: effectiveSource.sources || [],
      dataScope,
      reportType,
      instructions: instructions.trim(),
      archiveDocIds: archiveDocsForRun.map((d) => d.id),
    });
    setGenerating(false);
    if (res?.error || !res?.draft)
      return showToast(
        res?.error || "초안 생성에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
    setDraft({
      markdown: res.draft,
      title: res.title || `${comboLabel} 초안`,
      designed: detectDesignRequest(instructions),
    });
    showToast(
      res.archiveDocsUsed
        ? `초안이 생성되었습니다. 추가 자료 ${res.archiveDocsUsed}건을 반영했습니다.`
        : res.externalSourcesUsed
          ? `초안이 생성되었습니다. 외부 자료 ${res.externalSourcesUsed}건을 참고했습니다.`
          : "초안이 생성되었습니다. 필요하면 내용을 직접 수정할 수 있습니다.",
      "success"
    );
  }

  function updateDraftMarkdown(value) {
    setDraft((prev) => (prev ? { ...prev, markdown: value } : prev));
  }

  // [auto-docu 화면 편집 Phase 3a] — 직접 클릭이든 호버 라벨의 "이
  // 부분만"/"전체 블록" 선택이든 이 하나로 처리한다(id+el만 있으면 됨).
  function selectBlock(id, el) {
    if (!el || !previewWrapperRef.current) return;
    const block = previewData.blocks.find((b) => b.id === id);
    if (!block) return;
    const rect = computeRelativeRect(el, previewWrapperRef.current);
    setActiveBlock({ ...block, rect });
    setBlockInstruction("");
    setBlockStatsMode(false);
    setBlockStatsMethod(null);
  }

  function patchMarkdownBlock(markdown, block, revisedText) {
    const lines = markdown.split("\n");
    return [
      ...lines.slice(0, block.startLine),
      revisedText,
      ...lines.slice(block.endLine),
    ].join("\n");
  }

  async function reviseActiveBlock() {
    if (!activeBlock || !blockInstruction.trim() || revisingBlock) return;
    setRevisingBlock(true);
    const res = await Workspace.reviseDraftBlock(workspace.slug, {
      blockMarkdown: activeBlock.source,
      instruction: blockInstruction.trim(),
      surroundingContext: draft.markdown.slice(0, 1500),
    });
    setRevisingBlock(false);
    if (res?.error || !res?.revised) {
      showToast(
        res?.error || "수정에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
      return;
    }
    setBlockUndoStack((prev) => [...prev, draft.markdown].slice(-10));
    updateDraftMarkdown(
      patchMarkdownBlock(draft.markdown, activeBlock, res.revised)
    );
    setActiveBlock(null);
    setBlockInstruction("");
    showToast("선택한 부분을 수정했습니다.", "success");
  }

  function undoBlockEdit() {
    setBlockUndoStack((prev) => {
      if (!prev.length) return prev;
      updateDraftMarkdown(prev[prev.length - 1]);
      return prev.slice(0, -1);
    });
  }

  // [auto-docu 통계분석] "통계분석" 보고서 유형 — draft.js 대신
  // stats/analyze를 호출한다. 결과(revised 마크다운)를 그대로 draft.markdown
  // 으로 써서, 이후 미리보기/클릭편집/내보내기는 기본/분석보고서와 동일하게
  // 재사용한다(별도 렌더러를 새로 만들지 않음).
  async function generateStatsReport() {
    if (!statsMethod || !statsInstruction.trim()) return;
    setGeneratingStats(true);
    setDraft(null);
    setEditing(false);
    const res = await Workspace.runStatsAnalysis(workspace.slug, {
      instruction: statsInstruction.trim(),
      method: statsMethod,
      sourceText: effectiveSource.message,
      uploadedData: statsUploadedData,
      archiveDocIds: statsArchiveDocs.map((d) => d.id),
    });
    setGeneratingStats(false);
    if (res?.error || !res?.revised)
      return showToast(
        res?.error || "통계 분석에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
    setDraft({
      markdown: res.revised,
      title: `${res.methodLabel || "통계분석"} 결과`,
      designed: false,
      statsResult: res.result || null,
    });
    showToast(
      `${res.methodLabel} 분석이 완료되었습니다(실제 계산 기반). 필요하면 내용을 직접 수정할 수 있습니다.`,
      "success"
    );
  }

  // 블록별 애드혹 "통계 분석" — 선택한 블록 자리에 통계 서술을 끼워 넣는다.
  // patchMarkdownBlock으로 같은 라인 스플라이스 패치를 재사용한다.
  async function runBlockStatsAnalysis() {
    if (
      !activeBlock ||
      !blockStatsMethod ||
      !blockInstruction.trim() ||
      revisingBlock
    )
      return;
    setRevisingBlock(true);
    const res = await Workspace.runStatsAnalysis(workspace.slug, {
      instruction: blockInstruction.trim(),
      method: blockStatsMethod,
      sourceText: effectiveSource.message,
      surroundingContext: draft.markdown.slice(0, 1500),
    });
    setRevisingBlock(false);
    if (res?.error || !res?.revised) {
      showToast(
        res?.error || "통계 분석에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
      return;
    }
    setBlockUndoStack((prev) => [...prev, draft.markdown].slice(-10));
    updateDraftMarkdown(
      patchMarkdownBlock(draft.markdown, activeBlock, res.revised)
    );
    setActiveBlock(null);
    setBlockInstruction("");
    setBlockStatsMode(false);
    setBlockStatsMethod(null);
    showToast(`${res.methodLabel} 분석 결과를 반영했습니다.`, "success");
  }

  // [auto-docu PPT 화면 편집 Phase 3b] 기존 PPT 목록 미리보기의 요소(제목/
  // 불릿/표 셀 — 항목 단위)와 그걸 감싸는 블록 전체(불릿 목록 전체, 표
  // 전체 — 블록 단위)를 둘 다 선택할 수 있다. data-block-text는 항목 단위
  // 요소엔 그 항목 텍스트, 블록 단위 요소(ul/table)엔 blockTextFor로 만든
  // 직렬화 텍스트가 미리 박혀 있다.
  function selectPptBlock(id, el) {
    if (!el || !pptPreviewWrapperRef.current) return;
    const text = el.getAttribute("data-block-text") || "";
    const rect = computeRelativeRect(el, pptPreviewWrapperRef.current);
    setPptActiveBlock({ id, text, rect });
    setPptBlockInstruction("");
  }

  async function revisePptActiveBlock() {
    if (!pptActiveBlock || !pptBlockInstruction.trim() || pptRevisingBlock)
      return;
    setPptRevisingBlock(true);
    const res = await Workspace.reviseDraftBlock(workspace.slug, {
      blockMarkdown: pptActiveBlock.text,
      instruction: pptBlockInstruction.trim(),
    });
    setPptRevisingBlock(false);
    if (res?.error || !res?.revised) {
      showToast(
        res?.error || "수정에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
      return;
    }
    setPptDraft((prev) =>
      prev
        ? {
            ...prev,
            slideSpec: patchSlideSpec(
              prev.slideSpec,
              pptActiveBlock.id,
              res.revised
            ),
          }
        : prev
    );
    setPptActiveBlock(null);
    setPptBlockInstruction("");
    showToast("선택한 부분을 수정했습니다.", "success");
  }

  // [auto-docu 내부생성자료] 아카이빙 시 분류를 물려받을 원본 문서들.
  function archiveSourceDocIds() {
    return [
      ...new Set([
        ...(effectiveSource.sources || []).map((s) => s.doc_id).filter(Boolean),
        ...extraArchiveDocs.map((d) => d.id),
      ]),
    ];
  }

  function archiveDraftInBackground() {
    // [auto-docu 내부생성자료] 다운로드와 별개로 백그라운드에서 아카이빙 —
    // 실패해도 다운로드 자체엔 영향 없음(await 안 함).
    Workspace.archiveGenerated(workspace.slug, {
      title: draft.title,
      markdown: draft.markdown,
      kind: "draft",
      sourceDocIds: archiveSourceDocIds(),
    }).then((res) => {
      {
        const notice = Workspace.archiveNotice(
          res,
          "내부생성자료 폴더에 보관했습니다(검수 후 검색에 반영)."
        );
        if (notice) showToast(notice.message, notice.type);
      }
    });
    // [auto-docu 문서 연계성 학습] 이 답변이 여러 문서를 같이 인용했고,
    // 지금 실제로 결과물 다운로드까지 이어졌다 — "검증된 연계"로 기록한다.
    const citedDocIds = [
      ...new Set(
        (effectiveSource.sources || []).map((s) => s.doc_id).filter(Boolean)
      ),
    ];
    if (citedDocIds.length > 1)
      Workspace.recordValidatedAffinity(workspace.slug, {
        docIds: citedDocIds,
      });
  }

  function downloadHtml() {
    if (!draft) return;
    downloadDraftHtml({
      markdown: draft.markdown,
      title: draft.title,
      modeLabel: comboLabel,
      reportType,
      designed,
    });
    showToast("HTML 파일을 내려받았습니다.", "success");
    archiveDraftInBackground();
  }

  async function downloadDocx() {
    if (!draft || exportingDocx) return;
    setExportingDocx(true);
    const res = await Workspace.downloadAsDocx({
      title: extractDraftTitle(draft.markdown, draft.title),
      markdown: draft.markdown,
    });
    setExportingDocx(false);
    if (!res?.success)
      return showToast(res?.error || "DOCX 다운로드에 실패했습니다.", "error");
    showToast("DOCX 파일을 내려받았습니다.", "success");
    archiveDraftInBackground();
  }

  async function downloadXlsx() {
    if (!draft || exportingXlsx) return;
    setExportingXlsx(true);
    const res = await Workspace.downloadAsXlsx({
      title: extractDraftTitle(draft.markdown, draft.title),
      markdown: draft.markdown,
      // 통계분석은 서술뿐 아니라 실제로 계산된 수치도 시트로 함께 준다.
      extraSheets: draft.statsResult
        ? [{ name: "계산 결과", json: draft.statsResult }]
        : [],
    });
    setExportingXlsx(false);
    if (!res?.success)
      return showToast(res?.error || "XLSX 다운로드에 실패했습니다.", "error");
    showToast("XLSX 파일을 내려받았습니다.", "success");
    archiveDraftInBackground();
  }

  // [auto-docu PPT 생성 Phase 1] pptSourceOverride가 있으면(HTML→PPT 연결로
  // 넘어온 경우) 원본 채팅 답변 대신 그 문서 초안 내용을 근거로 쓴다.
  async function generatePpt(archiveDocsOverride) {
    if (!pptPurpose) return;
    const archiveDocsForRun = archiveDocsOverride ?? extraArchiveDocs;
    setGeneratingPpt(true);
    setPptDraft(null);
    const res = await Workspace.generatePptDraft(workspace.slug, {
      sourceText: pptSourceOverride || effectiveSource.message,
      citations: pptSourceOverride ? [] : effectiveSource.sources || [],
      purpose: pptPurpose,
      slideCount,
      instructions: pptInstructions.trim(),
      archiveDocIds: archiveDocsForRun.map((d) => d.id),
    });
    setGeneratingPpt(false);
    if (res?.error || !res?.slideSpec)
      return showToast(
        res?.error || "PPT 생성에 실패했습니다. 다시 시도해 주세요.",
        "error"
      );
    setPptDraft(res);
    showToast(
      res.archiveDocsUsed
        ? `PPT 초안이 생성되었습니다. 추가 자료 ${res.archiveDocsUsed}건을 반영했습니다.`
        : "PPT 초안이 생성되었습니다. 아래에서 슬라이드를 확인하세요.",
      "success"
    );
    if (res.warning) showToast(res.warning, "warning");
  }

  // [auto-docu 문서/PPT 근거 문서 추가] 두 자리(생성 전 초기 화면 / 작성중
  // 화면)에서 같은 피커를 쓴다 — 이미 초안·PPT가 있으면(작성중 화면에서
  // 연 경우) 고른 즉시 그 근거를 반영해 다시 생성하고, 아직 없으면(초기
  // 화면) 목록에만 더해두고 사용자가 직접 생성 버튼을 누르게 둔다.
  function confirmExtraArchiveDocs(docs) {
    setShowExtraArchivePicker(false);
    const merged = [...extraArchiveDocs];
    for (const d of docs) {
      if (!merged.some((x) => x.id === d.id)) merged.push(d);
    }
    setExtraArchiveDocs(merged);
    if (draft) generate(merged);
    else if (pptDraft) generatePpt(merged);
  }

  function archivePptInBackground() {
    if (!pptDraft?.slideSpec) return;
    // [auto-docu 내부생성자료] 완성된 .pptx가 아니라 그 직전까지 만든 슬라이드
    // 세부 내용(글씨)을 텍스트로 저장한다. 문서 초안과 같은 게이트 — "제안"
    // 상태로만 들어가 검수 전에는 검색에 노출되지 않는다.
    Workspace.archiveGenerated(workspace.slug, {
      title: pptDraft.title,
      markdown: slideSpecToMarkdown({
        ...pptDraft.slideSpec,
        title: pptDraft.title || pptDraft.slideSpec.title,
      }),
      kind: "ppt_draft",
      sourceDocIds: archiveSourceDocIds(),
    }).then((res) => {
      {
        const notice = Workspace.archiveNotice(
          res,
          "PPT 세부 내용(글씨)을 내부생성자료 폴더에 보관했습니다(검수 후 검색에 반영)."
        );
        if (notice) showToast(notice.message, notice.type);
      }
    });
  }

  async function downloadPptx() {
    if (!pptDraft?.slideSpec || exportingPptx) return;
    setExportingPptx(true);
    const res = await Workspace.downloadAsPptx({
      slideSpec: pptDraft.slideSpec,
    });
    setExportingPptx(false);
    if (!res?.success)
      return showToast(res?.error || "PPTX 다운로드에 실패했습니다.", "error");
    showToast("PPTX 파일을 내려받았습니다.", "success");
    archivePptInBackground();
  }

  return (
    <div
      className={
        fullScreen
          ? stacked
            ? "fixed inset-y-6 right-6 left-[300px] z-[60] flex flex-col overflow-hidden rounded-lg border border-slate-300 bg-white shadow-2xl light:bg-white dark:border-zinc-700 dark:bg-zinc-950"
            : "fixed inset-y-0 right-0 left-[276px] z-50 flex flex-col bg-white light:bg-white dark:bg-zinc-950"
          : "flex shrink-0 flex-col bg-white light:bg-white dark:bg-zinc-950"
      }
      style={fullScreen ? undefined : { height: panelHeight }}
    >
      {/* 크기 조절 핸들 — 전체화면일 땐 드래그로 줄일 대상이 없으니 숨김 */}
      {!fullScreen && !stacked && (
        <div
          onMouseDown={startResize}
          role="separator"
          aria-orientation="horizontal"
          aria-label="문서 초안 패널 크기 조절"
          className="h-1.5 shrink-0 cursor-ns-resize bg-blue-500/40 hover:bg-blue-500/70 active:bg-blue-500"
        />
      )}
      {/* 헤더 */}
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-zinc-800">
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-zinc-100">
          <Sparkle size={16} weight="fill" className="text-blue-500" />
          Reporting
          {headerLabel && (
            <span
              className="rounded-md border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
              style={{
                borderColor: `${accent.accent}40`,
                color: accent.accent,
              }}
            >
              {headerLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {draft && !generating && (
            <button
              type="button"
              onClick={() => setEditing((v) => !v)}
              className="flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-zinc-700 dark:text-zinc-300"
            >
              {editing ? (
                <>
                  <Eye size={12} /> 미리보기
                </>
              ) : (
                <>
                  <PencilSimple size={12} /> 내용 수정
                </>
              )}
            </button>
          )}
          {!stacked && (
            <button
              type="button"
              onClick={() => setFullScreen((v) => !v)}
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800"
              aria-label={fullScreen ? "전체화면 줄이기" : "전체화면으로 보기"}
              title={fullScreen ? "전체화면 줄이기" : "전체화면으로 보기"}
            >
              {fullScreen ? <ArrowsIn size={16} /> : <ArrowsOut size={16} />}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-zinc-800"
            aria-label="초안 패널 닫기"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {/* 본문 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {/* 0단계: 무엇을 만들지 선택 */}
        {!outputFormat && (
          <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              위 답변을 바탕으로 무엇을 만들까요?
            </p>
            <button
              type="button"
              onClick={() => setOutputFormat("doc")}
              className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
            >
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-zinc-100">
                <FileDoc size={15} weight="fill" className="text-blue-600" />
                문서 (보고서)
              </span>
              <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-zinc-400">
                목적/배경/현황 구조의 텍스트 보고서를 만듭니다. HTML·DOCX로
                내려받습니다.
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setPptSourceOverride(null);
                setOutputFormat("ppt");
              }}
              className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
            >
              <span className="flex items-center gap-1.5 text-sm font-semibold text-slate-800 dark:text-zinc-100">
                <Presentation
                  size={15}
                  weight="fill"
                  className="text-blue-600"
                />
                PPT (프레젠테이션)
              </span>
              <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-zinc-400">
                목적에 맞는 슬라이드 흐름으로 PPT 초안을 만듭니다. PPTX로
                내려받습니다.
              </span>
            </button>
          </div>
        )}

        {/* 1단계: 자료 범위 선택 */}
        {outputFormat === "doc" && !dataScope && (
          <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
            <button
              type="button"
              onClick={() => setOutputFormat(null)}
              className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 다른 형식 선택
            </button>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              위 답변을 바탕으로 문서를 만듭니다. 먼저 어떤 자료를 근거로 쓸지
              골라주세요.
            </p>
            {DATA_SCOPES.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setDataScope(s.key)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
              >
                <span className="block text-sm font-semibold text-slate-800 dark:text-zinc-100">
                  {s.label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-zinc-400">
                  {s.desc}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* 2단계: 문서 유형 선택 — 1단계 선택에 따라 설명이 달라진다 */}
        {dataScope && !reportType && (
          <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
            <button
              type="button"
              onClick={() => setDataScope(null)}
              className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 자료 범위 다시 선택
            </button>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              어떤 형태의 문서로 만들까요? 사실 내용은 그대로 두고 형식과 표현만
              다듬습니다.
            </p>
            {REPORT_TYPES[dataScope].map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setReportType(r.key)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
              >
                <span className="block text-sm font-semibold text-slate-800 dark:text-zinc-100">
                  {r.label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-zinc-400">
                  {r.desc}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* 3단계(통계분석): 방법 선택 + 분석 요청 */}
        {dataScope && reportType === "stats" && !draft && !generatingStats && (
          <div className="mx-auto flex max-w-5xl flex-col gap-3 py-2">
            <button
              type="button"
              onClick={() => setReportType(null)}
              className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 문서 유형 다시 선택
            </button>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              통계 방법을 고르세요. 실제 계산(scikit-learn/statsmodels)을 거친
              결과만 서술로 옮깁니다 — 방법을 모르면 "미정"을 고르면 목적에 맞춰
              자동으로 골라 줍니다.
            </p>
            <StatsMethodPicker
              selected={statsMethod}
              onSelect={setStatsMethod}
            />
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                분석 요청 사항
              </span>
              <textarea
                value={statsInstruction}
                onChange={(e) => setStatsInstruction(e.target.value)}
                rows={3}
                placeholder="예: 월별 매출과 광고비 데이터로 광고비가 매출에 미치는 영향을 분석해줘"
                className="resize-none rounded-md border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                추가 자료 업로드 (선택)
              </span>
              <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                답변 내용에 분석에 필요한 원자료가 부족하면 파일을 올려주세요
                (PDF·엑셀·워드·HWP 등 — 이번 분석에만 쓰고 아카이브에는 저장되지
                않습니다).
              </span>
              <input
                type="file"
                multiple
                disabled={statsUploading}
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  if (!files.length) return;
                  e.target.value = "";
                  setStatsUploading(true);
                  for (const file of files) {
                    const res = await Workspace.uploadExtractFile(
                      workspace.slug,
                      file
                    );
                    if (res?.error || !res?.pageContent) {
                      showToast(
                        `${file.name}: ${res?.error || "파일을 읽지 못했습니다."}`,
                        "error"
                      );
                      continue;
                    }
                    setStatsUploadedData((prev) => [
                      ...prev,
                      {
                        filename: res.title || file.name,
                        text: res.pageContent,
                      },
                    ]);
                    showToast(`${file.name}을 불러왔습니다.`, "success");
                  }
                  setStatsUploading(false);
                }}
                className="text-[11px] text-slate-500 disabled:opacity-50 dark:text-zinc-400"
              />
              {statsUploading && (
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-zinc-400">
                  <CircleNotch size={12} className="animate-spin" />
                  파일 읽는 중…
                </span>
              )}
              {statsUploadedData.length > 0 && (
                <div className="flex flex-col gap-1">
                  {statsUploadedData.map((f, idx) => (
                    <span
                      key={`${f.filename}-${idx}`}
                      className="flex items-center gap-1.5 text-[11px] text-blue-600 dark:text-blue-400"
                    >
                      {f.filename}
                      <button
                        type="button"
                        onClick={() =>
                          setStatsUploadedData((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <button
                type="button"
                onClick={() => setShowStatsArchivePicker(true)}
                className="flex w-fit items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-500 hover:border-blue-400 hover:text-blue-600 dark:border-zinc-700 dark:text-zinc-400"
              >
                <FolderOpen size={12} /> 아카이브에서 선택
              </button>
              {statsArchiveDocs.length > 0 && (
                <div className="flex flex-col gap-1">
                  {statsArchiveDocs.map((d) => (
                    <span
                      key={d.id}
                      className="flex items-center gap-1.5 text-[11px] text-violet-600 dark:text-violet-400"
                    >
                      {d.title}
                      <button
                        type="button"
                        onClick={() =>
                          setStatsArchiveDocs((prev) =>
                            prev.filter((x) => x.id !== d.id)
                          )
                        }
                        className="text-slate-400 hover:text-slate-700 dark:hover:text-zinc-200"
                      >
                        <X size={11} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </label>
            {showStatsArchivePicker && (
              <ArchiveDocPickerModal
                workspace={workspace}
                alreadyPicked={statsArchiveDocs}
                onClose={() => setShowStatsArchivePicker(false)}
                onConfirm={(docs) => {
                  setStatsArchiveDocs((prev) => {
                    const merged = [...prev];
                    for (const d of docs) {
                      if (!merged.some((x) => x.id === d.id)) merged.push(d);
                    }
                    return merged;
                  });
                  setShowStatsArchivePicker(false);
                }}
              />
            )}
            <button
              type="button"
              onClick={generateStatsReport}
              disabled={!statsMethod || !statsInstruction.trim()}
              className="flex w-fit items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkle size={14} weight="fill" /> 분석 시작
            </button>
          </div>
        )}

        {/* 3단계: 추가 요청 + 생성 */}
        {dataScope &&
          reportType &&
          reportType !== "stats" &&
          !draft &&
          !generating && (
            <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
              <button
                type="button"
                onClick={() => setReportType(null)}
                className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
              >
                <ArrowLeft size={12} /> 문서 유형 다시 선택
              </button>
              {priorAvailable > 0 && (
                <label className="flex w-fit cursor-pointer items-start gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300">
                  <input
                    type="checkbox"
                    checked={includePrior}
                    onChange={(e) => setIncludePrior(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <b>앞선 질문·답변 {priorAvailable}개도 근거에 포함</b>
                    <span className="block text-[11px] opacity-80">
                      마지막 답변만이 아니라 이 대화에서 나눈 내용 전체를 반영해
                      보고서를 만듭니다. 마지막 답변이 중심입니다.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                  추가 요청 사항 (선택)
                </span>
                <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                  기본은 텍스트 중심으로 만들어지고, "디자인 요소를
                  추가해줘"처럼 요청하면 색이 들어간 스타일로 만들어 드립니다.
                </span>
                <textarea
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  rows={4}
                  placeholder="예: 색상 강조 같은 디자인 요소를 추가해줘 / A4 1장 분량으로 / 핵심만 간결하게 / 수신처는 OO부"
                  className="resize-none rounded-md border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
              <ExtraArchiveDocsRow
                docs={extraArchiveDocs}
                onOpenPicker={() => setShowExtraArchivePicker(true)}
                onRemove={(id) =>
                  setExtraArchiveDocs((prev) => prev.filter((d) => d.id !== id))
                }
              />
              <button
                type="button"
                onClick={() => generate()}
                className="flex w-fit items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Sparkle size={14} weight="fill" /> 초안 생성
              </button>
            </div>
          )}

        {/* 통계 분석 중 */}
        {generatingStats && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500 dark:text-zinc-400">
            <CircleNotch size={22} className="animate-spin" />
            <p className="text-xs">실제 통계 계산 중입니다...</p>
          </div>
        )}

        {/* 생성 중 */}
        {generating && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500 dark:text-zinc-400">
            <CircleNotch size={22} className="animate-spin" />
            <p className="text-xs">{comboLabel} 초안을 작성하고 있습니다…</p>
            {dataScope === "answer_plus_web" && (
              <p className="text-[11px] text-slate-500 dark:text-zinc-500">
                외부 자료를 검색하고 있어 조금 더 걸릴 수 있습니다.
              </p>
            )}
          </div>
        )}

        {/* 결과: 미리보기(디자인 적용) 또는 편집 */}
        {draft && !generating && (
          <div className="mx-auto max-w-7xl">
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setEditing(false);
              }}
              className="mb-2 flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 요청 수정 / 다시 생성
            </button>
            <div className="mb-3">
              <ExtraArchiveDocsRow
                docs={extraArchiveDocs}
                onOpenPicker={() => setShowExtraArchivePicker(true)}
                onRemove={(id) =>
                  setExtraArchiveDocs((prev) => prev.filter((d) => d.id !== id))
                }
              />
            </div>

            {editing ? (
              <div className="flex flex-col gap-1.5">
                <p className="text-[11px] text-slate-500 dark:text-zinc-400">
                  마크다운으로 직접 수정합니다. 첫 줄의{" "}
                  <code className="rounded bg-slate-100 px-1 dark:bg-zinc-800">
                    #
                  </code>{" "}
                  은 제목,{" "}
                  <code className="rounded bg-slate-100 px-1 dark:bg-zinc-800">
                    ##
                  </code>{" "}
                  은 소제목입니다.
                </p>
                <textarea
                  value={draft.markdown}
                  onChange={(e) => updateDraftMarkdown(e.target.value)}
                  rows={16}
                  className="w-full resize-none rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </div>
            ) : (
              <>
                {designed && (
                  <DraftCover
                    label={comboLabel}
                    title={displayTitle}
                    accent={accent}
                  />
                )}
                <style>{`
                  .draft-preview [data-block-id] { cursor: pointer; }
                `}</style>
                <p className="mb-1.5 text-[11px] text-slate-500 dark:text-zinc-500">
                  원하는 부분에 마우스를 올리면 수정할 수 있는 범위가 보입니다.
                  목록 항목처럼 더 큰 블록에 속한 부분은 항목만 또는 전체 블록을
                  골라 수정할 수 있습니다.
                </p>
                <ScopedEditOverlay
                  containerRef={previewWrapperRef}
                  onSelect={selectBlock}
                  activeId={activeBlock?.id || null}
                  activeRect={activeBlock?.rect || null}
                  previewText={activeBlock?.source || ""}
                  value={blockInstruction}
                  onChange={setBlockInstruction}
                  onSubmit={
                    blockStatsMode ? runBlockStatsAnalysis : reviseActiveBlock
                  }
                  submitting={revisingBlock}
                  onClose={() => {
                    setActiveBlock(null);
                    setBlockStatsMode(false);
                    setBlockStatsMethod(null);
                  }}
                  submitLabel={blockStatsMode ? "분석 실행" : "수정"}
                  submitDisabled={blockStatsMode && !blockStatsMethod}
                  placeholder={
                    blockStatsMode
                      ? "예: 월별 매출 추세를 분석해줘"
                      : "예: 더 간결하게"
                  }
                  extraButton={{
                    label: blockStatsMode ? "일반 수정으로" : "통계 분석",
                    onClick: () => setBlockStatsMode((v) => !v),
                    active: blockStatsMode,
                  }}
                  extraContent={
                    blockStatsMode && (
                      <StatsMethodPicker
                        selected={blockStatsMethod}
                        onSelect={setBlockStatsMethod}
                      />
                    )
                  }
                >
                  <div
                    className={`draft-preview rounded-lg border border-slate-200 bg-white px-5 py-4 text-sm leading-7 text-slate-800 ${
                      designed ? "designed rounded-t-none border-t-0" : ""
                    }`}
                    style={
                      designed
                        ? {
                            "--accent": accent.accent,
                            "--accent-soft": accent.accentSoft,
                            "--accent-dark": accent.accentDark,
                          }
                        : undefined
                    }
                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                  />
                </ScopedEditOverlay>
                {blockUndoStack.length > 0 && !activeBlock && (
                  <button
                    type="button"
                    onClick={undoBlockEdit}
                    className="mt-2 flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
                  >
                    <ArrowLeft size={11} /> 방금 수정 취소
                  </button>
                )}
              </>
            )}
            <DraftChatDock
              workspace={workspace}
              markdown={draft.markdown}
              startTurn={(payload, onEvent) =>
                Workspace.draftChat(
                  workspace.slug,
                  {
                    ...payload,
                    dataScope,
                    reportType,
                    threadMessages,
                    sourceText: effectiveSource.message,
                  },
                  onEvent
                )
              }
              onApply={(event) => {
                setDraft((prev) =>
                  prev ? { ...prev, markdown: event.markdown } : prev
                );
                setActiveBlock(null);
                setBlockUndoStack([]);
              }}
            />
          </div>
        )}

        {/* PPT 1단계: 목적 선택 */}
        {outputFormat === "ppt" && !pptPurpose && (
          <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
            <button
              type="button"
              onClick={() => setOutputFormat(null)}
              className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 다른 형식 선택
            </button>
            <p className="text-xs text-slate-500 dark:text-zinc-400">
              어떤 목적의 PPT인가요? 목적에 맞는 슬라이드 흐름으로 초안을
              만듭니다.
            </p>
            {pptSourceOverride && (
              <p className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] text-blue-700 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300">
                방금 만든 문서 초안 내용을 근거로 사용합니다(원본 채팅 답변
                대신).
              </p>
            )}
            {PPT_TEMPLATES.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setPptPurpose(t.key)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
              >
                <span className="block text-sm font-semibold text-slate-800 dark:text-zinc-100">
                  {t.label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-4 text-slate-500 dark:text-zinc-400">
                  {t.desc}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* PPT 2단계: 페이지 수 + 추가 요청 + 생성 */}
        {outputFormat === "ppt" &&
          pptPurpose &&
          !pptDraft &&
          !generatingPpt && (
            <div className="mx-auto flex max-w-xl flex-col gap-3 py-2">
              <button
                type="button"
                onClick={() => setPptPurpose(null)}
                className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
              >
                <ArrowLeft size={12} /> 목적 다시 선택
              </button>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                  페이지 수 (표지 제외)
                </span>
                <input
                  type="number"
                  min={MIN_SLIDE_COUNT}
                  max={MAX_SLIDE_COUNT}
                  value={slideCount}
                  onChange={(e) =>
                    setSlideCount(
                      Math.min(
                        MAX_SLIDE_COUNT,
                        Math.max(
                          MIN_SLIDE_COUNT,
                          Number(e.target.value) || MIN_SLIDE_COUNT
                        )
                      )
                    )
                  }
                  className="w-24 rounded-md border border-slate-200 bg-white px-3 py-2 text-xs text-slate-800 outline-none focus:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
                <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                  {MIN_SLIDE_COUNT}~{MAX_SLIDE_COUNT}장 사이로 조절할 수
                  있습니다.
                </span>
              </label>
              {priorAvailable > 0 && (
                <label className="flex w-fit cursor-pointer items-start gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800 dark:border-blue-900 dark:bg-blue-950/30 dark:text-blue-300">
                  <input
                    type="checkbox"
                    checked={includePrior}
                    onChange={(e) => setIncludePrior(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    <b>앞선 질문·답변 {priorAvailable}개도 근거에 포함</b>
                    <span className="block text-[11px] opacity-80">
                      마지막 답변만이 아니라 이 대화에서 나눈 내용 전체를 반영해
                      보고서를 만듭니다. 마지막 답변이 중심입니다.
                    </span>
                  </span>
                </label>
              )}
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-slate-600 dark:text-zinc-300">
                  추가 요청 사항 (선택)
                </span>
                <span className="text-[11px] text-slate-500 dark:text-zinc-500">
                  페이지별로 꼭 들어갔으면 하는 내용이나 흐름을 적어주세요.
                </span>
                <textarea
                  value={pptInstructions}
                  onChange={(e) => setPptInstructions(e.target.value)}
                  rows={4}
                  placeholder="예: 표지 다음에 배경 슬라이드를 먼저 넣어줘 / 3번째 슬라이드는 표로 정리해줘"
                  className="resize-none rounded-md border border-slate-200 bg-white px-3 py-2 text-xs leading-5 text-slate-800 outline-none focus:border-blue-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                />
              </label>
              <ExtraArchiveDocsRow
                docs={extraArchiveDocs}
                onOpenPicker={() => setShowExtraArchivePicker(true)}
                onRemove={(id) =>
                  setExtraArchiveDocs((prev) => prev.filter((d) => d.id !== id))
                }
              />
              <button
                type="button"
                onClick={() => generatePpt()}
                className="flex w-fit items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <Sparkle size={14} weight="fill" /> PPT 초안 생성
              </button>
            </div>
          )}

        {/* PPT 생성 중 */}
        {generatingPpt && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-500 dark:text-zinc-400">
            <CircleNotch size={22} className="animate-spin" />
            <p className="text-xs">
              {PPT_TEMPLATE_LABEL[pptPurpose]} PPT 초안을 작성하고 있습니다…
            </p>
          </div>
        )}

        {/* PPT 결과: 슬라이드별 구조화 미리보기 */}
        {pptDraft && !generatingPpt && (
          <div className="mx-auto flex max-w-7xl flex-col gap-3">
            <button
              type="button"
              onClick={() => setPptDraft(null)}
              className="flex w-fit items-center gap-1 text-[11px] text-slate-500 hover:text-slate-800 dark:hover:text-zinc-200"
            >
              <ArrowLeft size={12} /> 요청 수정 / 다시 생성
            </button>
            <ExtraArchiveDocsRow
              docs={extraArchiveDocs}
              onOpenPicker={() => setShowExtraArchivePicker(true)}
              onRemove={(id) =>
                setExtraArchiveDocs((prev) => prev.filter((d) => d.id !== id))
              }
            />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-zinc-100">
              {pptDraft.title}
            </h3>
            <p className="text-[11px] text-slate-500 dark:text-zinc-500">
              원하는 부분에 마우스를 올리면 수정할 수 있는 범위가 보입니다. 불릿
              하나/표 칸 하나만, 또는 불릿 목록 전체/표 전체를 골라 수정할 수
              있습니다.
            </p>
            <style>{`
              .ppt-list-preview [data-block-id] { cursor: pointer; }
            `}</style>
            <ScopedEditOverlay
              containerRef={pptPreviewWrapperRef}
              className="ppt-list-preview flex flex-col gap-3"
              onSelect={selectPptBlock}
              activeId={pptActiveBlock?.id || null}
              activeRect={pptActiveBlock?.rect || null}
              previewText={pptActiveBlock?.text || ""}
              value={pptBlockInstruction}
              onChange={setPptBlockInstruction}
              onSubmit={revisePptActiveBlock}
              submitting={pptRevisingBlock}
              onClose={() => setPptActiveBlock(null)}
            >
              {pptDraft.slideSpec.slides.map((slide, i) => (
                <PptSlideCard key={i} slide={slide} index={i} />
              ))}
            </ScopedEditOverlay>
          </div>
        )}
      </div>

      {/* 다운로드 바 */}
      {draft && !generating && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 py-2.5 pl-4 pr-32 dark:border-zinc-800">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
            내보내기
          </span>
          <button
            type="button"
            onClick={downloadHtml}
            className="flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <FileHtml size={15} weight="fill" /> HTML 다운로드
          </button>
          <button
            type="button"
            onClick={downloadDocx}
            disabled={exportingDocx}
            className="flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
          >
            {exportingDocx ? (
              <CircleNotch size={15} className="animate-spin" />
            ) : (
              <FileDoc size={15} weight="fill" />
            )}
            DOCX 다운로드
          </button>
          {draft.statsResult && (
            <button
              type="button"
              onClick={downloadXlsx}
              disabled={exportingXlsx}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
            >
              {exportingXlsx ? (
                <CircleNotch size={15} className="animate-spin" />
              ) : (
                <FileXls size={15} weight="fill" />
              )}
              XLSX 다운로드
            </button>
          )}
          <button
            type="button"
            onClick={() => setPptWindowSource(draft.markdown)}
            className="ml-auto flex items-center gap-1.5 rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:border-blue-400 hover:text-blue-600 dark:border-zinc-700 dark:text-zinc-300"
          >
            <Presentation size={15} weight="fill" /> 이 내용으로 PPT 만들기
          </button>
        </div>
      )}
      {pptDraft && !generatingPpt && (
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 py-2.5 pl-4 pr-32 dark:border-zinc-800">
          <span className="text-[11px] font-medium text-slate-500 dark:text-zinc-400">
            내보내기
          </span>
          <button
            type="button"
            onClick={downloadPptx}
            disabled={exportingPptx}
            className="flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {exportingPptx ? (
              <CircleNotch size={15} className="animate-spin" />
            ) : (
              <FilePpt size={15} weight="fill" />
            )}
            PPTX 다운로드
          </button>
        </div>
      )}
      {pptWindowSource && (
        <DraftPanel
          source={source}
          workspace={workspace}
          onClose={() => setPptWindowSource(null)}
          initialOutputFormat="ppt"
          initialPptSourceOverride={pptWindowSource}
          stacked
        />
      )}
      {showExtraArchivePicker && (
        <ArchiveDocPickerModal
          workspace={workspace}
          alreadyPicked={extraArchiveDocs}
          onClose={() => setShowExtraArchivePicker(false)}
          onConfirm={confirmExtraArchiveDocs}
        />
      )}
    </div>
  );
}
