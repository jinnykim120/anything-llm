// [대화형 문서 작성] 사용자가 채팅창에서 직접 지정한 내부 자료(아카이브 문서)를 읽어 온다.
// 잠긴 폴더 문서는 이 브라우저가 비밀번호로 열었을 때만 읽히고(loadBaseDocument 가 확인),
// 읽힌 경우에도 "잠금 폴더 자료가 들어갔다"는 사실을 알려 보고서를 공유할 때 주의하게 한다.
const prisma = require("../prisma");
const FolderAccess = require("../folderAccess");
const { resolveOwnedArchiveDocs } = require("../docRegen");

const MAX_PINNED_DOCS = 5;
const MAX_UPLOAD_CHARS = 60000; // 올린 파일 하나당 읽는 글자 수 (자료 추출·통계분석과 같은 한도)

/**
 * @returns {Promise<{docs:Array<{title:string,text:string}>, requested:number, lockedCount:number}>}
 */
async function loadPinnedDocs(workspace, docIds = []) {
  const ids = [
    ...new Set(
      (Array.isArray(docIds) ? docIds : []).map(Number).filter(Number.isFinite)
    ),
  ].slice(0, MAX_PINNED_DOCS);
  if (!ids.length) return { docs: [], requested: 0, lockedCount: 0 };

  const loaded = await resolveOwnedArchiveDocs({
    workspaceId: workspace.id,
    docIds: ids,
    recordAffinity: false,
  });
  const readable = new Set(loaded.map((d) => d.id));

  const rows = await prisma.workspace_documents.findMany({
    where: { id: { in: [...readable] } },
    select: { docpath: true },
  });
  const locks = new Set(
    (await prisma.folder_locks.findMany({ select: { folder: true } })).map(
      (l) => l.folder.normalize("NFC")
    )
  );
  const lockedCount = rows.filter((r) =>
    locks.has(FolderAccess.folderOfDocpath(r.docpath))
  ).length;

  return {
    docs: loaded.map((d) => ({ title: d.title, text: d.pageContent })),
    requested: ids.length,
    lockedCount,
  };
}

/**
 * 화면에서 바로 올린 파일(아카이브에 저장하지 않는 1회용)의 본문을 정리한다.
 * 본문은 클라이언트가 파싱 결과를 그대로 보내므로 개수·길이만 제한한다.
 * @returns {Array<{title:string,text:string}>}
 */
function normalizeUploadedDocs(uploadedDocs = []) {
  return (Array.isArray(uploadedDocs) ? uploadedDocs : [])
    .map((d) => ({
      title: String(d?.title || "올린 자료").slice(0, 120),
      text: String(d?.text || "").slice(0, MAX_UPLOAD_CHARS),
    }))
    .filter((d) => d.text.trim())
    .slice(0, MAX_PINNED_DOCS);
}

/** 지정 자료를 읽은 결과를 사용자에게 알리는 진행 메시지들. */
function pinnedNotices({ docs, requested, lockedCount }, uploaded = []) {
  const out = [];
  if (uploaded.length)
    out.push({
      type: "progress",
      step: "uploaded",
      message: `올린 자료 ${uploaded.length}건을 읽었습니다 (이번 문서에만 쓰고 아카이브에는 저장하지 않음)`,
    });
  if (!requested) return out;
  out.push({
    type: "progress",
    step: "pinned",
    message:
      docs.length === requested
        ? `지정한 내부 자료 ${docs.length}건을 읽었습니다`
        : `지정한 내부 자료 ${requested}건 중 ${docs.length}건만 읽을 수 있었습니다 (잠긴 폴더이거나 파일이 없음)`,
  });
  if (lockedCount)
    out.push({
      type: "progress",
      step: "pinned_locked",
      message: `잠금 폴더 문서 ${lockedCount}건이 포함되어 있습니다 — 이 보고서를 공유할 때 주의하세요`,
    });
  return out;
}

module.exports = {
  loadPinnedDocs,
  normalizeUploadedDocs,
  pinnedNotices,
  MAX_PINNED_DOCS,
};
