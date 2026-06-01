#!/usr/bin/env python3
"""
Analyzer под цель: извлечь из обсуждений ЧТО советовали купить (тикеры/ETF/бонды,
упоминаемые в контексте TFSA, CA/US) и КАКОЙ результат упоминался.

Разметка (НЕ финансовый вердикт — для отдельного анализа потом):
  advice      : buy | sell | hold | mention   (что рекомендовали)
  instrument  : stock | etf | bond | unknown   (тип инструмента, по эвристике)
  tfsa_mentioned : bool                         (упомянут ли TFSA рядом)
  region      : CA | US | both | unknown
  outcome     : up | down | profit | loss | flat | none  (что вышло, если сказано)
  tickers     : список тикеров

Склеивает несколько файлов, дедуп по id. Это извлечение сигналов, не совет.

Запуск:
  python analyzer.py extract_*.json --since 2024-01-01 --out advice.json
  python analyzer.py extract_*.json --format csv --out advice.csv
"""

import argparse, glob, json, re, csv
from datetime import datetime

# --- тикеры ---
TICKER_RE = re.compile(r"(?:\$[A-Z]{1,5}\b)|(?<![A-Za-z])[A-Z]{2,5}(?![A-Za-z])")
TICKER_STOP = {"OK","LOL","USD","EUR","CAD","RUB","CEO","IPO","ETF","FAQ","URL",
               "DM","PM","AM","USA","UK","EU","FB","ОК","TFSA","RRSP","RESP",
               "IRA","DRIP","YOLO","ATH","EPS","PE","YTD","CAGR"}

# Известные ETF-подсказки (расширяемо) — помогают классу instrument
ETF_HINTS = {"VFV","VOO","SPY","QQQ","VTI","XEQT","VEQT","VGRO","ZSP","XUS",
             "VDY","SCHD","VYM","ARKK","BND","XBB","ZAG","VAB","HXT","VCN","XIC"}

# --- лексика советов ---
BUY = ["купил","куплю","покупаю","买","buy","bought","buying","add","added",
       "брал","взял","набираю","accumulate","long","лонг","зашёл","зашел","beru","беру"]
SELL = ["продал","продаю","sell","sold","selling","шорт","short","скинул","вышел","выход","exit","dump","трим","trim"]
HOLD = ["держу","hold","holding","удерживаю","долгосрок","hodl","keep"]

# --- лексика результата ---
UP   = ["вырос","вырос","выросла","рост","взлетел","up","rose","gained","pump","ракета","moon","x2","x3","удвоил","утроил","плюс","green","зелён"]
DOWN = ["упал","упала","падение","рухнул","down","dropped","fell","dump","-","минус","red","красн","слил","просел"]
PROFIT = ["прибыль","профит","profit","заработал","plus","в плюсе","взял профит","реализовал прибыль","gain"]
LOSS = ["убыток","loss","потерял","слил","в минусе","минус","списал","зафиксировал убыток"]

# --- TFSA / регион ---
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
    """Разметка одного куска текста (пост или комментарий)."""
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


def load_all(paths):
    by_id = {}
    for path in paths:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f)
        posts = data["posts"] if isinstance(data, dict) and "posts" in data else data
        for p in posts:
            pid = p.get("id") or p.get("permalink") or f"{p.get('author')}|{(p.get('text') or '')[:60]}"
            by_id[pid] = p
    return list(by_id.values())



# ============================================================================
# АВТО-ПРОФИЛИРОВАНИЕ: анализатор сам смотрит, какие поля заполнены,
# и решает, какие метрики доверия вообще можно посчитать на этих данных.
# ============================================================================

FIELD_METRICS = {
    # поле в данных : (название метрики, как считать пригодность)
    "author":          "автор известен (база для частоты появления)",
    "authorProfile":   "стабильный id автора (точная дедупликация авторов)",
    "badges":          "роль-бейджи (admin/mod/top contributor)",
    "reactions":       "реакции (вовлечённость/популярность)",
    "ts":              "абсолютная дата (динамика во времени)",
    "commentCount":    "число комментариев (обсуждаемость)",
}

def fill_rate(values):
    n = len(values)
    if n == 0:
        return 0.0
    filled = sum(1 for v in values if v not in (None, "", [], {}, "(пусто)"))
    return filled / n

def profile_metrics(posts):
    """Смотрим, какие поля присутствуют и насколько заполнены — по постам и комментариям."""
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
    """Агрегаты по авторам: активность (частота), средние реакции, бейджи, окно дат."""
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
    # сортируем по активности (частоте появления) — то, чему вы хотите верить больше
    out.sort(key=lambda x: -x["appearances"])
    return out


