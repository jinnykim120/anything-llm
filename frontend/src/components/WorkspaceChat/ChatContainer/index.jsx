import { useState, useEffect, useContext, useRef, useCallback } from "react";
import ChatHistory from "./ChatHistory";
import InsightButton from "@/components/WorkspaceChat/InsightButton";
import { CLEAR_ATTACHMENTS_EVENT, DndUploaderContext } from "./DnDWrapper";
import PromptInput, {
  PROMPT_INPUT_EVENT,
  PROMPT_INPUT_ID,
} from "./PromptInput";
import Workspace from "@/models/workspace";
import handleChat, { ABORT_STREAM_EVENT } from "@/utils/chat";
import { isMobile } from "react-device-detect";
import { SidebarMobileHeader } from "../../Sidebar";
import { useNavigate, useSearchParams } from "react-router-dom";
import { v4 } from "uuid";
import handleSocketResponse, {
  websocketURI,
  AGENT_SESSION_END,
  AGENT_SESSION_START,
  agentEventLoadingState,
  setAgentSessionActive,
  setAgentSessionSocket,
} from "@/utils/chat/agent";
import DnDFileUploaderWrapper from "./DnDWrapper";
import SpeechRecognition, {
  useSpeechRecognition,
} from "react-speech-recognition";
import { ChatTooltips } from "./ChatTooltips";
import { MetricsProvider } from "./ChatHistory/HistoricalMessage/Actions/RenderMetrics";
import useChatContainerQuickScroll from "@/hooks/useChatContainerQuickScroll";
import { PENDING_HOME_MESSAGE } from "@/utils/constants";
import { clearPromptInputDraft } from "@/hooks/usePromptInputStorage";
import { safeJsonParse } from "@/utils/request";
import { useTranslation } from "react-i18next";
import paths from "@/utils/paths";
import QuickActions from "@/components/lib/QuickActions";
import SuggestedMessages from "@/components/lib/SuggestedMessages";
import ChatSettingsMenu from "./ChatSettingsMenu";
import WorkspaceModelPicker from "./WorkspaceModelPicker";
import { ChatSidebarProvider } from "./ChatSidebar";
import SourcesSidebar from "./SourcesSidebar";
import MemoriesSidebar from "./MemoriesSidebar";
import ActiveGenerationGuard from "./ActiveGenerationGuard";
import DraftPanel, { ARCHIVE_DRAFT_EVENT } from "./DraftPanel";
import ExtractDataModal from "./ExtractDataModal";
import PrioritySourcesBar from "./PrioritySourcesBar";
import SearchScopeBadge from "@/components/NexusAccess/SearchScopeBadge";

function archiveScopeLabel(scope) {
  return scope === "전체" ? "전체 문서" : `${scope} 아카이브`;
}

