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

const captchaBlocked = () => {
  const frames = document.querySelectorAll<HTMLElement>('iframe[src*="captcha"]');
  for (const f of frames) {
    if (/api2\/anchor/.test(f.getAttribute("src") || "")) continue;
    const r = f.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return true;
  }
  return false;
};

test("captcha-iframe block signal is FALSE on live habr (or stubbed fallback)", async () => {
  const page = await browser.newPage();
  await page.setExtraHTTPHeaders({
    "Accept-Language": "ru,en;q=0.9",
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  });

  await page.setContent(
    "<!doctype html><body><iframe src='https://www.google.com/recaptcha/api2/aframe' style='display:none'></iframe></body>",
  );
  expect(await page.evaluate(captchaBlocked), "hidden captcha iframe must NOT block").toBe(false);

  await page.setContent(
    "<!doctype html><body><iframe src='https://www.google.com/recaptcha/api2/anchor' style='width:300px;height:65px'></iframe></body>",
  );
  expect(await page.evaluate(captchaBlocked), "always-present reCAPTCHA anchor badge must NOT block").toBe(false);

  await page.setContent(
    "<!doctype html><body><iframe src='https://www.google.com/recaptcha/api2/bframe' style='width:400px;height:580px'></iframe></body>",
  );
  expect(await page.evaluate(captchaBlocked), "visibly rendered captcha challenge frame MUST block").toBe(true);

  const reachable: string[] = [];
  for (const url of [...PAGES, "https://habr.com/ru/articles/1041924/"]) {
    if (await tryGoto(page, url)) reachable.push(url);
  }

  if (!reachable.length) {
    console.log("[captcha-block] habr unreachable; stubbed DOM assertions covered the fix (hidden->ok, visible->block)");
    await page.close();
    return;
  }

  for (const url of reachable) {
    await tryGoto(page, url);
    await page.waitForTimeout(1500);
    const probe = await page.evaluate(() => {
      let visible = 0;
      const all = document.querySelectorAll('iframe[src*="captcha"]').length;
      for (const cap of document.querySelectorAll('iframe[src*="captcha"]')) {
        const r = (cap as HTMLElement).getBoundingClientRect();
        if (r.width > 0 && r.height > 0) visible++;
      }
      return { all, visible };
    });
    const blocked = await page.evaluate(captchaBlocked);
    console.log(
      `[captcha-block] ${url} -> captcha iframes total=${probe.all} rendered=${probe.visible} blocked=${blocked}`,
    );
    expect(blocked, `looksBlocked captcha signal must be false on ${url}`).toBe(false);
  }

  await page.close();
});
