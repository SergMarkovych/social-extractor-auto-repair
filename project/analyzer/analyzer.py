#!/usr/bin/env python3
"""
Analyzer for the goal: extract from discussions WHAT people advised buying
(tickers/ETFs/bonds mentioned in the context of TFSA, CA/US) and WHAT outcome
was mentioned.

Labeling (NOT a financial verdict — for separate analysis later):
  advice      : buy | sell | hold | mention   (what was recommended)
  instrument  : stock | etf | bond | unknown   (instrument type, by heuristic)
  tfsa_mentioned : bool                         (whether TFSA was mentioned nearby)
  region      : CA | US | both | unknown
  outcome     : up | down | profit | loss | flat | none  (what happened, if stated)
  tickers     : list of tickers

Merges several files, dedup by id. This is signal extraction, not advice.

Run:
  python analyzer.py extract_*.json --since 2024-01-01 --out advice.json
  python analyzer.py extract_*.json --format csv --out advice.csv
"""

import argparse, glob, json, re, csv, sys
from datetime import datetime

# Windows consoles default stdout to cp1252, which cannot encode the report's
# check-mark glyphs (✓/✗) and would crash mid-output. Force UTF-8 so the
# analyzer runs the same everywhere.
try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

# --- tickers ---
TICKER_RE = re.compile(r"(?:\$[A-Z]{1,5}\b)|(?<![A-Za-z])[A-Z]{2,5}(?![A-Za-z])")
TICKER_STOP = {"OK","LOL","USD","EUR","CAD","RUB","CEO","IPO","ETF","FAQ","URL",
               "DM","PM","AM","USA","UK","EU","FB","ОК","TFSA","RRSP","RESP",
               "IRA","DRIP","YOLO","ATH","EPS","PE","YTD","CAGR"}

# Known ETF hints (extensible) — help the instrument class
ETF_HINTS = {"VFV","VOO","SPY","QQQ","VTI","XEQT","VEQT","VGRO","ZSP","XUS",
             "VDY","SCHD","VYM","ARKK","BND","XBB","ZAG","VAB","HXT","VCN","XIC"}

# --- advice lexicon ---
BUY = ["купил","куплю","покупаю","买","buy","bought","buying","add","added",
       "брал","взял","набираю","accumulate","long","лонг","зашёл","зашел","beru","беру"]
SELL = ["продал","продаю","sell","sold","selling","шорт","short","скинул","вышел","выход","exit","dump","трим","trim"]
HOLD = ["держу","hold","holding","удерживаю","долгосрок","hodl","keep"]

# --- outcome lexicon ---
UP   = ["вырос","вырос","выросла","рост","взлетел","up","rose","gained","pump","ракета","moon","x2","x3","удвоил","утроил","плюс","green","зелён"]
DOWN = ["упал","упала","падение","рухнул","down","dropped","fell","dump","-","минус","red","красн","слил","просел"]
PROFIT = ["прибыль","профит","profit","заработал","plus","в плюсе","взял профит","реализовал прибыль","gain"]
LOSS = ["убыток","loss","потерял","слил","в минусе","минус","списал","зафиксировал убыток"]

# --- TFSA / region ---
TFSA = ["tfsa","тфса","тфс","tax-free"]
CA_HINTS = ["канад","canada",".to","tsx","cad","rrsp","wealthsimple","questrade","tfsa"]
US_HINTS = ["сша","u.s.","usa","nyse","nasdaq","roth","ira","robinhood","fidelity"]

NUM_RE = re.compile(r"\d+[.,]?\d*\s*%?")


def low(t): return (t or "").lower()

def find_tickers(text):
    out = set()
    for m in TICKER_RE.findall(text or ""):
        t = m.lstrip("$")
        if t and t not in TICKER_STOP:
            out.add(t)
    return sorted(out)

def any_in(text, words):
    l = low(text)
    return any(w in l for w in words)

def classify_advice(text):
    if any_in(text, BUY):  return "buy"
    if any_in(text, SELL): return "sell"
    if any_in(text, HOLD): return "hold"
    return "mention"

def classify_instrument(text, tickers):
    l = low(text)
    if any(t in ETF_HINTS for t in tickers) or "etf" in l or "фонд" in l: return "etf"
    if "бонд" in l or "облига" in l or "bond" in l or "treasur" in l or "gic" in l: return "bond"
    if tickers: return "stock"
    return "unknown"

