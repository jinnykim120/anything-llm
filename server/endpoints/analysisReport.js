// [분석보고서 tool] 이슈 한 줄 → 외부 조사 + 사내 연계 → 의사결정 보고서.
//
//   POST /workspace/:slug/analysis-report/chat     { message, history, markdown, evidence, asOf }  SSE
//        대화 한 턴 — 요청과 관련된 부분만 조사하고 해당 절만 새로 쓰거나 고친다.
//   POST /workspace/:slug/analysis-report/stream   { topic, asOf, keywords }   SSE (전체 구성을 한 번에)
//   GET|PUT|DELETE /workspace/:slug/analysis-report/sessions[/:id]
//        작성 이력 — 대화·보고서·버전·모은 근거를 브라우저(클라이언트 ID)별로 보관해
//        다른 일을 하다 돌아와도 그 자리에서 이어 쓴다.
//   POST /workspace/:slug/analysis-report/slides   { markdown, title }         -> slideSpec
//
// stream 은 진행 단계(progress), 절 완성(section), 완료(done) 이벤트를 흘린다.
// 완료된 원고는 비공개 보관 폴더(storage/analysis-reports)에 .md 로 남긴다 — 게시는 사람이 한다.
const fs = require("fs");
const path = require("path");
const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { validWorkspaceSlug } = require("../utils/middleware/validWorkspace");
const { getLLMProvider } = require("../utils/helpers");
const { writeResponseChunk } = require("../utils/helpers/chat/responses");
const { runAnalysisReport } = require("../utils/analysisReport");
const {
  runChatTurn,
  createOrganizeProfile,
} = require("../utils/analysisReport/chat");
const {
  loadPinnedDocs,
  normalizeUploadedDocs,
  pinnedNotices,
} = require("../utils/analysisReport/pinned");
const { generateSlideSpec } = require("./pptDraft");

const STORAGE = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.resolve(__dirname, "../storage");
const REPORT_DIR = path.join(STORAGE, "analysis-reports");

function saveDraft(slug, title, markdown) {
  const dir = path.join(REPORT_DIR, slug);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  fs.writeFileSync(
    path.join(dir, `${stamp}.md`),
    `<!-- ${title} -->\n${markdown}`,
    "utf8"
  );
  return stamp;
}

