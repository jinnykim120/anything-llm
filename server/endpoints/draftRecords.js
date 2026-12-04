// [문서 초안 기록] 채팅 답변으로 만든 보고서를 그 대화(스레드)와 연결해 보관한다.
// 다른 일을 하다가도 왼쪽 기록 목록에서 그 질문 아래의 보고서를 눌러 그 자리에서 이어 고친다.
//
//   GET    /workspace/:slug/draft-records            목록 (이 브라우저의 것만)
//   GET    /workspace/:slug/draft-records/:id        하나
//   PUT    /workspace/:slug/draft-records/:id        저장(없으면 만듦)
//   DELETE /workspace/:slug/draft-records/:id
// 브라우저(클라이언트 ID)별로 나눠 저장한다 — 채팅 기록과 같은 원칙.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { reqBody } = require("../utils/http");
const { validatedRequest } = require("../utils/middleware/validatedRequest");
const {
  flexUserRoleValid,
  ROLES,
} = require("../utils/middleware/multiUserProtected");
const { validWorkspaceSlug } = require("../utils/middleware/validWorkspace");

const STORAGE = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.resolve(__dirname, "../storage");
const ROOT = path.join(STORAGE, "draft-records");
const ID_RE = /^[A-Za-z0-9_-]{8,48}$/;
const MAX_BYTES = 4 * 1024 * 1024;

function recordsDir(response) {
  const clientId = response.locals.nexusScope?.clientId;
  if (!clientId) throw new Error("이 브라우저를 구분할 수 없습니다.");
  const owner = crypto
    .createHash("sha256")
    .update(String(clientId))
    .digest("hex")
    .slice(0, 24);
  return path.join(ROOT, response.locals.workspace.slug, owner);
}

function draftRecordEndpoints(app) {
  if (!app) return;
  const guard = [
    validatedRequest,
    flexUserRoleValid([ROLES.all]),
    validWorkspaceSlug,
  ];

  app.get("/workspace/:slug/draft-records", guard, (request, response) => {
    try {
      const dir = recordsDir(response);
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
                  title: j.title || "보고서",
                  threadSlug: j.threadSlug || null,
                  updatedAt: j.updatedAt || 0,
                };
              } catch {
                return null;
              }
            })
            .filter(Boolean)
            .sort((a, b) => b.updatedAt - a.updatedAt)
        : [];
      response.status(200).json({ success: true, records: list });
    } catch (e) {
      response.status(400).json({ success: false, error: e.message });
    }
  });

  app.get("/workspace/:slug/draft-records/:id", guard, (request, response) => {
    try {
      if (!ID_RE.test(request.params.id)) throw new Error("잘못된 번호입니다.");
      const file = path.join(recordsDir(response), `${request.params.id}.json`);
      if (!fs.existsSync(file))
        return response
          .status(404)
          .json({ success: false, error: "찾을 수 없습니다." });
      response
        .status(200)
        .json({
          success: true,
          record: JSON.parse(fs.readFileSync(file, "utf8")),
        });
    } catch (e) {
      response.status(400).json({ success: false, error: e.message });
    }
  });

  app.put("/workspace/:slug/draft-records/:id", guard, (request, response) => {
    try {
      if (!ID_RE.test(request.params.id)) throw new Error("잘못된 번호입니다.");
      const b = reqBody(request) || {};
      const record = {
        title: String(b.title || "").slice(0, 200),
        threadSlug: b.threadSlug ? String(b.threadSlug).slice(0, 120) : null,
        markdown: String(b.markdown || ""),
        dataScope: String(b.dataScope || "answer_only"),
        reportType: String(b.reportType || "basic"),
        designed: b.designed !== false,
        // 만들 때 근거로 쓴 대화 내용 — 다시 열어 대화로 고칠 때 그대로 쓴다.
        sourceText: String(b.sourceText || "").slice(0, 40000),
        updatedAt: Date.now(),
      };
      if (!record.markdown.trim()) throw new Error("저장할 내용이 없습니다.");
      const body = JSON.stringify(record);
      if (Buffer.byteLength(body) > MAX_BYTES)
        throw new Error("저장할 내용이 너무 큽니다.");
      const dir = recordsDir(response);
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
  });

  app.delete(
    "/workspace/:slug/draft-records/:id",
    guard,
    (request, response) => {
      try {
        if (!ID_RE.test(request.params.id))
          throw new Error("잘못된 번호입니다.");
        const file = path.join(
          recordsDir(response),
          `${request.params.id}.json`
        );
        if (fs.existsSync(file)) fs.unlinkSync(file);
        response.status(200).json({ success: true });
      } catch (e) {
        response.status(400).json({ success: false, error: e.message });
      }
    }
  );
}

module.exports = { draftRecordEndpoints };