def summarize_pack(path):
    """Прочитать repair-pack/v1 (лог + обезличенная структура страницы) и
    выдать машинно-читаемый диагноз. Печатает текст для человека и блок
    REPAIR-JSON, удобный для парсинга агентом."""
    with open(path, "r", encoding="utf-8") as f:
        pack = json.load(f)
    if pack.get("_schema") != "repair-pack/v1":
        return summarize_log(path)

    from collections import Counter
    prof = pack.get("profile", {})
    sels = prof.get("selectors", {})
    snap = pack.get("domSnapshot") or {}
    counts = snap.get("selectorCounts", {})
    log = pack.get("log", [])
    levels = Counter(e.get("level") for e in log)

    print(f"=== ПАКЕТ ПОЧИНКИ: {path} ===")
    print(f"Профиль: {prof.get('label')} ({prof.get('key')})  url~={prof.get('urlMatch')}")
    print(f"Сформирован: {pack.get('generatedAt')}")
    print(f"Лог: {pack.get('logSummary')}")

    print("\nТекущие селекторы и сколько элементов они находят СЕЙЧАС:")
    broken = []
    for name, sel in sels.items():
        n = counts.get(name, "-")
        flag = ""
        if isinstance(n, int):
            if n == -1:
                flag = "  ! НЕКОРРЕКТНЫЙ СИНТАКСИС"; broken.append(name)
            elif n == 0:
                flag = "  ! НИЧЕГО НЕ НАХОДИТ"; broken.append(name)
        print(f"  {name}: {sel!r} -> {n}{flag}")

    if snap:
        print(f"\nПостов на странице по postSelector: {snap.get('postsOnPage')}")
        print("Обезличенная СТРУКТУРА (для подбора новых селекторов):")
        for i, sk in enumerate(snap.get("skeletons", []), 1):
            print(f"  --- фрагмент {i} ---")
            for line in str(sk).splitlines():
                print("  " + line)
    else:
        print("\n! Структура не приложена. Починка селекторов будет вслепую -")
        print("  попросите пересохранить пакет на вкладке сайта.")

    if broken:
        cause = "stale_selectors"
        hint = "Сломаны: " + ", ".join(broken) + ". Подберите новые по структуре выше."
    elif levels.get("error", 0) and any(
        "error_streak" in str(e.get("where", "")) or e.get("stack") for e in log):
        cause = "parser_bug"
        hint = "Ошибка в коде парсера (есть стектрейсы). Чините parser.ts/engine.ts."
    elif any(
        e.get("where", "").endswith("blocked")
        or "block" in (e.get("code", "") or "")
        or "блокировк" in (e.get("msg", "") or "").lower()
        or "block" in (e.get("msg", "") or "").lower()
        for e in log
    ):
        cause = "blocked"
        hint = "Сигнал блокировки/капчи. Код не трогать, увеличить задержки."
    elif levels.get("error", 0) == 0 and levels.get("warn", 0) == 0:
        cause = "clean"
        hint = "Ошибок нет. Вероятно это запрос новой фичи, а не баг."
    else:
        cause = "unknown"
        hint = "Однозначной причины нет - смотрите лог и структуру."

    print("\n=== REPAIR-JSON (для агента) ===")
    print(json.dumps({
        "cause": cause, "brokenSelectors": broken, "hint": hint,
        "currentSelectors": sels, "selectorCounts": counts,
        "hasSnapshot": bool(snap), "logLevels": dict(levels),
    }, ensure_ascii=False, indent=2))
    print("\nЧто делать агенту:")
    print("  stale_selectors -> правьте ТОЛЬКО селекторы в src/lib/config.ts (данные).")
    print("  parser_bug      -> правьте parser.ts/engine.ts, затем npm run compile && npm run build.")
    print("  blocked         -> код не трогать, изменить настройки человечности.")
    print("  clean           -> вероятно запрос фичи; работайте по тексту задачи.")