function analysisReportEndpoints(app) {
  if (!app) return;

  app.post(
    "/workspace/:slug/analysis-report/stream",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      response.setHeader("Cache-Control", "no-cache");
      response.setHeader("Content-Type", "text/event-stream");
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Connection", "keep-alive");
      response.flushHeaders();

      try {
        const { topic = "", asOf = "", keywords = [] } = reqBody(request);
        const workspace = response.locals.workspace;
        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });
        const today = new Date().toISOString().slice(0, 10);
        for await (const event of runAnalysisReport({
          workspace,
          LLMConnector,
          topic,
          asOf: String(asOf || today),
          keywords: Array.isArray(keywords) ? keywords : [],
        })) {
          if (event.type === "done")
            event.draftId = saveDraft(
              workspace.slug,
              event.title,
              event.markdown
            );
          writeResponseChunk(response, event);
        }
      } catch (e) {
        console.error("POST /workspace/:slug/analysis-report/stream", e);
        writeResponseChunk(response, { type: "error", error: e.message });
      }
      response.end();
    }
  );

  app.post(
    "/workspace/:slug/analysis-report/chat",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      response.setHeader("Cache-Control", "no-cache");
      response.setHeader("Content-Type", "text/event-stream");
      response.setHeader("Access-Control-Allow-Origin", "*");
      response.setHeader("Connection", "keep-alive");
      response.flushHeaders();

      try {
        const {
          message = "",
          history = [],
          markdown = "",
          evidence = {},
          asOf = "",
          pinnedDocIds = [],
          uploadedDocs = [],
          statsMode = null,
          format = "free",
          mode = "report",
          external = false,
        } = reqBody(request);
        const workspace = response.locals.workspace;
        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });
        const today = new Date().toISOString().slice(0, 10);
        // 사용자가 직접 지정한 내부 자료
        const pinnedResult = await loadPinnedDocs(workspace, pinnedDocIds);
        const uploaded = normalizeUploadedDocs(uploadedDocs);
        pinnedNotices(pinnedResult, uploaded).forEach((e) =>
          writeResponseChunk(response, e)
        );
        // 통계 분석 선택: {mode:"auto"|"method"|"skip", method?, note?} — 값이 이상하면 아직 안 물은 것으로 본다.
        const stats =
          statsMode && ["auto", "method", "skip"].includes(statsMode.mode)
            ? {
                mode: statsMode.mode,
                method: String(statsMode.method || ""),
                note: String(statsMode.note || "").slice(0, 2000),
              }
            : null;
        for await (const event of runChatTurn({
          ...(mode === "organize"
            ? {
                profile: createOrganizeProfile({ external: !!external }),
                format: format === "keep" ? "keep" : "summary",
              }
            : { format: format === "module" ? "module" : "free" }),
          statsMode: stats,
          pinned: [...pinnedResult.docs, ...uploaded],
          workspace,
          LLMConnector,
          message,
          history: Array.isArray(history) ? history : [],
          markdown: String(markdown || ""),
          evidence: evidence && typeof evidence === "object" ? evidence : {},
          asOf: String(asOf || today),
        })) {
          if (event.type === "done" && !event.unchanged)
            event.draftId = saveDraft(
              workspace.slug,
              event.title,
              event.markdown
            );
          writeResponseChunk(response, event);
        }
      } catch (e) {
        console.error("POST /workspace/:slug/analysis-report/chat", e);
        writeResponseChunk(response, { type: "error", error: e.message });
      }
      response.end();
    }
  );

  // ------------------------------------------------------------ 작성 이력 (브라우저별)
  const ID_RE = /^[A-Za-z0-9_-]{8,48}$/;
  const MAX_SESSION_BYTES = 6 * 1024 * 1024;
  const sessionsDir = (response) => {
    const clientId = response.locals.nexusScope?.clientId;
    if (!clientId) throw new Error("이 브라우저를 구분할 수 없습니다.");
    // 클라이언트 ID 는 파일명에 그대로 쓰지 않는다 (경로 문자 방지 + 길이)
    const owner = require("crypto")
      .createHash("sha256")
      .update(String(clientId))
      .digest("hex")
      .slice(0, 24);
    return path.join(
      REPORT_DIR,
      response.locals.workspace.slug,
      "sessions",
      owner
    );
  };
  const guard = [
    validatedRequest,
    flexUserRoleValid([ROLES.all]),
    validWorkspaceSlug,
  ];

  app.get(
    "/workspace/:slug/analysis-report/sessions",
    guard,
    async (request, response) => {
      try {
        const dir = sessionsDir(response);
        const list = fs.existsSync(dir)
          ? fs
              .readdirSync(dir)
              .filter((f) => f.endsWith(".json"))
              .map((f) => {
                try {
                  const j = JSON.parse(
                    fs.readFileSync(path.join(dir, f), "utf8")
                  );
                  return {
                    id: f.slice(0, -5),
                    title: j.title || "제목 없음",
                    updatedAt: j.updatedAt || 0,
                    turns: Array.isArray(j.messages)
                      ? j.messages.filter((m) => m.role === "user").length
                      : 0,
                    hasReport: !!j.markdown,
                    mode: j.mode === "organize" ? "organize" : "report",
                  };
                } catch {
                  return null;
                }
              })
              .filter(Boolean)
              .sort((a, b) => b.updatedAt - a.updatedAt)
          : [];
        response.status(200).json({ success: true, sessions: list });
      } catch (e) {
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );

  app.get(
    "/workspace/:slug/analysis-report/sessions/:id",
    guard,
    async (request, response) => {
      try {
        if (!ID_RE.test(request.params.id))
          throw new Error("잘못된 번호입니다.");
        const file = path.join(
          sessionsDir(response),
          `${request.params.id}.json`
        );
        if (!fs.existsSync(file))
          return response
            .status(404)
            .json({ success: false, error: "찾을 수 없습니다." });
        response.status(200).json({
          success: true,
          session: JSON.parse(fs.readFileSync(file, "utf8")),
        });
      } catch (e) {
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );

  app.put(
    "/workspace/:slug/analysis-report/sessions/:id",
    guard,
    async (request, response) => {
      try {
        if (!ID_RE.test(request.params.id))
          throw new Error("잘못된 번호입니다.");
        const b = reqBody(request) || {};
        const session = {
          title: String(b.title || "").slice(0, 200),
          asOf: String(b.asOf || "").slice(0, 10),
          messages: Array.isArray(b.messages)
            ? b.messages.slice(-200).map((m) => ({
                role: m.role === "user" ? "user" : "assistant",
                text: String(m.text || "").slice(0, 8000),
                steps: Array.isArray(m.steps)
                  ? m.steps.slice(0, 20).map(String)
                  : undefined,
                changed: Array.isArray(m.changed)
                  ? m.changed.map(String)
                  : undefined,
                error: m.error ? true : undefined,
              }))
            : [],
          markdown: String(b.markdown || ""),
          evidence:
            b.evidence && typeof b.evidence === "object" ? b.evidence : {},
          versions: Array.isArray(b.versions) ? b.versions.slice(-30) : [],
          draftId: b.draftId ? String(b.draftId).slice(0, 60) : undefined,
          mode: b.mode === "organize" ? "organize" : "report",
          format: ["module", "free", "summary", "keep"].includes(b.format)
            ? b.format
            : undefined,
          external: b.external ? true : undefined,
          updatedAt: Date.now(),
        };
        const body = JSON.stringify(session);
        if (Buffer.byteLength(body) > MAX_SESSION_BYTES)
          throw new Error("저장할 내용이 너무 큽니다.");
        const dir = sessionsDir(response);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, `${request.params.id}.json`),
          body,
          "utf8"
        );
        response.status(200).json({ success: true });
      } catch (e) {
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );

  app.delete(
    "/workspace/:slug/analysis-report/sessions/:id",
    guard,
    async (request, response) => {
      try {
        if (!ID_RE.test(request.params.id))
          throw new Error("잘못된 번호입니다.");
        const file = path.join(
          sessionsDir(response),
          `${request.params.id}.json`
        );
        if (fs.existsSync(file)) fs.unlinkSync(file);
        response.status(200).json({ success: true });
      } catch (e) {
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );

  // 화면에서 만든 HTML 을 원고(.md)와 같은 비공개 보관 폴더에 둔다 (게시는 사람이 따로 한다).
  app.post(
    "/workspace/:slug/analysis-report/save-html",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const { draftId = "", html = "" } = reqBody(request);
        if (!/^[0-9TZ-]{10,40}$/.test(String(draftId)))
          throw new Error("잘못된 원고 번호입니다.");
        if (!String(html).trim()) throw new Error("저장할 HTML 이 없습니다.");
        const dir = path.join(REPORT_DIR, response.locals.workspace.slug);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, `${draftId}.html`),
          String(html),
          "utf8"
        );
        response.status(200).json({ success: true });
      } catch (e) {
        console.error("POST /workspace/:slug/analysis-report/save-html", e);
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );

  // 완성된 원고를 PPT 슬라이드 구성으로 바꾼다 (기존 PPT 생성 로직 재사용).
  app.post(
    "/workspace/:slug/analysis-report/slides",
    [validatedRequest, flexUserRoleValid([ROLES.all]), validWorkspaceSlug],
    async (request, response) => {
      try {
        const { markdown = "", title = "" } = reqBody(request);
        if (!String(markdown).trim()) throw new Error("원고가 비어 있습니다.");
        const workspace = response.locals.workspace;
        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });
        const slideSpec = await generateSlideSpec({
          sourceText: markdown,
          citations: [],
          purpose: "analysis",
          slideCount: 10,
          instructions:
            "보고서의 요약 비교표를 첫 장에 두고, 각 절을 한두 장으로 줄이세요. 미확인 항목은 그대로 '미확인'으로 표시하세요.",
          archiveDocs: [],
          LLMConnector,
          titleOverride: title || undefined,
        });
        response.status(200).json({ success: true, slideSpec });
      } catch (e) {
        console.error("POST /workspace/:slug/analysis-report/slides", e);
        response.status(500).json({ success: false, error: e.message });
      }
    }
  );
}

module.exports = { analysisReportEndpoints };
