// [NEXUS 생태계 · 데이터 온톨로지] 메인 화면 "How it works" 아래에 붙는 구역.
// 원본(NEXUS_Data_Ontology HTML)의 ① 중심 온톨로지·데이터 순환 개념도 ② 시스템 간 데이터 흐름·
// 지식 복리 순환 아키텍처 두 부분만 가져왔다 (거버넌스 표·편집/저장 도구는 제외).
//
// 원본 스타일이 화면 전체에 번지지 않도록 Shadow DOM 안에 그린다. 시스템 카드를 누르면 4단계 순환
// 상세 창이 열리고, 위쪽 버튼으로 "조회(Out)" / "재적재(In)" 흐름을 강조해서 볼 수 있다.
import { useEffect, useRef } from "react";
import ontologyCss from "./ontology/ontology.css?raw";
import ontologyHtml from "./ontology/ontology.html?raw";
import ontologyData from "./ontology/ontology.json";

// 상세 창 안의 "4단계 순환" 도식. 원본 화면의 것과 같은 모양이다.
function renderModalSvg(d) {
  const c = d.accent || "#2563eb";
  const boxes = d.steps
    .map((s, i) => {
      const x = 10 + i * 206;
      const last = i === 3;
      return `
        <g>
          <rect x="${x}" y="12" width="182" height="92" rx="12" fill="${last ? "#eff6ff" : "#ffffff"}" stroke="${last ? c : "#cbd5e1"}" stroke-width="${last ? "2.2" : "1.5"}"/>
          <rect x="${x + 12}" y="22" width="66" height="18" rx="9" fill="${last ? c : "#0f172a"}"/>
          <text x="${x + 45}" y="34.5" text-anchor="middle" fill="#ffffff" font-size="9.5" font-weight="800">${s.num}</text>
          <text x="${x + 12}" y="58" fill="#0f172a" font-size="12.5" font-weight="800">${s.title}</text>
          <foreignObject x="${x + 12}" y="64" width="158" height="36">
            <div xmlns="http://www.w3.org/1999/xhtml" style="font-size:10.5px;color:#475569;line-height:1.35">${s.desc}</div>
          </foreignObject>
        </g>
        ${i < 3 ? `<path d="M ${x + 184} 58 H ${x + 202}" fill="none" stroke="${c}" stroke-width="2.2" marker-end="url(#m-arr)"/>` : ""}`;
    })
    .join("");
  return `
    <svg viewBox="0 0 820 170" width="100%" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:0 auto;max-width:820px">
      <defs><marker id="m-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 1 L10 5 L0 9 Z" fill="${c}"/></marker></defs>
      ${boxes}
      <path d="M 719 106 L 719 138 Q 719 148 709 148 L 111 148 Q 101 148 101 138 L 101 108" fill="none" stroke="${c}" stroke-width="2.5" stroke-dasharray="6 4" marker-end="url(#m-arr)"/>
      <rect x="210" y="135" width="400" height="24" rx="12" fill="#0f172a"/>
      <text x="410" y="151" text-anchor="middle" fill="#ffffff" font-size="10.5" font-weight="700">↺ ${d.loopLabel}</text>
    </svg>`;
}

export default function OntologySection() {
  const hostRef = useRef(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || host.shadowRoot) return undefined;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<style>${ontologyCss}</style><div class="onto">${ontologyHtml}</div>`;

    const $ = (sel) => root.querySelector(sel);
    const all = (sel) => root.querySelectorAll(sel);
    const modal = $("#detail-modal");
    const stage = $("#ontology-stage");
    const cleanups = [];
    const on = (el, type, fn) => {
      if (!el) return;
      el.addEventListener(type, fn);
      cleanups.push(() => el.removeEventListener(type, fn));
    };

    // 위쪽 버튼: 조회(Out) / 재적재(In) / 엔티티 관계 강조
    all("#diagram-filters .fbtn").forEach((btn) =>
      on(btn, "click", () => {
        all("#diagram-filters .fbtn").forEach((b) =>
          b.classList.remove("active")
        );
        btn.classList.add("active");
        stage?.setAttribute("data-filter", btn.getAttribute("data-filter"));
      })
    );

    function openModal(id) {
      const d = ontologyData[id];
      if (!d || !modal) return;
      all("#modal-tabs .mtab").forEach((t) =>
        t.classList.toggle("active", t.getAttribute("data-tab") === id)
      );
      $("#modal-head").style.background = d.headerBg;
      $("#modal-badge").textContent = d.badge;
      $("#modal-title").textContent = d.title;
      $("#modal-sub").textContent = d.subtitle;
      $("#modal-overview").textContent = d.overview;
      $("#modal-governance").textContent = d.governance;
      $("#modal-svg-container").innerHTML = renderModalSvg(d);
      const ul = $("#modal-features");
      ul.innerHTML = "";
      d.features.forEach((f, i) => {
        const li = document.createElement("li");
        li.innerHTML = `<span class="feat-num">${i + 1}</span><span style="flex:1">${f}</span>`;
        ul.appendChild(li);
      });
      modal.classList.add("open");
      document.body.style.overflow = "hidden";
    }
    function closeModal() {
      modal?.classList.remove("open");
      document.body.style.overflow = "";
    }

    all("[data-system]").forEach((el) =>
      on(el, "click", () => openModal(el.getAttribute("data-system")))
    );
    all("#modal-tabs .mtab").forEach((tab) =>
      on(tab, "click", () => openModal(tab.getAttribute("data-tab")))
    );
    on($("#btn-modal-close"), "click", closeModal);
    on($("#btn-modal-close-2"), "click", closeModal);
    on(modal, "click", (e) => {
      if (e.target === modal) closeModal();
    });
    const onKey = (e) => {
      if (e.key === "Escape") closeModal();
    };
    document.addEventListener("keydown", onKey);

    return () => {
      cleanups.forEach((fn) => fn());
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, []);

  return <div ref={hostRef} className="w-full" />;
}