export default function ChatContainer({
  workspace,
  threadSlug = null,
  knownHistory = [],
}) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  const [loadingResponse, setLoadingResponse] = useState(false);
  const [chatHistory, setChatHistory] = useState(knownHistory);
  const [socketId, setSocketId] = useState(null);
  const [websocket, setWebsocket] = useState(null);
  const { files, parseAttachments } = useContext(DndUploaderContext);
  const { chatHistoryRef } = useChatContainerQuickScroll();
  const pendingMessageChecked = useRef(false);
  const pendingResetRef = useRef(false);
  const activeThreadSlug = threadSlug;
  const [archiveScope, setArchiveScope] = useState(
    () => localStorage.getItem("archive-scope") || "전체"
  );
  const [archiveSearchMode, setArchiveSearchMode] = useState(
    workspace?.vectorSearchMode || "default"
  );
  // [auto-docu 목표 3] 답변을 근거로 문서 초안을 작성하는 하단 분할 패널.
  const [draftSource, setDraftSource] = useState(null);
  // [auto-docu 자료 추출하기] 채팅 답변과 무관한 독립 기능이라 draftSource
  // 같은 이벤트 패턴 없이 그냥 불/끄기 상태로 관리한다.
  const [showExtractData, setShowExtractData] = useState(false);
  // [auto-docu 외부검색] "내부 자료만" / "내부 + 외부 자료" — 다음 보낼
  // 메시지 하나에 대한 선택. 기본은 내부만(지금까지의 동작과 동일).
  const [webSearchEnabled, setWebSearchEnabled] = useState(false);

  const isEmpty =
    chatHistory.length === 0 && !sessionStorage.getItem(PENDING_HOME_MESSAGE);
  const isArchive = workspace?.slug === "archive-full";

  useEffect(() => {
    function handleArchiveScopeChange(event) {
      setArchiveScope(event.detail?.scope || "전체");
    }

    window.addEventListener("archive-scope-changed", handleArchiveScopeChange);
    const handleSearchModeChange = (event) => {
      setArchiveSearchMode(event.detail?.mode || "default");
    };
    window.addEventListener(
      "archive-search-mode-changed",
      handleSearchModeChange
    );
    return () => {
      window.removeEventListener(
        "archive-scope-changed",
        handleArchiveScopeChange
      );
      window.removeEventListener(
        "archive-search-mode-changed",
        handleSearchModeChange
      );
    };
  }, []);

  // [auto-docu 목표 3] "이 답변으로 문서 작성" 버튼이 쏘는 이벤트를 받아
  // 하단 분할 패널을 연다.
  useEffect(() => {
    function handleOpenDraft(event) {
      setDraftSource(event.detail || null);
    }
    window.addEventListener(ARCHIVE_DRAFT_EVENT, handleOpenDraft);
    return () =>
      window.removeEventListener(ARCHIVE_DRAFT_EVENT, handleOpenDraft);
  }, []);

  useEffect(() => {
    // 기록에서 다시 연 보고서는, 같은 대화로 들어온 경우에는 닫지 않는다
    // (대화 주소가 뒤늦게 확정되면서 이 효과가 한 번 더 도는 경우가 있다).
    setDraftSource((current) =>
      current?.restoreRecord &&
      current.restoreRecord.threadSlug === activeThreadSlug
        ? current
        : null
    );
  }, [workspace?.slug, activeThreadSlug]);

  // [보고서 기록] 왼쪽 기록에서 "?draft=<id>" 링크로 들어오면, 저장된 보고서를 그 자리에서 다시 연다.
  const [searchParams, setSearchParams] = useSearchParams();
  const draftParam = searchParams.get("draft");
  // 주소의 ?draft 는 보고서를 닫을 때 지운다 — 대화 화면이 다시 그려져도(스레드가 뒤늦게 확정되는 경우)
  // 주소를 보고 보고서를 다시 열 수 있다.
  const clearDraftParam = useCallback(
    () =>
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("draft");
          return next;
        },
        { replace: true }
      ),
    [setSearchParams]
  );
  useEffect(() => {
    if (!draftParam || !workspace?.slug) return undefined;
    let cancelled = false;
    (async () => {
      const record = await Workspace.draftRecords.get(
        workspace.slug,
        draftParam
      );
      if (cancelled) return;
      if (record)
        setDraftSource({
          message: record.sourceText || "",
          sources: [],
          restoreRecord: { ...record, id: draftParam },
        });
      else clearDraftParam();
    })();
    return () => {
      cancelled = true;
    };
  }, [draftParam, workspace?.slug]);

  /**
   * Keep chat history bottom-padding in sync with the prompt input's
   * actual rendered height so expanding input never covers messages.
   */
  useEffect(() => {
    if (isEmpty) return;
    const wrapper = document.getElementById("prompt-input-wrapper");
    const chatEl = document.getElementById("chat-history");
    if (!wrapper || !chatEl) return;

    const observer = new ResizeObserver(([entry]) => {
      const inputHeight =
        entry.borderBoxSize?.[0]?.blockSize ?? entry.target.offsetHeight;
      chatEl.style.paddingBottom = `${inputHeight}px`;
    });
    observer.observe(wrapper);
    return () => observer.disconnect();
  }, [isEmpty]);

  const { listening, resetTranscript } = useSpeechRecognition({
    clearTranscriptOnListen: true,
  });

  /**
   * Emit an update to the state of the prompt input without directly
   * passing a prop in so that it does not re-render constantly.
   * @param {string} messageContent - The message content to set
   * @param {'replace' | 'append'} writeMode - Replace current text or append to existing text (default: replace)
   */
  function setMessageEmit(messageContent = "", writeMode = "replace") {
    window.dispatchEvent(
      new CustomEvent(PROMPT_INPUT_EVENT, {
        detail: { messageContent, writeMode },
      })
    );
  }

  const handleSubmit = async (event) => {
    event.preventDefault();
    const currentMessage =
      document.getElementById(PROMPT_INPUT_ID)?.value || "";
    if (!currentMessage) return false;

    // Clear the localStorage draft for this thread/workspace so that if the
    // PromptInput remounts (empty→chat transition), it won't restore stale text
    clearPromptInputDraft(activeThreadSlug ?? workspace.slug);

    // If we're on a bare workspace route (no thread) and no chats exist yet,
    // create a new thread and navigate to it — mimicking Home page behavior.
    if (!activeThreadSlug && chatHistory.length === 0) {
      const { thread } = await Workspace.threads.new(workspace.slug);
      if (thread) {
        window.dispatchEvent(new Event("archive-thread-created"));
        sessionStorage.setItem(
          PENDING_HOME_MESSAGE,
          JSON.stringify({
            message: currentMessage,
            attachments: parseAttachments(),
          })
        );
        navigate(paths.workspace.thread(workspace.slug, thread.slug));
        return;
      }
    }

    const prevChatHistory = [
      ...chatHistory,
      {
        content: currentMessage,
        role: "user",
        attachments: parseAttachments(),
      },
      {
        content: "",
        role: "assistant",
        pending: true,
        userMessage: currentMessage,
        webSearch: webSearchEnabled,
        animate: true,
      },
    ];

    if (listening) {
      endSTTSession();
    }
    setChatHistory(prevChatHistory);
    setMessageEmit("");
    setLoadingResponse(true);
  };

  function endSTTSession() {
    SpeechRecognition.stopListening();
    resetTranscript();
  }

  const sendCommandRef = useRef(null);

  /**
   * Send a command to the LLM prompt input.
   * @param {Object} options - Arguments to send to the LLM
   * @param {string} options.text - The text to send to the LLM
   * @param {boolean} options.autoSubmit - Determines if the text should be sent immediately or if it should be added to the message state (default: false)
   * @param {Object[]} options.history - The history of the chat prior to this message for overriding the current chat history
   * @param {Object[import("./DnDWrapper").Attachment]} options.attachments - The attachments to send to the LLM for this message
   * @param {'replace' | 'append' | 'prepend'} options.writeMode - Replace current text or append to existing text (default: replace)
   * @returns {void}
   */
  const sendCommand = async ({
    text = "",
    autoSubmit = false,
    history = [],
    attachments = [],
    writeMode = "replace",
  } = {}) => {
    // If we are not auto-submitting, we can just emit the text to the prompt input.
    if (!autoSubmit) {
      setMessageEmit(text, writeMode);
      return;
    }

    if (writeMode === "prepend") {
      const currentText = document.getElementById(PROMPT_INPUT_ID)?.value ?? "";
      text = currentText + " " + text;
    }

    // If we are auto-submitting in append mode
    // than we need to update text with whatever is in the prompt input + the text we are sending.
    // @note: `message` will not work here since it is not updated yet.
    // If text is still empty, after this, then we should just return.
    if (writeMode === "append") {
      const currentText = document.getElementById(PROMPT_INPUT_ID)?.value ?? "";
      text = currentText + text;
    }

    if (!text || text === "") return false;

    // If on a bare workspace route with no thread and no chat yet, create a
    // virtual thread and navigate — same as handleSubmit does.
    if (!activeThreadSlug && chatHistory.length === 0 && history.length === 0) {
      const { thread } = await Workspace.threads.new(workspace.slug);
      if (thread) {
        window.dispatchEvent(new Event("archive-thread-created"));
        sessionStorage.setItem(
          PENDING_HOME_MESSAGE,
          JSON.stringify({ message: text, attachments })
        );
        navigate(paths.workspace.thread(workspace.slug, thread.slug));
        return;
      }
    }

    // Clear the localStorage draft so that if the PromptInput remounts
    // (e.g. /reset causing empty→chat or chat→empty transitions),
    // it won't restore stale text.
    clearPromptInputDraft(activeThreadSlug ?? workspace.slug);

    // If we are auto-submitting
    // Then we can replace the current text since this is not accumulating.
    let prevChatHistory;
    if (history.length > 0) {
      // use pre-determined history chain.
      prevChatHistory = [
        ...history,
        {
          content: "",
          role: "assistant",
          pending: true,
          userMessage: text,
          attachments,
          webSearch: webSearchEnabled,
          animate: true,
        },
      ];
    } else {
      prevChatHistory = [
        ...chatHistory,
        {
          content: text,
          role: "user",
          attachments,
        },
        {
          content: "",
          role: "assistant",
          pending: true,
          userMessage: text,
          attachments,
          webSearch: webSearchEnabled,
          animate: true,
        },
      ];
    }

    setChatHistory(prevChatHistory);
    setMessageEmit("");
    setLoadingResponse(true);
  };

  sendCommandRef.current = sendCommand;
  const chatHistoryRef2 = useRef(chatHistory);
  chatHistoryRef2.current = chatHistory;

  const regenerateAssistantMessage = useCallback(
    (chatId) => {
      const filteredHistory = chatHistoryRef2.current.slice(0, -1);
      const lastUserMessage = filteredHistory.findLast(
        (msg) => msg.role === "user"
      );
      Workspace.deleteChats(workspace.slug, [chatId])
        .then(() =>
          sendCommandRef.current({
            text: lastUserMessage.content,
            autoSubmit: true,
            history: filteredHistory,
            attachments: lastUserMessage?.attachments,
          })
        )
        .catch((e) => console.error(e));
    },
    [workspace.slug]
  );

  useEffect(() => {
    if (pendingMessageChecked.current || !workspace?.slug) return;
    pendingMessageChecked.current = true;

    const pending = safeJsonParse(sessionStorage.getItem(PENDING_HOME_MESSAGE));
    if (pending?.message) {
      setTimeout(() => {
        sessionStorage.removeItem(PENDING_HOME_MESSAGE);
        sendCommand({
          text: pending.message,
          attachments: pending.attachments || [],
          autoSubmit: true,
        });
      }, 100);
    }
  }, [workspace?.slug]);

  useEffect(() => {
    async function fetchReply() {
      const promptMessage =
        chatHistory.length > 0 ? chatHistory[chatHistory.length - 1] : null;
      const remHistory = chatHistory.length > 0 ? chatHistory.slice(0, -1) : [];
      var _chatHistory = [...remHistory];

      // Override hook for new messages to now go to agents until the connection closes
      if (!!websocket) {
        if (!promptMessage || !promptMessage?.userMessage) return false;

        // Session start re-triggers this effect (setLoadingResponse(true) in
        // handleWSS) while the socket is still CONNECTING. The server already
        // begins working on the invocation prompt itself on connect, so there
        // is no feedback to relay yet - sending here would both throw
        // (InvalidStateError) and duplicate the opening prompt.
        if (websocket.readyState !== WebSocket.OPEN) return;

        const attachments = promptMessage?.attachments ?? parseAttachments();
        window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));
        websocket.send(
          JSON.stringify({
            type: "awaitingFeedback",
            feedback: promptMessage?.userMessage,
            attachments,
          })
        );

        // /reset during an active agent session should end the session AND
        // clear the chat in a single action. The send above triggers the
        // server to abort the agent and close the socket; fall through to the
        // /reset flow below which resets memory + clears chat history.
        if (promptMessage.userMessage.trim() !== "/reset") return;
        pendingResetRef.current = true;
      }

      if (!promptMessage || !promptMessage?.userMessage) return false;

      // If running and edit or regeneration, this history will already have attachments
      // so no need to parse the current state.
      const attachments = promptMessage?.attachments ?? parseAttachments();
      window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));

      await Workspace.multiplexStream({
        workspaceSlug: workspace.slug,
        threadSlug: activeThreadSlug,
        prompt: promptMessage.userMessage,
        chatHandler: (chatResult) =>
          handleChat(
            chatResult,
            setLoadingResponse,
            setChatHistory,
            remHistory,
            _chatHistory,
            setSocketId
          ),
        attachments,
        webSearch: !!promptMessage.webSearch,
      });
      return;
    }
    loadingResponse === true && fetchReply();
  }, [loadingResponse, chatHistory, workspace]);

  // TODO: Simplify this WSS stuff
  useEffect(() => {
    let socket = null;
    let onAbortStream = null;

    function removeAbortListener() {
      if (!onAbortStream) return;
      window.removeEventListener(ABORT_STREAM_EVENT, onAbortStream);
      onAbortStream = null;
    }

    function handleWSS() {
      try {
        if (!socketId || !!websocket) return;
        socket = new WebSocket(
          `${websocketURI()}/api/agent-invocation/${socketId}`
        );
        socket.supportsAgentStreaming = false;

        onAbortStream = () => {
          setAgentSessionActive(false);
          setAgentSessionSocket(null);
          window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
          socket?.close();
        };
        window.addEventListener(ABORT_STREAM_EVENT, onAbortStream);

        socket.addEventListener("message", (event) => {
          try {
            // Keep the stop generation button visible for the entire
            // execution loop - only swap back to the send button when the
            // agent pauses to wait on the user. Passive bookkeeping events
            // (null) leave the loading state as-is.
            const data = safeJsonParse(event.data, null);
            const loadingState = agentEventLoadingState(data);
            if (loadingState !== null) setLoadingResponse(loadingState);
            handleSocketResponse(socket, event, setChatHistory);
          } catch {
            console.error("Failed to parse data");
            setAgentSessionActive(false);
            window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
            setLoadingResponse(false);
            socket.close();
          }
        });

        socket.addEventListener("close", (_event) => {
          removeAbortListener();
          setAgentSessionActive(false);
          setAgentSessionSocket(null);
          window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
          // When the close was triggered by /reset, skip the "Agent session
          // complete." status - the pending /reset flow will clear history.
          if (pendingResetRef.current) {
            pendingResetRef.current = false;
          } else {
            setChatHistory((prev) => [
              ...prev.filter((msg) => !!msg.content),
              {
                uuid: v4(),
                type: "statusResponse",
                content: "Agent session complete.",
                role: "assistant",
                sources: [],
                closed: true,
                error: null,
                animate: false,
                pending: false,
              },
            ]);
          }
          setLoadingResponse(false);
          setWebsocket(null);
          setSocketId(null);
        });
        setWebsocket(socket);
        setAgentSessionActive(true);
        setAgentSessionSocket(socket);
        // The agent immediately begins working on the prompt that opened
        // this session, so restore the loading state that the closing
        // "Swapping over to agent chat" statusResponse cleared.
        setLoadingResponse(true);
        window.dispatchEvent(new CustomEvent(AGENT_SESSION_START));
        window.dispatchEvent(new CustomEvent(CLEAR_ATTACHMENTS_EVENT));
      } catch (e) {
        setChatHistory((prev) => [
          ...prev.filter((msg) => !!msg.content),
          {
            uuid: v4(),
            type: "abort",
            content: e.message,
            role: "assistant",
            sources: [],
            closed: true,
            error: e.message,
            animate: false,
            pending: false,
          },
        ]);
        setLoadingResponse(false);
        setWebsocket(null);
        setSocketId(null);
      }
    }
    handleWSS();

    return () => {
      removeAbortListener();
      if (socket) {
        setAgentSessionActive(false);
        window.dispatchEvent(new CustomEvent(AGENT_SESSION_END));
        socket.close();
      }
    };
  }, [socketId]);

  if (isEmpty) {
    return (
      <ChatSidebarProvider>
        <div
          style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
          className="relative flex md:ml-[2px] md:mr-[16px] md:my-[16px] w-full h-full z-[2]"
        >
          {!isArchive && (
            <ChatSettingsMenu
              history={chatHistory}
              workspace={workspace}
              threadSlug={activeThreadSlug}
            />
          )}
          <div
            className={`relative h-full min-w-0 flex-1 w-full overflow-hidden border-none light:border-solid light:border light:border-theme-modal-border md:rounded-[16px] ${isArchive ? "bg-zinc-900/90 light:bg-white/90" : "bg-zinc-900 light:bg-white"}`}
          >
            {isMobile && <SidebarMobileHeader />}
            <WorkspaceModelPicker workspaceSlug={workspace.slug} />
            <DnDFileUploaderWrapper archiveMode={isArchive}>
              <div className="flex flex-col h-full w-full items-center justify-center">
                <div className="flex flex-col items-center w-full max-w-[750px]">
                  {isArchive && (
                    <div className="mb-5 inline-flex items-center rounded-full border border-slate-200 bg-white/80 px-3 py-1.5 text-[11px] font-medium text-slate-500 shadow-sm backdrop-blur-sm dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-400">
                      {archiveScopeLabel(archiveScope)}
                      {Array.isArray(workspace?.documents) &&
                        ` · 문서 ${workspace.documents.length}개`}{" "}
                      ·{" "}
                      {archiveSearchMode === "rerank"
                        ? "정밀 검색 · ONNX"
                        : "기본 검색"}
                    </div>
                  )}
                  {isArchive && (
                    <div className="-mt-2 mb-5">
                      <SearchScopeBadge variant="pill" />
                    </div>
                  )}
                  <h1 className="text-white text-xl md:text-2xl mb-11 text-center">
                    {isArchive
                      ? "아카이브에서 무엇을 확인할까요?"
                      : t("main-page.greeting")}
                  </h1>
                  {isArchive && (
                    <p className="-mt-7 mb-7 max-w-[520px] text-center text-sm leading-6 text-slate-500 light:text-slate-500 dark:text-zinc-400">
                      질문을 입력하면 관련 문서의 맥락을 읽고, 답변과 원본
                      근거를 함께 보여드립니다.
                    </p>
                  )}
                  <PromptInput
                    workspace={workspace}
                    submit={handleSubmit}
                    isStreaming={loadingResponse}
                    sendCommand={sendCommand}
                    attachments={files}
                    centered={true}
                    archiveMode={isArchive}
                    webSearchEnabled={webSearchEnabled}
                    onWebSearchChange={setWebSearchEnabled}
                    placeholder={
                      isArchive ? "문서에 대해 질문해 보세요." : undefined
                    }
                  />
                  {isArchive ? (
                    <ArchiveActions
                      workspace={workspace}
                      onExtractData={() => setShowExtractData(true)}
                    />
                  ) : (
                    <QuickActions
                      hasAvailableWorkspace={!!workspace}
                      onCreateAgent={() =>
                        navigate(paths.settings.agentSkills())
                      }
                      onEditWorkspace={() =>
                        navigate(
                          paths.workspace.settings.generalAppearance(
                            workspace.slug
                          )
                        )
                      }
                      onUploadDocument={() =>
                        document
                          .getElementById("dnd-chat-file-uploader")
                          ?.click()
                      }
                    />
                  )}
                </div>
                {!isArchive && (
                  <SuggestedMessages
                    suggestedMessages={workspace?.suggestedMessages}
                    sendCommand={sendCommand}
                  />
                )}
              </div>
            </DnDFileUploaderWrapper>
            {isArchive && showExtractData && (
              <ExtractDataModal
                workspace={workspace}
                onClose={() => setShowExtractData(false)}
              />
            )}
            {isArchive && <InsightButton />}
            <ChatTooltips />
          </div>
          <MemoriesSidebar workspace={workspace} />
        </div>
      </ChatSidebarProvider>
    );
  }

  return (
    <ChatSidebarProvider>
      <ActiveGenerationGuard isGenerating={loadingResponse} />
      <div
        style={{ height: isMobile ? "100%" : "calc(100% - 32px)" }}
        className="relative flex md:ml-[2px] md:mr-[16px] md:my-[16px] w-full h-full z-[2]"
      >
        {!isArchive && (
          <ChatSettingsMenu
            history={chatHistory}
            workspace={workspace}
            threadSlug={activeThreadSlug}
          />
        )}
        <div
          className={`relative h-full min-w-0 flex-1 overflow-hidden border-none text-white light:border-solid light:border light:border-theme-modal-border light:text-slate-900 md:rounded-[16px] ${isArchive ? "bg-zinc-900/90 light:bg-white/90" : "bg-zinc-900 light:bg-white"}`}
        >
          {isMobile && <SidebarMobileHeader />}
          <WorkspaceModelPicker
            workspaceSlug={workspace.slug}
            topOffsetClass={isArchive && activeThreadSlug ? "top-12" : "top-2"}
          />
          <div className="flex h-full w-full flex-col">
            <div
              className={
                draftSource
                  ? "relative min-h-0 flex-1 overflow-hidden"
                  : "contents"
              }
            >
              <DnDFileUploaderWrapper archiveMode={isArchive}>
                <div className="flex flex-col h-full w-full pb-20 md:pb-0">
                  {isArchive && activeThreadSlug && (
                    <PrioritySourcesBar
                      workspace={workspace}
                      threadSlug={activeThreadSlug}
                    />
                  )}
                  <div className="contents">
                    <MetricsProvider>
                      <ChatHistory
                        ref={chatHistoryRef}
                        history={chatHistory}
                        workspace={workspace}
                        sendCommand={sendCommand}
                        updateHistory={setChatHistory}
                        regenerateAssistantMessage={regenerateAssistantMessage}
                        websocket={websocket}
                      />
                    </MetricsProvider>
                    <PromptInput
                      workspace={workspace}
                      submit={handleSubmit}
                      isStreaming={loadingResponse}
                      sendCommand={sendCommand}
                      attachments={files}
                      centered={false}
                      archiveMode={isArchive}
                      webSearchEnabled={webSearchEnabled}
                      onWebSearchChange={setWebSearchEnabled}
                      placeholder={
                        isArchive ? "문서에 대해 질문해 보세요." : undefined
                      }
                    />
                  </div>
                </div>
              </DnDFileUploaderWrapper>
            </div>
            {isArchive && draftSource && (
              <DraftPanel
                key={draftSource.restoreRecord?.id || "new"}
                source={draftSource}
                workspace={workspace}
                threadSlug={activeThreadSlug}
                threadMessages={chatHistory
                  .filter((m) => !m.pending && m.content)
                  .map((m) => ({
                    role: m.role,
                    text: String(m.content),
                    sources: m.sources,
                  }))}
                onClose={() => {
                  setDraftSource(null);
                  if (draftParam) clearDraftParam();
                }}
              />
            )}
            {isArchive && showExtractData && (
              <ExtractDataModal
                workspace={workspace}
                onClose={() => setShowExtractData(false)}
              />
            )}
          </div>
          <ChatTooltips />
        </div>
        <SourcesSidebar />
        <MemoriesSidebar workspace={workspace} />
      </div>
    </ChatSidebarProvider>
  );
}

