// [분석보고서 tool] 외부 자료 수집 — 뉴스 검색(Bing 뉴스 RSS)과 기사 원문 읽기.
// 원문을 열지 못한 기사는 본문을 비워 두고, 호출부가 "미확인"으로 다루게 한다.
const { caBundle } = require("./tlsCa");
const FETCH_TIMEOUT_MS = 12000;
const MAX_ARTICLE_CHARS = 3500;
const MAX_HTML_BYTES = 1500000;
const MIN_ARTICLE_CHARS = 120;

const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text = "") {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCodePoint(parseInt(h, 16))
    )
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

/** RSS <item> 블록들을 {title, link, date, source} 로 읽는다. */
function parseNewsRss(xml = "") {
  const items = [];
  for (const [, block] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const pick = (tag) => {
      const m = block.match(
        new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`)
      );
      return m
        ? decodeEntities(m[1].replace(/<!\[CDATA\[|\]\]>/g, "").trim())
        : "";
    };
    const link = unwrapBingLink(pick("link"));
    const title = pick("title");
    if (!title || !link) continue;
    const pub = pick("pubDate");
    const date = pub ? new Date(pub) : null;
    items.push({
      title,
      link,
      date:
        date && !Number.isNaN(date.getTime())
          ? date.toISOString().slice(0, 10)
          : "",
      source: pick("News:Source") || pick("source") || "",
    });
  }
  return items;
}

/** Bing 뉴스 링크는 실제 기사 주소를 url= 파라미터로 감싸고 있다. */
function unwrapBingLink(link = "") {
  try {
    const u = new URL(link);
    if (u.hostname.endsWith("bing.com") && u.searchParams.get("url"))
      return u.searchParams.get("url");
    return link;
  } catch {
    return link;
  }
}

/** HTML 본문에서 글만 뽑는다 (스크립트·스타일·머리글·내비게이션 제거). */
function htmlToText(html = "") {
  const body = String(html)
    .replace(
      /<(script|style|noscript|svg|nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi,
      " "
    )
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(
      /<\/(p|div|li|tr|h[1-6]|section|article|br)\s*>|<br\s*\/?>/gi,
      "\n"
    )
    .replace(/<[^>]+>/g, " ");
  return decodeEntities(body)
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 1)
    .join("\n");
}

/** 응답 글자 인코딩을 헤더·meta 에서 읽어 해석한다 (법원 등 일부 공공 사이트는 EUC-KR). */
function decodeBody(buffer, contentType = "") {
  const head = buffer.subarray(0, 2048).toString("latin1");
  const label = (String(contentType).match(/charset=([\w-]+)/i) ||
    head.match(/<meta[^>]+charset=["']?([\w-]+)/i) ||
    [])[1];
  const name = String(label || "utf-8").toLowerCase();
  try {
    return new TextDecoder(
      /euc-?kr|ks_c_5601|cp949/.test(name) ? "euc-kr" : "utf-8"
    ).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

// 서버는 전역 undici 디스패처를 바꿔 두어서(utils/boot/patchSdkTimeouts) 내장 fetch 가 인증서
// 검증에 실패하는 경우가 있다. 외부 사이트 읽기는 node:https 를 직접 써서 그 영향을 받지 않게 한다.
function fetchText(url, { timeoutMs = FETCH_TIMEOUT_MS, redirects = 5 } = {}) {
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
          const next = new URL(res.headers.location, u).toString();
          return resolve(
            fetchText(next, { timeoutMs, redirects: redirects - 1 })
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
          if (size <= MAX_HTML_BYTES) chunks.push(c);
          else res.destroy();
        });
        res.on("close", () =>
          resolve(
            decodeBody(Buffer.concat(chunks), res.headers["content-type"])
          )
        );
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("시간 초과")));
    req.on("error", reject);
  });
}

/** 검색어 하나로 Bing 뉴스 RSS 를 읽어 기사 목록을 돌려준다 (일시 실패는 한 번 더 시도). */
async function searchNews(query) {
  const rssUrl = `https://www.bing.com/news/search?q=${encodeURIComponent(query)}&format=rss&setlang=ko-KR&cc=KR`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const items = parseNewsRss(await fetchText(rssUrl));
      if (items.length) return items;
    } catch (e) {
      const cause = e.code ? ` (${e.code})` : "";
      console.error(
        `[analysisReport] 뉴스 검색 실패 ${attempt}차: ${e.message}${cause}`
      );
    }
  }
  return [];
}

/**
 * 검색어 여러 개(이슈 + 키워드 변형)로 기사를 모아 중복을 없애고, 최신순 상위 기사의
 * 원문 본문까지 읽는다. 검색어 하나는 결과가 3~5건뿐인 경우가 많아 변형어로 넓힌다.
 */
async function collectNews(queries, { maxItems = 10, readCount = 7 } = {}) {
  const list = (Array.isArray(queries) ? queries : [queries])
    .map((q) => String(q || "").trim())
    .filter(Boolean);
  const batches = await Promise.all(list.map((q) => searchNews(q)));
  const seen = new Set();
  const items = batches
    .flat()
    .filter((it) => (seen.has(it.title) ? false : seen.add(it.title)))
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
    .slice(0, maxItems);
  if (!items.length) return [];

  return Promise.all(
    items.map(async (it, i) => {
      if (i >= readCount) return { ...it, body: null };
      try {
        const text = htmlToText(await fetchText(it.link));
        // 짧은 본문은 기사가 아니라 메뉴·광고 찌꺼기인 경우가 많아 읽지 못한 것으로 본다.
        return {
          ...it,
          body:
            text.length >= MIN_ARTICLE_CHARS
              ? text.slice(0, MAX_ARTICLE_CHARS)
              : null,
        };
      } catch (e) {
        return { ...it, body: null, readError: e.message };
      }
    })
  );
}

module.exports = {
  parseNewsRss,
  unwrapBingLink,
  htmlToText,
  decodeEntities,
  collectNews,
  fetchText,
  MAX_ARTICLE_CHARS,
};
