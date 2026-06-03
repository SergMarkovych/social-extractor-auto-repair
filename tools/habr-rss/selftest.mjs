#!/usr/bin/env node
// ============================================================================
// Offline self-test for the collector's pure logic. No network, deterministic.
// Run:  node selftest.mjs   (exits non-zero on any failure)
//
// Guards the parsing/extraction/render that the whole tool depends on, so a
// future edit that breaks them fails loudly instead of silently producing junk.
// ============================================================================
import { parseItems, htmlToText, extractBodyHtml, parseJsonLd, renderHtml, toCsv, extractComments, fetchRetry } from "./collect.mjs";
import { parseAtom } from "./reddit.mjs";

let pass = 0;
let fail = 0;
function ok(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`);
  }
}

// --- parseItems: RSS item -> structured record ------------------------------
const RSS = `<rss><channel><title>chan</title>
<item>
  <title><![CDATA[Hello &amp; world]]></title>
  <link>https://habr.com/ru/articles/123/</link>
  <dc:creator>alice</dc:creator>
  <pubDate>Mon, 02 Jun 2026 08:30:08 +0300</pubDate>
  <category>python</category>
  <category>devops</category>
  <description><![CDATA[<p>Lead text</p>]]></description>
</item>
</channel></rss>`;
const items = parseItems(RSS);
ok("parseItems finds exactly one item (channel title excluded)", items.length === 1);
const it = items[0] || {};
ok("title decoded from CDATA + entities", it.title === "Hello & world");
ok("link captured", it.link === "https://habr.com/ru/articles/123/");
ok("author from dc:creator", it.author === "alice");
ok("hubs from categories", Array.isArray(it.hubs) && it.hubs.join(",") === "python,devops");
ok("pubDate -> ISO", typeof it.date === "string" && it.date.startsWith("2026-06-02T"));
ok("summary stripped of HTML", it.summary === "Lead text");
ok("id equals link (dedup key)", it.id === it.link);

// --- extractBodyHtml + htmlToText: full body from a page --------------------
const PAGE = `<html><body>
<div class="tm-article">noise</div>
<div class="article-formatted-body article-formatted-body_version-2">
  <p>First para.</p><div>nested <b>bold</b></div><ul><li>one</li><li>two</li></ul>
</div>
<footer>footer noise</footer></body></html>`;
const body = htmlToText(extractBodyHtml(PAGE));
ok("body includes article text", body.includes("First para.") && body.includes("nested bold"));
ok("body excludes outside-the-div noise", !body.includes("footer noise"));
ok("list items rendered", body.includes("one") && body.includes("two"));

// --- parseJsonLd ------------------------------------------------------------
const LD = `<script type="application/ld+json">{"@type":"Article","headline":"H","datePublished":"2026-06-02T08:30:08+03:00","image":"http://x/y.png"}</script>`;
const ld = parseJsonLd(LD) || {};
ok("parseJsonLd reads datePublished", ld.datePublished === "2026-06-02T08:30:08+03:00");
ok("parseJsonLd ignores malformed blocks gracefully", parseJsonLd("<script type=\"application/ld+json\">{bad</script>") === null);

// --- renderHtml: escaping + structure ---------------------------------------
const html = renderHtml([
  {
    title: "<b>x</b>", link: "u", author: "a", hubs: ["h1"], text: "body text", date: "2026-06-02",
    comments: [{ author: "cmuser", time: "2026-06-02", score: 3, level: 0, text: "a comment here" }],
  },
]);
ok("renderHtml escapes HTML in title", html.includes("&lt;b&gt;x&lt;/b&gt;") && !html.includes("<b>x</b>"));
ok("renderHtml has a card", html.includes('class="card"'));
ok("renderHtml has the search box", html.includes('id="q"'));
ok("renderHtml has the sort control", html.includes('id="sort"'));
ok("renderHtml includes body text (searchable via textContent)", html.includes("body text"));
ok("renderHtml renders comment author + text (searchable)", html.includes("cmuser") && html.includes("a comment here"));
ok("renderHtml card carries sort data attrs", html.includes('data-comments="1"') && html.includes("data-date="));
ok("renderHtml has a match-snippet slot", html.includes('class="snippet"'));
ok("renderHtml has a result-count status line", html.includes('id="status"'));
ok("renderHtml wires clickable hub-tag filtering", html.includes("classList.contains('hub')"));

// --- toCsv: header + escaping -----------------------------------------------
const csv = toCsv([{ date: "2026", author: 'a"b', title: "t", link: "l", hubs: ["x", "y"], summary: "s", text: "z" }]);
ok("toCsv has header row", csv.split("\n")[0].startsWith("date,datePublished,author,title,link,hubs"));
ok("toCsv escapes embedded quotes", csv.includes('"a""b"'));
ok("toCsv joins hubs with pipe", csv.includes('"x|y"'));

// --- extractComments: JSON comments API -> flat thread ----------------------
const CJSON = {
  comments: {
    "1": { id: 1, parentId: null, level: 0, timePublished: "2026-06-02T10:00:00+03:00", score: 5, message: "<p>Nice &amp; clear</p>", author: { alias: "bob" } },
    "2": { id: 2, parentId: 1, level: 1, timePublished: "2026-06-02T11:00:00+03:00", score: -1, message: "reply", author: { alias: "ann" } },
    "3": { id: 3, parentId: null, level: 0, status: "deleted", message: "gone", author: { alias: "x" } },
  },
};
const cm = extractComments(CJSON);
ok("extractComments skips deleted (2 of 3)", cm.length === 2);
ok("extractComments author from alias", cm[0].author === "bob");
ok("extractComments text stripped + decoded", cm[0].text === "Nice & clear");
ok("extractComments keeps level + parentId for threading", cm[1].level === 1 && cm[1].parentId === 1);
ok("extractComments keeps score", cm[0].score === 5 && cm[1].score === -1);

// --- parseAtom: Reddit Atom RSS -> common record shape ----------------------
const ATOM = `<feed><entry>
<author><name>/u/dev</name><uri>x</uri></author>
<category term="programming" label="r/programming"/>
<title>Hello &amp; World</title>
<published>2026-06-02T08:00:00+00:00</published>
<link href="https://www.reddit.com/r/programming/comments/abc/hello/"/>
<content type="html">&lt;div&gt;&lt;p&gt;Body with &amp;#39;quote&amp;#39;&lt;/p&gt;&lt;/div&gt;</content>
</entry></feed>`;
const ra = parseAtom(ATOM);
ok("parseAtom parses one entry", ra.length === 1);
ok("parseAtom decodes title entities", ra[0].title === "Hello & World");
ok("parseAtom strips /u/ from author", ra[0].author === "dev");
ok("parseAtom uses subreddit as hub", ra[0].hubs[0] === "programming");
ok("parseAtom date -> ISO", ra[0].date.startsWith("2026-06-02T"));
ok("parseAtom double-decodes content body", ra[0].text === "Body with 'quote'");

// --- fetchRetry: recover from transient failures, then give up --------------
{
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls < 3) throw new Error("ECONNRESET");
    return { status: 200, ok: true };
  };
  const res = await fetchRetry("x", {}, 3, 0);
  ok("fetchRetry recovers after transient failures", res.status === 200 && calls === 3);

  calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("down");
  };
  let threw = false;
  try {
    await fetchRetry("x", {}, 2, 0);
  } catch {
    threw = true;
  }
  ok("fetchRetry gives up after max tries", threw && calls === 2);
  globalThis.fetch = realFetch;
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
