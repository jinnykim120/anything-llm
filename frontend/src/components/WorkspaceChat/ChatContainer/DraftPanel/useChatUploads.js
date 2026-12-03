// [대화형 문서 작성] 채팅 입력창에서 파일을 바로 올려 이번 문서에 쓰는 기능의 공통 상태.
// 파일은 그 자리에서 본문만 읽고(아카이브에 저장하지 않음) 다음 요청에 실어 보낸다.
import { useRef, useState } from "react";
import Workspace from "@/models/workspace";
import showToast from "@/utils/toast";

export const ACCEPT_UPLOADS =
  ".pdf,.docx,.doc,.xlsx,.xls,.pptx,.ppt,.hwp,.hwpx,.txt,.md,.csv,.html";
const MAX_UPLOADS = 5;

export default function useChatUploads(slug) {
  const [uploads, setUploads] = useState([]); // [{id, title, text}]
  const [uploading, setUploading] = useState(false);
  const counter = useRef(0);

  async function addFiles(fileList) {
    const files = [...(fileList || [])];
    if (!files.length || uploading) return;
    setUploading(true);
    for (const file of files) {
      if (uploads.length + counter.current >= MAX_UPLOADS) {
        showToast(`한 번에 ${MAX_UPLOADS}개까지 올릴 수 있습니다.`, "warning");
        break;
      }
      const res = await Workspace.uploadExtractFile(slug, file);
      if (res?.error || !res?.pageContent) {
        showToast(
          `${file.name}: ${res?.error || "파일을 읽지 못했습니다."}`,
          "error"
        );
        continue;
      }
      counter.current += 1;
      const id = `u${Date.now()}${counter.current}`;
      setUploads((prev) => [
        ...prev,
        { id, title: res.title || file.name, text: res.pageContent },
      ]);
    }
    counter.current = 0;
    setUploading(false);
  }

  return {
    uploads,
    uploading,
    addFiles,
    remove: (id) => setUploads((prev) => prev.filter((u) => u.id !== id)),
    clear: () => setUploads([]),
  };
}
