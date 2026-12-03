// [분석보고서] 외부 사이트 파일(첨부 PDF·엑셀 등)을 내려받는다. 서버는 전역 undici 디스패처를 바꿔
// 두어 내장 fetch 가 인증서 검증에 실패하는 경우가 있어 node:https 를 직접 쓰고, 공인 CA 에
// 사내 CA 를 더해 명시적으로 넘긴다(tlsCa.js).
const { caBundle } = require("./tlsCa");

/**
 * @returns {Promise<{buffer:Buffer, contentType:string, finalUrl:string}>}
 */
function fetchBuffer(
  url,
  { timeoutMs = 20000, maxBytes = 15 * 1024 * 1024, redirects = 5 } = {}
) {
  const https = require("https");
  const http = require("http");
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch {
      return reject(new Error("잘못된 주소"));
    }
    if (!/^https?:$/.test(u.protocol))
      return reject(new Error("지원하지 않는 주소"));
    const req = (u.protocol === "https:" ? https : http).get(
      u,
      {
        timeout: timeoutMs,
        ...(u.protocol === "https:" ? { ca: caBundle() } : {}),
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) NEXUS-analysis/1.0",
          "Accept-Language": "ko-KR,ko;q=0.9",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirects <= 0)
            return reject(new Error("리다이렉트가 너무 많음"));
          return resolve(
            fetchBuffer(new URL(res.headers.location, u).toString(), {
              timeoutMs,
              maxBytes,
              redirects: redirects - 1,
            })
          );
        }
        if (status < 200 || status >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${status}`));
        }
        const chunks = [];
        let size = 0;
        res.on("data", (c) => {
          size += c.length;
          if (size > maxBytes)
            return res.destroy(new Error("파일이 너무 큽니다"));
          chunks.push(c);
        });
        res.on("end", () =>
          resolve({
            buffer: Buffer.concat(chunks),
            contentType: String(res.headers["content-type"] || ""),
            finalUrl: u.toString(),
            disposition: String(res.headers["content-disposition"] || ""),
          })
        );
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("시간 초과")));
    req.on("error", reject);
  });
}

module.exports = { fetchBuffer };
