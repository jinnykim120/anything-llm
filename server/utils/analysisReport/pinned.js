// [대화형 문서 작성] 사용자가 채팅창에서 직접 지정한 내부 자료(아카이브 문서)를 읽어 온다.
// 잠긴 폴더 문서는 이 브라우저가 비밀번호로 열었을 때만 읽히고(loadBaseDocument 가 확인),
// 읽힌 경우에도 "잠금 폴더 자료가 들어갔다"는 사실을 알려 보고서를 공유할 때 주의하게 한다.
const prisma = require("../prisma");
const FolderAccess = require("../folderAccess");
const { resolveOwnedArchiveDocs } = require("../docRegen");

const MAX_PINNED_DOCS = 5;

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

/** 지정 자료를 읽은 결과를 사용자에게 알리는 진행 메시지들. */
function pinnedNotices({ docs, requested, lockedCount }) {
  if (!requested) return [];
  const out = [
    {
      type: "progress",
      step: "pinned",
      message:
        docs.length === requested
          ? `지정한 내부 자료 ${docs.length}건을 읽었습니다`
          : `지정한 내부 자료 ${requested}건 중 ${docs.length}건만 읽을 수 있었습니다 (잠긴 폴더이거나 파일이 없음)`,
    },
  ];
  if (lockedCount)
    out.push({
      type: "progress",
      step: "pinned_locked",
      message: `잠금 폴더 문서 ${lockedCount}건이 포함되어 있습니다 — 이 보고서를 공유할 때 주의하세요`,
    });
  return out;
}

module.exports = { loadPinnedDocs, pinnedNotices, MAX_PINNED_DOCS };
