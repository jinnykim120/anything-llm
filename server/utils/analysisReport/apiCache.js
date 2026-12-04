// [분석보고서] 외부 데이터 API 응답 저장소 — 한 번 받은 통계·법령·판례 응답을 NEXUS 서버(storage/api-cache)에 저장해 두고,
// 같은 조회는 저장본으로 답한다. 값이 바뀌는 자료는 만료 시간(ttl)이 지나면 다시 받는다.
//   KOSIS 24시간 · 한국은행 ECOS 통계값 6시간(목록·항목은 24시간) · 법령/판례 7일 · 공정위 의결서 목록 3시간(의결서 본문 금액은 영구)
// 저장본이 있으면 외부 서버가 느리거나 막혀도 분석이 돌아간다. 만료된 저장본은 외부 호출이 실패할 때 대신 쓴다.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT =
  process.env.NEXUS_API_CACHE ||
  path.resolve(
    process.env.STORAGE_DIR || path.resolve(__dirname, "../../storage"),
    "api-cache"
  );

const fileFor = (ns, key) =>
  path.join(
    ROOT,
    ns,
    `${crypto.createHash("sha1").update(key).digest("hex")}.json`
  );

function read(ns, key) {
  try {
    return JSON.parse(fs.readFileSync(fileFor(ns, key), "utf8"));
  } catch {
    return null;
  }
}

function write(ns, key, data) {
  try {
    const f = fileFor(ns, key);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ at: Date.now(), key, data }));
  } catch (e) {
    console.error(`[analysisReport] API 저장 실패 (${ns}): ${e.message}`);
  }
}

/**
 * 저장본이 신선하면 그대로, 아니면 fn() 으로 받아 저장한다. fn 이 실패하면 오래된 저장본이라도 돌려준다.
 * @param {string} ns 구분(예: "ecos")  @param {string} key 조회를 가리키는 문자열(인증키 제외)
 */
async function cached(ns, key, ttlMs, fn) {
  const hit = read(ns, key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  try {
    const data = await fn();
    write(ns, key, data);
    return data;
  } catch (e) {
    if (hit) return hit.data;
    throw e;
  }
}

/** 저장된 응답 수와 용량 — 화면·점검용. */
function stats() {
  const out = {};
  try {
    for (const ns of fs.readdirSync(ROOT)) {
      const dir = path.join(ROOT, ns);
      if (!fs.statSync(dir).isDirectory()) continue;
      const files = fs.readdirSync(dir);
      out[ns] = {
        count: files.length,
        bytes: files.reduce(
          (n, f) => n + fs.statSync(path.join(dir, f)).size,
          0
        ),
      };
    }
  } catch {
    /* 아직 저장된 것이 없음 */
  }
  return out;
}

const HOUR = 3600 * 1000;
module.exports = { cached, stats, HOUR, ROOT };