def classify_region(text):
    l = low(text)
    ca = any(h in l for h in CA_HINTS)
    us = any(h in l for h in US_HINTS)
    if ca and us: return "both"
    if ca: return "CA"
    if us: return "US"
    return "unknown"

def classify_outcome(text):
    l = low(text)
    if any(w in l for w in PROFIT): return "profit"
    if any(w in l for w in LOSS):   return "loss"
    if any(w in l for w in UP):     return "up"
    if any(w in l for w in DOWN):   return "down"
    return "none"

def tfsa_mentioned(text):
    return any(w in low(text) for w in TFSA)

def relevance(text, tickers, advice):
    s = 0
    s += len(tickers) * 2
    if advice in ("buy","sell","hold"): s += 2
    if tfsa_mentioned(text): s += 3
    if tickers and NUM_RE.search(text or ""): s += 1
    return s


def analyze_unit(text):
    """Label a single piece of text (post or comment)."""
    tickers = find_tickers(text)
    advice = classify_advice(text)
    return {
        "advice": advice,
        "instrument": classify_instrument(text, tickers),
        "tfsa_mentioned": tfsa_mentioned(text),
        "region": classify_region(text),
        "outcome": classify_outcome(text),
        "tickers": tickers,
        "score": relevance(text, tickers, advice),
    }


