// [분석보고서 tool] 이슈 한 줄 → 외부 조사 + 사내 연계 → 의사결정 보고서.
//
//   POST /workspace/:slug/analysis-report/chat     { message, history, markdown, evidence, asOf }  SSE
//        대화 한 턴 — 요청과 관련된 부분만 조사하고 해당 절만 새로 쓰거나 고친다.
//   POST /workspace/:slug/analysis-report/stream   { topic, asOf, keywords }   SSE (전체 구성을 한 번에)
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
const { runChatTurn } = require("../utils/analysisReport/chat");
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
        } = reqBody(request);
        const workspace = response.locals.workspace;
        const LLMConnector = getLLMProvider({
          provider: workspace?.chatProvider,
          model: workspace?.chatModel,
        });
        const today = new Date().toISOString().slice(0, 10);
        for await (const event of runChatTurn({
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
