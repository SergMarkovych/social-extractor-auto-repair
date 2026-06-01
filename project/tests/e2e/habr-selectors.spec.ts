/**
 * Live habr selector verification (AB#272 / AB#271).
 *
 * Replaces the user's manual "open Chrome and Test" step. Navigates to the
 * real habr feed and home page, counts each CANDIDATE selector against the live
 * DOM, and prints a table so the verified winners can be locked into the habr
 * preset in src/lib/config.ts.
 *
 * If habr is unreachable from this environment (network / anti-bot), the test
 * says so explicitly and does NOT fabricate counts — it falls back to flagging
 * the attribute-based defaults as the safe choice.
 *
 * Run:
 *   npx playwright install chromium   # one-time
 *   npm run test:e2e
 */
import { test, expect, chromium, type Browser, type Page } from "@playwright/test";

const PAGES = ["https://habr.com/ru/articles/", "https://habr.com/ru/"];

const CANDIDATES: Record<string, string[]> = {
  postSelector: ['article', '[class*="articles-list__item"]', 'article.tm-articles-list__item'],
  authorSelector: ['a[href*="/users/"]', 'a.tm-user-info__username'],
  permalinkSelector: ['a[href*="/articles/"]', 'a.tm-title__link'],
  timeSelector: ['time', '[class*="datetime-published"] time'],
  textSelector: ['.article-formatted-body', '[class*="article-formatted-body"]', '.tm-article-snippet__lead'],
};

let browser: Browser;

test.beforeAll(async () => {
  browser = await chromium.launch({ headless: true, args: ["--headless=new"] });
});
test.afterAll(async () => {
  await browser?.close();
});

async function tryGoto(page: Page, url: string): Promise<boolean> {
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    if (!resp || !resp.ok()) return false;
    await page.waitForSelector("article, [class*='articles-list__item']", { timeout: 15_000 }).catch(() => {});
    return true;
  } catch {
    return false;
  }
}

async function countOn(page: Page): Promise<Record<string, number>> {
  return page.evaluate((cands: Record<string, string[]>) => {
    const out: Record<string, number> = {};
    for (const sels of Object.values(cands)) {
      for (const sel of sels) {
        try {
          out[sel] = document.querySelectorAll(sel).length;
        } catch {
          out[sel] = -1;
        }
      }
    }
    return out;
  }, CANDIDATES);
}

test("verify habr selectors against the live DOM", async () => {
  const page = await browser.newPage();
  await page.setExtraHTTPHeaders({
    "Accept-Language": "ru,en;q=0.9",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  });

  let reachableUrl = "";
  for (const url of PAGES) {
    if (await tryGoto(page, url)) {
      reachableUrl = url;
      break;
    }
  }

  if (!reachableUrl) {
    console.log(
      "\n[habr-selectors] HABR UNREACHABLE from this environment (network/anti-bot). " +
        "No live counts gathered. Falling back to attribute-based defaults:\n" +
        "  postSelector       article\n" +
        "  authorSelector     a[href*=\"/users/\"]\n" +
        "  permalinkSelector  a[href*=\"/articles/\"]\n" +
        "  timeSelector       time\n" +
        "  textSelector       .tm-article-snippet__lead\n",
    );
    await page.close();
    test.skip(true, "habr unreachable from this environment; used attribute-based defaults");
    return;
  }

  const counts = await countOn(page);
  const postCount = counts["article"] || counts['[class*="articles-list__item"]'] || 0;

  const rows: string[] = [];
  rows.push(`\n[habr-selectors] LIVE COUNTS from ${reachableUrl}`);
  for (const [field, sels] of Object.entries(CANDIDATES)) {
    rows.push(`  ${field}`);
    for (const sel of sels) {
      rows.push(`    ${String(counts[sel]).padStart(5)}  ${sel}`);
    }
  }
  console.log(rows.join("\n"));

  const pickBest = (field: string): string => {
    const sels = CANDIDATES[field];
    if (field === "postSelector") {
      return sels.find((s) => counts[s] > 0) ?? sels[0];
    }
    const good = sels.filter((s) => counts[s] >= postCount && counts[s] > 0);
    if (good.length) return good.sort((a, b) => counts[a] - counts[b])[0];
    return sels.find((s) => counts[s] > 0) ?? sels[0];
  };

  const chosen: Record<string, string> = {};
  for (const field of Object.keys(CANDIDATES)) chosen[field] = pickBest(field);

  console.log("\n[habr-selectors] CHOSEN (per field):");
  for (const [field, sel] of Object.entries(chosen)) {
    console.log(`  ${field.padEnd(18)} ${sel}  (count=${counts[sel]})`);
  }

  expect(postCount).toBeGreaterThan(0);
  await page.close();
});