def read_json(path):
    """Read + parse a JSON file. Returns (data, None) or (None, error_message)
    — never raises — so callers can report a clear message instead of crashing."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f), None
    except FileNotFoundError:
        return None, "file not found"
    except json.JSONDecodeError as e:
        return None, f"not valid JSON ({e.msg} at line {e.lineno})"
    except OSError as e:
        return None, f"could not read ({e})"


def load_all(paths):
    by_id = {}
    for path in paths:
        data, err = read_json(path)
        if err:
            print(f"  ! skipping {path}: {err}")
            continue
        if isinstance(data, dict) and "posts" in data:
            posts = data["posts"]
        elif isinstance(data, list):
            posts = data
        else:
            print(f"  ! skipping {path}: expected an object with a 'posts' array, or a list of posts")
            continue
        if not isinstance(posts, list):
            print(f"  ! skipping {path}: 'posts' is not a list")
            continue
        for p in posts:
            if not isinstance(p, dict):
                continue  # ignore non-object entries
            pid = p.get("id") or p.get("permalink") or f"{p.get('author')}|{(p.get('text') or '')[:60]}"
            by_id[pid] = p
    return list(by_id.values())



# ============================================================================
# AUTO-PROFILING: the analyzer itself looks at which fields are filled in
# and decides which trust metrics can be computed at all on this data.
# ============================================================================

FIELD_METRICS = {
    # data field : (metric name, how to judge usability)
    "author":          "author is known (basis for appearance frequency)",
    "authorProfile":   "stable author id (exact author deduplication)",
    "badges":          "role badges (admin/mod/top contributor)",
    "reactions":       "reactions (engagement/popularity)",
    "ts":              "absolute date (dynamics over time)",
    "commentCount":    "number of comments (discussability)",
}

def fill_rate(values):
    n = len(values)
    if n == 0:
        return 0.0
    filled = sum(1 for v in values if v not in (None, "", [], {}, "(пусто)"))
    return filled / n

def profile_metrics(posts):
    """Look at which fields are present and how filled they are — across posts and comments."""
    units = []
    for p in posts:
        units.append(p)
        units.extend(p.get("comments", []))
    report = {}
    for field, desc in FIELD_METRICS.items():
        vals = [u.get(field) for u in units]
        present = any(field in u for u in units)
        rate = fill_rate(vals)
        report[field] = {
            "metric": desc,
            "present_in_data": present,
            "fill_rate": round(rate, 2),
            "usable": present and rate >= 0.1,
        }
    return report, len(units)

def aggregate_authors(posts):
    """Per-author aggregates: activity (frequency), average reactions, badges, date window."""
    from collections import defaultdict
    agg = defaultdict(lambda: {
        "appearances": 0, "posts": 0, "comments": 0,
        "reactions_sum": 0, "reactions_n": 0,
        "badges": set(), "first_ts": None, "last_ts": None,
        "profile": None,
    })
    def touch(author, profile, is_post, reactions, badges, ts):
        if not author:
            return
        a = agg[author]
        a["appearances"] += 1
        if is_post: a["posts"] += 1
        else: a["comments"] += 1
        if reactions is not None:
            a["reactions_sum"] += reactions; a["reactions_n"] += 1
        for b in (badges or []): a["badges"].add(b)
        if profile and not a["profile"]: a["profile"] = profile
        if ts:
            a["first_ts"] = ts if a["first_ts"] is None else min(a["first_ts"], ts)
            a["last_ts"] = ts if a["last_ts"] is None else max(a["last_ts"], ts)

    for p in posts:
        touch(p.get("author"), p.get("authorProfile"), True,
              p.get("reactions"), p.get("badges"), p.get("ts"))
        for c in p.get("comments", []):
            touch(c.get("author"), c.get("authorProfile"), False,
                  c.get("reactions"), c.get("badges"), p.get("ts"))

    out = []
    for author, a in agg.items():
        avg_react = round(a["reactions_sum"] / a["reactions_n"], 1) if a["reactions_n"] else None
        span_days = None
        if a["first_ts"] and a["last_ts"]:
            span_days = round((a["last_ts"] - a["first_ts"]) / 86400000, 1)
        out.append({
            "author": author,
            "profile": a["profile"],
            "appearances": a["appearances"],
            "posts": a["posts"],
            "comments": a["comments"],
            "avg_reactions": avg_react,
            "badges": sorted(a["badges"]),
            "active_span_days": span_days,
        })
    # sort by activity (appearance frequency) — what you want to trust more
    out.sort(key=lambda x: -x["appearances"])
    return out


def summarize_pack(path):
    """Read a repair-pack/v1 (log + anonymized page structure) and emit a
    machine-readable diagnosis. Prints human-readable text and a REPAIR-JSON
    block convenient for an agent to parse."""
    pack, err = read_json(path)
    if err:
        print(f"  ! cannot read pack {path}: {err}")
        return
    if not isinstance(pack, dict):
        print(f"  ! {path} is not a repair-pack object")
        return
    if pack.get("_schema") != "repair-pack/v1":
        return summarize_log(path)

    from collections import Counter
    prof = pack.get("profile", {})
    sels = prof.get("selectors", {})
    snap = pack.get("domSnapshot") or {}
    counts = snap.get("selectorCounts", {})
    log = pack.get("log", [])
    levels = Counter(e.get("level") for e in log)

    print(f"=== REPAIR PACK: {path} ===")
    print(f"Profile: {prof.get('label')} ({prof.get('key')})  url~={prof.get('urlMatch')}")
    print(f"Generated: {pack.get('generatedAt')}")
    print(f"Log: {pack.get('logSummary')}")

    print("\nCurrent selectors and how many elements they find NOW:")
    broken = []
    for name, sel in sels.items():
        n = counts.get(name, "-")
        flag = ""
        if isinstance(n, int):
            if n == -1:
                flag = "  ! INVALID SYNTAX"; broken.append(name)
            elif n == 0:
                flag = "  ! FINDS NOTHING"; broken.append(name)
        print(f"  {name}: {sel!r} -> {n}{flag}")

    if snap:
        print(f"\nPosts on page by postSelector: {snap.get('postsOnPage')}")
        print("Anonymized STRUCTURE (for picking new selectors):")
        for i, sk in enumerate(snap.get("skeletons", []), 1):
            print(f"  --- fragment {i} ---")
            for line in str(sk).splitlines():
                print("  " + line)
    else:
        print("\n! No structure attached. Selector repair will be blind -")
        print("  ask to re-save the pack on the site tab.")

    if broken:
        cause = "stale_selectors"
        hint = "Broken: " + ", ".join(broken) + ". Pick new ones based on the structure above."
    elif levels.get("error", 0) and any(
        "error_streak" in str(e.get("where", "")) or e.get("stack") for e in log):
        cause = "parser_bug"
        hint = "Error in parser code (stack traces present). Fix parser.ts/engine.ts."
    elif any(
        e.get("where", "").endswith("blocked")
        or "block" in (e.get("code", "") or "")
        or "блокировк" in (e.get("msg", "") or "").lower()
        or "block" in (e.get("msg", "") or "").lower()
        for e in log
    ):
        cause = "blocked"
        hint = "Block/captcha signal. Do not touch the code, increase delays."
    elif levels.get("error", 0) == 0 and levels.get("warn", 0) == 0:
        cause = "clean"
        hint = "No errors. Probably a new-feature request, not a bug."
    else:
        cause = "unknown"
        hint = "No clear-cut cause - check the log and structure."

    print("\n=== REPAIR-JSON (for the agent) ===")
    print(json.dumps({
        "cause": cause, "brokenSelectors": broken, "hint": hint,
        "currentSelectors": sels, "selectorCounts": counts,
        "hasSnapshot": bool(snap), "logLevels": dict(levels),
    }, ensure_ascii=False, indent=2))
    print("\nWhat the agent should do:")
    print("  stale_selectors -> edit ONLY the selectors in src/lib/config.ts (data).")
    print("  parser_bug      -> edit parser.ts/engine.ts, then npm run compile && npm run build.")
    print("  blocked         -> do not touch the code, change the humanization settings.")
    print("  clean           -> probably a feature request; work from the task text.")


def summarize_log(path):
    """Read the extension log and show what to fix."""
    data, err = read_json(path)
    if err:
        print(f"  ! cannot read log {path}: {err}")
        return
    log = data.get("log", data) if isinstance(data, dict) else data
    meta = data.get("_meta", {}) if isinstance(data, dict) else {}

    from collections import Counter
    levels = Counter(e.get("level") for e in log)
    by_where = Counter(e.get("where") for e in log if e.get("level") in ("error", "warn"))

    print(f"=== EXTENSION LOG: {path} ===")
    if meta:
        print(f"Exported: {meta.get('exportedAt')}, entries: {meta.get('entries')}")
        sel = meta.get("currentConfigSelectors")
        if sel:
            print("Selectors at export time:")
            for k, v in sel.items():
                print(f"  {k}: {v}")
    print(f"\nBy level: {dict(levels)}")
    print("\nWhere errors/warnings occurred (top):")
    for where, n in by_where.most_common(15):
        print(f"  {where}: {n}")

    print("\nLast 20 errors and warnings:")
    shown = [e for e in log if e.get("level") in ("error", "warn")][-20:]
    for e in shown:
        line = f"  [{e.get('level')}] {e.get('t','')[:19]} {e.get('where')}: {e.get('msg')}"
        # highlight useful context
        for key in ("postSelector", "textSelector", "authorSelector", "reason", "gained", "err", "line"):
            if key in e:
                line += f" | {key}={e[key]}"
        print(line)

    # auto-hint
    print("\n=== LIKELY CAUSE ===")
    if any("error_streak" in str(e.get("where","")) or "серия ошибок" in (e.get("msg","")) for e in log):
        print("  ⚠ Collection stopped due to a streak of consecutive errors. See the errors above — something is systemically broken (likely the site structure changed).")
    elif any("empty_streak" in str(e.get("msg","")) or "устарели" in (e.get("msg","")) or "без данных" in (e.get("msg","")) for e in log):
        print("  ⚠ Selectors look stale (posts without text/author). Update postSelector/textSelector/authorSelector.")
    elif levels.get("error", 0) == 0 and levels.get("warn", 0) == 0:
        print("  ✓ No errors or warnings — the program ran cleanly.")
    elif any(e.get("where","").endswith("blocked") or "блокировк" in e.get("msg","") for e in log):
        print("  ⚠ There was a block/captcha signal — increase delays (the 'Paranoid' preset), run less often.")
    else:
        print("  See the top errors above; send this file in to update the program.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="*")
    ap.add_argument("--since", default=None, help="YYYY-MM-DD")
    ap.add_argument("--out", default="advice.json")
    ap.add_argument("--format", choices=["json","csv"], default="json")
    ap.add_argument("--min-score", type=int, default=2)
    ap.add_argument("--authors", default=None, help="path to export the author summary (JSON)")
    ap.add_argument("--log", default=None, help="read an extension log file and show an error summary")
    ap.add_argument("--pack", default=None, help="read a repair-pack/v1 (log + structure) and emit a diagnosis")
    args = ap.parse_args()

    # repair-pack mode: python analyzer.py --pack repair_pack_*.json
    if args.pack:
        summarize_pack(args.pack)
        return
    # log-parsing mode: python analyzer.py --log extractor_log_123.json
    if args.log:
        summarize_log(args.log)
        return

    if not args.inputs:
        print("Specify input collection files or --log <log file>.")
        return

    paths = []
    for pat in args.inputs: paths.extend(glob.glob(pat))
    if not paths: print("No files found."); return

    posts = load_all(paths)
    since_ts = datetime.fromisoformat(args.since).timestamp()*1000 if args.since else None

    rows = []   # flat records: one row = one piece of advice/mention
    for p in posts:
        if since_ts and p.get("ts") and p["ts"] < since_ts:
            continue
        units = [("post", p, p.get("author"), p.get("text"))]
        for c in p.get("comments", []):
            units.append(("comment", c, c.get("author"), c.get("text")))
        for kind, unit, author, text in units:
            m = analyze_unit(text)
            if m["score"] < args.min_score:
                continue
            rows.append({
                "source": kind,
                "author": author,
                "author_badges": ";".join(unit.get("badges", []) or []),
                "author_reactions": unit.get("reactions"),
                "advice": m["advice"],
                "instrument": m["instrument"],
                "tickers": ";".join(m["tickers"]),
                "tfsa_mentioned": m["tfsa_mentioned"],
                "region": m["region"],
                "outcome": m["outcome"],
                "score": m["score"],
                "permalink": p.get("permalink"),
                "timeLabel": p.get("timeLabel"),
                "text": (text or "").replace("\n"," ").strip()[:500],
            })

    rows.sort(key=lambda r: -r["score"])

    # author aggregates (trust metrics) — add appearance frequency to each row
    authors = aggregate_authors(posts)
    appear = {a["author"]: a["appearances"] for a in authors}
    for r in rows:
        r["author_appearances"] = appear.get(r["author"], 0)

    if args.format == "csv":
        cols = ["source","author","author_appearances","author_badges","author_reactions",
                "advice","instrument","tickers","tfsa_mentioned",
                "region","outcome","score","timeLabel","permalink","text"]
        with open(args.out, "w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=cols)
            w.writeheader()
            for r in rows: w.writerow(r)
    else:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(rows, f, ensure_ascii=False, indent=2)

    # export author summary, if requested
    if args.authors:
        with open(args.authors, "w", encoding="utf-8") as f:
            json.dump(authors, f, ensure_ascii=False, indent=2)

    # AUTO-REPORT: which trust metrics are even possible on this data
    metrics, n_units = profile_metrics(posts)

    # summary
    from collections import Counter
    adv = Counter(r["advice"] for r in rows)
    tick = Counter()
    for r in rows:
        for t in r["tickers"].split(";"):
            if t: tick[t]+=1
    tfsa_n = sum(1 for r in rows if r["tfsa_mentioned"])

    print(f"Files: {len(paths)} | unique posts: {len(posts)} | labeled advice/mentions: {len(rows)}")
    print(f"Saved: {args.out} ({args.format})")
    print(f"With TFSA mention: {tfsa_n}")
    print("Advice:", dict(adv))
    print("Top tickers:", dict(tick.most_common(20)))
    print()
    print("=== WHICH TRUST METRICS ARE POSSIBLE ON THIS DATA ===")
    for field, info in metrics.items():
        mark = "✓" if info["usable"] else "✗"
        print(f"  {mark} {info['metric']:55} (field {field}, {int(info['fill_rate']*100)}% filled)")
    print()
    print(f"=== TOP 10 AUTHORS BY ACTIVITY (the ones to trust more) ===")
    for a in authors[:10]:
        badges = ("+" + ",".join(a["badges"])) if a["badges"] else ""
        react = f", avg reactions {a['avg_reactions']}" if a["avg_reactions"] is not None else ""
        print(f"  {a['author']}: appearances {a['appearances']} (posts {a['posts']}, comments {a['comments']}){react} {badges}")
    if args.authors:
        print(f"\nFull author summary: {args.authors}")


if __name__ == "__main__":
    main()
