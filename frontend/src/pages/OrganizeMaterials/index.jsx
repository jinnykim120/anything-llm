// [자료 정리하기] 올리거나 지정한 자료를 내가 정한 목차에 맞게 표·그래프 중심으로 정리한다.
// 화면과 엔진은 분석보고서 tool 과 같고, 근거를 올린 자료로 한정하는 점이 다르다(외부 보강은 선택).
import AnalysisReport from "@/pages/AnalysisReport";

export default function OrganizeMaterials() {
  return <AnalysisReport mode="organize" />;
}
