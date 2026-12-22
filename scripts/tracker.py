"""python scripts/tracker.py commit   record data/scored.json, write daily report
   python scripts/tracker.py weekly   print this week's numbers
   python scripts/tracker.py answer ID FILE   answer a question Sunil asked in the app
"""
import csv, json, os, re, sys, time
from contextlib import contextmanager
from collections import Counter
from datetime import date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRACKER = ROOT / "tracker.csv"
MAX = {"skills": 35, "role": 25, "experience": 15, "location_shift": 15, "certs_domain": 10}
FIELDS = ["id", "status", "decision", "score", "company", "title", "location", "url", "posted", "found",
          "matches", "gaps", "flags", "applied_on", "notes", "raw", "missing"]


def read_json(name, default):
    p = ROOT / name
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else default


def write_json(name, value):
    p = ROOT / name
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(value, indent=1, ensure_ascii=False), encoding="utf-8")
    tmp.replace(p)


@contextmanager
def locked():
    """Stop the web app and the daily run from overwriting each other's changes."""
    lock, end = ROOT / "data/.lock", time.time() + 10
    lock.parent.mkdir(exist_ok=True)  # data/ is not in the repository
    while True:
        try:
            os.close(os.open(lock, os.O_CREAT | os.O_EXCL))
            break
        except (FileExistsError, PermissionError):
            try:
                if time.time() - lock.stat().st_mtime > 60:
                    lock.unlink()  # left behind by a crash
                    continue
            except OSError:
                pass
            if time.time() > end:
                raise RuntimeError("The job data is busy. Try again in a moment.")
            time.sleep(0.1)
    try:
        yield
    finally:
        lock.unlink(missing_ok=True)


def apply_decision(row, cfg, answers):
    """Score = raw score, held below 'apply' while a required skill is not confirmed as hands-on."""
    if row.get("raw") in ("", None):
        return
    have = {k.lower() for k, v in answers.get("skills", {}).items() if v == "hands-on"}
    unmet = [m for m in (row.get("missing") or "").split("; ") if m and m.lower() not in have]
    score = int(row["raw"])
    if unmet:
        score = min(score, cfg["apply_score"] - 1)
    row["score"] = score
    row["decision"] = "apply" if score >= cfg["apply_score"] else "review" if score >= cfg["review_score"] else "skip"


def redecide(rows):
    cfg, answers = read_json("config/settings.json", {}), read_json("config/answers.json", {})
    for r in rows:
        if r["status"] == "new":
            apply_decision(r, cfg, answers)


def parse_date(s):
    for f in ("%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y"):  # Excel may rewrite dates
        try:
            return datetime.strptime((s or "").strip(), f).date()
        except ValueError:
            pass


def load():
    if not TRACKER.exists():
        return []
    with TRACKER.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def save(rows):
    tmp = TRACKER.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, FIELDS, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
    try:
        tmp.replace(TRACKER)
    except PermissionError:
        tmp.unlink()
        raise RuntimeError("tracker.csv is open in another program (Excel?). Nothing was saved. Close it and try again.")


def safe(v):
    v = re.sub(r"\s+", " ", str(v)).strip()
    return "'" + v if v and v[0] in "=+-@" else v


