// 외부 사이트(뉴스·이미지)를 읽을 때 쓰는 신뢰 인증서 목록.
// 사내 프록시 CA 설정(SSL_CERT_FILE 등)이 걸린 상태에서는 Node 의 기본 신뢰 목록이 그 파일 하나로
// 바뀌어, 정상 사이트도 "unable to get local issuer certificate" 로 막힌다. 그래서 Node 에 내장된
// 공인 CA 목록에 사내 CA(NODE_EXTRA_CA_CERTS)를 더해 명시적으로 넘긴다.
const fs = require("fs");
const tls = require("tls");

let cached = null;

function caBundle() {
  if (cached) return cached;
  const list = [...tls.rootCertificates];
  const extra = process.env.NODE_EXTRA_CA_CERTS;
  if (extra) {
    try {
      list.push(fs.readFileSync(extra, "utf8"));
    } catch (e) {
      console.error(
        "[analysisReport] 사내 CA 파일을 읽지 못했습니다:",
        e.message
      );
    }
  }
  cached = list;
  return cached;
}

module.exports = { caBundle };
