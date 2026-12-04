// [분석보고서 tool] 사내 연계 — 아카이브에서 이슈 관련 대목을 찾는다.
// 일반(general) 등급 문서만 쓴다: 잠금 폴더 밖의 문서. 잠금 폴더 문서(confidential)는
// 여기서 아예 제외해 보고서에 섞이지 않게 한다. 파일 경로·내부 ID는 결과에 담지 않는다.
const prisma = require("../prisma");
const FolderAccess = require("../folderAccess");
const { getVectorDbClass } = require("../helpers");

/** 워크스페이스에서 잠금 폴더 밖(general)에 있는 문서의 docId 목록. */
async function generalDocIds(workspace) {
  const [rows, locks] = await Promise.all([
    prisma.workspace_documents.findMany({
      where: { workspaceId: workspace.id },
      select: { docId: true, docpath: true },
    }),
    prisma.folder_locks.findMany({ select: { folder: true } }),
  ]);
  const locked = new Set(locks.map((l) => l.folder.normalize("NFC")));
  return rows
    .filter(
      (r) => r.docId && !locked.has(FolderAccess.folderOfDocpath(r.docpath))
    )
    .map((r) => r.docId);
}

/**
 * 키워드별로 사내 대목을 찾아 합친다. 같은 문단은 한 번만 쓴다.
 * @returns {Promise<{passages:Array<{query:string, text:string, docTitle:string}>, docCount:number}>}
 */
async function collectInternal({
  workspace,
  LLMConnector,
  queries = [],
  topN = 5,
}) {
  const docIds = await generalDocIds(workspace);
  // 필터가 비면 검색 쪽은 "필터 없음"으로 동작하므로, 일반 문서가 없으면 검색하지 않는다.
  if (!docIds.length) return { passages: [], docCount: 0 };
  const VectorDb = getVectorDbClass();
  const seen = new Set();
  const passages = [];
  for (const query of queries) {
    const search = await VectorDb.performSimilaritySearch({
      namespace: workspace.slug,
      input: query,
      LLMConnector,
      topN,
      filterDocIds: docIds,
    }).catch((e) => {
      console.error("[analysisReport] 사내 검색 실패:", e.message);
      return { contextTexts: [] };
    });
    // 검색은 절 확장으로 수십 개를 돌려주므로 관련도 순 앞쪽만 쓴다.
    (search.contextTexts || []).slice(0, 6).forEach((text, i) => {
      const key = String(text).slice(0, 120);
      if (!text || seen.has(key)) return;
      seen.add(key);
      // 출처 표시에 쓸 문서 제목(파일 경로·내부 ID 는 쓰지 않는다).
      const src = (search.sources || [])[i] || {};
      const docTitle = String(src.title || src.metadata?.title || "").slice(
        0,
        120
      );
      passages.push({ query, text: String(text).slice(0, 1800), docTitle });
    });
  }
  return { passages: passages.slice(0, 24), docCount: docIds.length };
}

module.exports = { generalDocIds, collectInternal };