def commit():
    cfg = json.loads((ROOT / "config/settings.json").read_text(encoding="utf-8"))
    answers = read_json("config/answers.json", {})
    cand = json.loads((ROOT / "data/candidates.json").read_text(encoding="utf-8"))
    scored = json.loads((ROOT / "data/scored.json").read_text(encoding="utf-8"))
    jobs, rows, today = cand["jobs"], load(), date.today().isoformat()
    by_url = {s["url"]: s for s in scored}
    problems = [f"not scored: {j['title']} {j['url']}" for j in jobs if j["url"] not in by_url]
    problems += [f"missing_must_have is no longer used; list the skills in 'missing': {s['url']}"
                 for s in scored if s.get("missing_must_have") and not s.get("missing")]
    problems += [f"missing must be a list: {s['url']}" for s in scored if not isinstance(s.get("missing", []), list)]
    problems += [f"not a fetched job: {u}" for u in by_url if u not in {j["url"] for j in jobs}]
    for s in scored:
        if s.get("skip"):
            continue
        for k, m in MAX.items():
            v = s.get("scores", {}).get(k)
            if not isinstance(v, (int, float)) or not 0 <= v <= m:
                problems.append(f"{k} must be 0-{m}: {s['url']}")
    if problems:
        sys.exit("Fix data/scored.json; nothing was saved:\n" + "\n".join(problems))

    known = {r["url"] for r in rows}
    next_id = max([int(r["id"]) for r in rows] or [0]) + 1
    new = []
    for j in jobs:
        s = by_url[j["url"]]
        if j["url"] in known:
            continue
        if s.get("skip"):
            d = dict(raw="", missing="", score="", decision="skip")
        else:
            d = dict(raw=round(sum(s["scores"][k] for k in MAX)), missing="; ".join(s.get("missing", [])))
            apply_decision(d, cfg, answers)
        new.append(dict(d, id=next_id, status="skipped" if d["decision"] == "skip" else "new",
                        company=safe(j["company"]), title=safe(j["title"]), location=safe(f"{j['location']} ({j['work_mode']})"),
                        url=j["url"], posted=j["posted"], found=today, matches=safe(s.get("matches", "")),
                        gaps=safe(s.get("skip") or s.get("gaps", "")), flags=safe(s.get("flags", "")), applied_on="", notes=""))
        next_id += 1
    rows += new
    redecide(rows)
    save(rows)

    # Report covers everything found today, so a rerun does not lose the morning's jobs.
    todays = [r for r in rows if parse_date(r["found"]) == date.today()]
    top = sorted((r for r in todays if r["decision"] != "skip"), key=lambda r: -int(r["score"]))
    out = [f"# Job shortlist, {today}", "",
           f"{len(todays)} new jobs checked: {sum(r['decision'] == 'apply' for r in top)} to apply, "
           f"{sum(r['decision'] == 'review' for r in top)} to review, {len(todays) - len(top)} skipped.", ""]
    if cand["errors"]:
        out += ["**Sources that failed today:** " + "; ".join(cand["errors"]), ""]
    for r in top[:cfg["daily_limit"]]:
        out += [f"## {r['score']}: {r['title']}, {r['company']}", "",
                f"**{r['decision'].title()}** | ID {r['id']} | {r['location']} | posted {r['posted']} | [Open job]({r['url']})", "",
                f"- Matches: {r['matches']}", f"- Gaps: {r['gaps'] or 'none found'}"]
        if r["flags"]:
            out.append(f"- Check first: {r['flags']}")
        pack = ROOT / "applications" / f"{int(r['id']):03d}.md"
        if pack.exists():
            out.append(f"- Application pack: [open](../applications/{pack.name})")
        out.append("")
    if len(top) > cfg["daily_limit"]:
        out += [f"{len(top) - cfg['daily_limit']} more are in tracker.csv.", ""]
    due = [r for r in rows if r["status"].strip().lower() == "applied" and parse_date(r["applied_on"])
           and parse_date(r["applied_on"]) <= date.today() - timedelta(days=7)]
    if due:
        out += ["## Follow up (applied 7+ days ago)", ""] + [f"- {r['title']}, {r['company']} (ID {r['id']})" for r in due] + [""]
    skipped = [r for r in todays if r["decision"] == "skip"]
    if skipped:
        out += ["## Skipped", ""] + [f"- {r['title']}, {r['company']}: {r['gaps']}" for r in skipped]
    (ROOT / "daily").mkdir(exist_ok=True)
    path = ROOT / "daily" / f"{today}.md"
    path.write_text("\n".join(out) + "\n", encoding="utf-8")
    print(f"{len(new)} added. Report: {path}")
    for r in top:
        print(r["id"], r["decision"], r["score"], r["company"], "|", r["title"])


def weekly():
    rows, since = load(), date.today() - timedelta(days=7)
    week = [r for r in rows if parse_date(r["found"]) and parse_date(r["found"]) > since]
    print("Found this week:", len(week), dict(Counter(r["decision"] for r in week)))
    print("All-time status:", dict(Counter(r["status"].strip().lower() for r in rows)))
    print("Gaps on apply/review jobs:")
    for r in week:
        if r["decision"] != "skip":
            print(f"- [{r['score']}] {r['title']}, {r['company']}: {r['gaps']}")


def answer():
    items = read_json("data/requests.json", [])
    item = next((i for i in items if str(i["id"]) == sys.argv[2]), None) or sys.exit("No question with that ID.")
    item["answer"] = Path(sys.argv[3]).read_text(encoding="utf-8").strip()
    item["answered"] = date.today().isoformat()
    write_json("data/requests.json", items)
    print("Answer saved.")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd = {"commit": commit, "weekly": weekly, "answer": answer}.get(sys.argv[1] if len(sys.argv) > 1 else "")
    if not cmd or (cmd is answer and len(sys.argv) != 4):
        sys.exit(__doc__)
    try:
        with locked():
            cmd()
    except RuntimeError as e:
        sys.exit(str(e))