def summarize_log(path):
    """Прочитать лог расширения и показать, что чинить."""
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    log = data.get("log", data) if isinstance(data, dict) else data
    meta = data.get("_meta", {}) if isinstance(data, dict) else {}

    from collections import Counter
    levels = Counter(e.get("level") for e in log)
    by_where = Counter(e.get("where") for e in log if e.get("level") in ("error", "warn"))

    print(f"=== ЛОГ РАСШИРЕНИЯ: {path} ===")
    if meta:
        print(f"Экспортирован: {meta.get('exportedAt')}, записей: {meta.get('entries')}")
        sel = meta.get("currentConfigSelectors")
        if sel:
            print("Селекторы на момент экспорта:")
            for k, v in sel.items():
                print(f"  {k}: {v}")
    print(f"\nПо уровням: {dict(levels)}")
    print("\nГде возникали ошибки/предупреждения (топ):")
    for where, n in by_where.most_common(15):
        print(f"  {where}: {n}")

    print("\nПоследние 20 ошибок и предупреждений:")
    shown = [e for e in log if e.get("level") in ("error", "warn")][-20:]
    for e in shown:
        line = f"  [{e.get('level')}] {e.get('t','')[:19]} {e.get('where')}: {e.get('msg')}"
        # подсветим полезный контекст
        for key in ("postSelector", "textSelector", "authorSelector", "reason", "gained", "err", "line"):
            if key in e:
                line += f" | {key}={e[key]}"
        print(line)

    # авто-подсказка
    print("\n=== ВЕРОЯТНАЯ ПРИЧИНА ===")
    if any("error_streak" in str(e.get("where","")) or "серия ошибок" in (e.get("msg","")) for e in log):
        print("  ⚠ Сбор остановлен из-за серии ошибок подряд. Смотрите ошибки выше — что-то системно сломано (вероятно, изменилась структура сайта).")
    elif any("empty_streak" in str(e.get("msg","")) or "устарели" in (e.get("msg","")) or "без данных" in (e.get("msg","")) for e in log):
        print("  ⚠ Похоже, селекторы устарели (посты без текста/автора). Нужно обновить postSelector/textSelector/authorSelector.")
    elif levels.get("error", 0) == 0 and levels.get("warn", 0) == 0:
        print("  ✓ Ошибок и предупреждений нет — программа отработала чисто.")
    elif any(e.get("where","").endswith("blocked") or "блокировк" in e.get("msg","") for e in log):
        print("  ⚠ Был сигнал блокировки/капчи — увеличьте задержки (пресет 'Параноик'), реже запускайте.")
    else:
        print("  Смотрите топ ошибок выше; пришлите этот файл для обновления программы.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inputs", nargs="*")
    ap.add_argument("--since", default=None, help="YYYY-MM-DD")
    ap.add_argument("--out", default="advice.json")
    ap.add_argument("--format", choices=["json","csv"], default="json")
    ap.add_argument("--min-score", type=int, default=2)
    ap.add_argument("--authors", default=None, help="путь для выгрузки сводки по авторам (JSON)")
    ap.add_argument("--log", default=None, help="прочитать лог-файл расширения и показать сводку ошибок")
    ap.add_argument("--pack", default=None, help="прочитать repair-pack/v1 (лог + структура) и выдать диагноз")
    args = ap.parse_args()

    # режим пакета починки: python analyzer.py --pack repair_pack_*.json
    if args.pack:
        summarize_pack(args.pack)
        return
    # режим разбора лога: python analyzer.py --log extractor_log_123.json
    if args.log:
        summarize_log(args.log)
        return

    if not args.inputs:
        print("Укажите входные файлы сбора или --log <файл лога>.")
        return

    paths = []
    for pat in args.inputs: paths.extend(glob.glob(pat))
    if not paths: print("Файлы не найдены."); return

    posts = load_all(paths)
    since_ts = datetime.fromisoformat(args.since).timestamp()*1000 if args.since else None

    rows = []   # плоские записи: одна строка = один совет/упоминание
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

    # авторские агрегаты (метрики доверия) — добавим частоту появления в каждую строку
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

    # выгрузка сводки по авторам, если попросили
    if args.authors:
        with open(args.authors, "w", encoding="utf-8") as f:
            json.dump(authors, f, ensure_ascii=False, indent=2)

    # АВТО-ОТЧЁТ: какие метрики доверия вообще возможны на этих данных
    metrics, n_units = profile_metrics(posts)

    # сводка
    from collections import Counter
    adv = Counter(r["advice"] for r in rows)
    tick = Counter()
    for r in rows:
        for t in r["tickers"].split(";"):
            if t: tick[t]+=1
    tfsa_n = sum(1 for r in rows if r["tfsa_mentioned"])

    print(f"Файлов: {len(paths)} | уникальных постов: {len(posts)} | размеченных советов/упоминаний: {len(rows)}")
    print(f"Сохранено: {args.out} ({args.format})")
    print(f"С упоминанием TFSA: {tfsa_n}")
    print("Советы:", dict(adv))
    print("Топ тикеров:", dict(tick.most_common(20)))
    print()
    print("=== КАКИЕ МЕТРИКИ ДОВЕРИЯ ВОЗМОЖНЫ НА ЭТИХ ДАННЫХ ===")
    for field, info in metrics.items():
        mark = "✓" if info["usable"] else "✗"
        print(f"  {mark} {info['metric']:55} (поле {field}, заполнено {int(info['fill_rate']*100)}%)")
    print()
    print(f"=== ТОП-10 АВТОРОВ ПО АКТИВНОСТИ (тем, кому верить больше) ===")
    for a in authors[:10]:
        badges = ("+" + ",".join(a["badges"])) if a["badges"] else ""
        react = f", ср.реакций {a['avg_reactions']}" if a["avg_reactions"] is not None else ""
        print(f"  {a['author']}: появлений {a['appearances']} (постов {a['posts']}, комм {a['comments']}){react} {badges}")
    if args.authors:
        print(f"\nПолная сводка по авторам: {args.authors}")


if __name__ == "__main__":
    main()