function ArchiveActions({ workspace, onExtractData }) {
  const navigate = useNavigate();
  // 자료 업로드는 채팅 입력창의 "+ 자료 업로드" 버튼과 기능이 완전히 같아서
  // (둘 다 open-archive-upload 이벤트를 쏨) 여기 카드는 중복이라 제거했다.
  const actions = [
    {
      title: "문서함 열기",
      description: "원문, 폴더, 분류 상태를 확인합니다.",
      onClick: () => navigate(paths.workspace.library(workspace.slug)),
    },
    {
      title: "자료 추출하기",
      description: "원하는 자료에서 필요한 수치 등을 추출합니다.",
      onClick: onExtractData,
    },
  ];

  return (
    <div className="mt-4 grid w-full max-w-[500px] gap-2 px-3 sm:grid-cols-2 sm:px-0">
      {actions.map((action) => (
        <button
          key={action.title}
          type="button"
          onClick={action.onClick}
          className="min-h-[70px] rounded border border-slate-200 bg-white px-3 py-3 text-left transition hover:border-blue-400 hover:bg-blue-50 light:border-slate-200 light:bg-white dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-blue-700 dark:hover:bg-blue-950/30"
        >
          <span className="block text-xs font-semibold text-slate-700 dark:text-zinc-200">
            {action.title}
          </span>
          <span className="mt-1 block text-[10px] leading-4 text-slate-500 dark:text-zinc-500">
            {action.description}
          </span>
        </button>
      ))}
    </div>
  );
}
