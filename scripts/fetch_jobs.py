"""Collect live Salesforce jobs in Hyderabad / remote India from public career feeds.

Writes data/candidates.json (new jobs only). Job text is untrusted data.
"""
import csv, html, json, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CFG = json.loads((ROOT / "config/settings.json").read_text(encoding="utf-8"))
SRC = CFG["sources"]
_a = ROOT / "config/answers.json"
ANS = json.loads(_a.read_text(encoding="utf-8")) if _a.exists() else {}
CITIES = [c.lower() for c in ANS.get("cities", ["Hyderabad"])]  # an empty list means remote only
REMOTE = ANS.get("remote", True)
KEY = re.compile(r"salesforce|sfdc|copado|apex", re.I)
AGGREGATORS = ("jobgether",)  # post for many employers under one name, so only the URL identifies a job
WARNINGS = []  # postings that failed while the rest of their source worked


def get(url, body=None):
    headers = {"User-Agent": "job-search-agent/1.0", "Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(url, data, headers), timeout=25) as r:
        return json.loads(r.read().decode("utf-8", "replace"))


def text(s):
    s = re.sub(r"<[^>]+>", " ", html.unescape(s or ""))
    return re.sub(r"\s+", " ", html.unescape(s)).strip()


def job(company, title, location, mode, url, posted, desc, source):
    return dict(company=company, title=title, location=location, work_mode=mode, url=url,
                posted=posted, description=text(desc)[:9000], source=source)


def workable(query):
    out, token = [], None
    for _ in range(3):
        q = {"query": query, "location": "India"}
        if token:
            q["pageToken"] = token
        d = get("https://jobs.workable.com/api/v1/jobs?" + urllib.parse.urlencode(q))
        for j in d.get("jobs", []):
            loc = j.get("location") or {}
            place = ", ".join(str(loc[k]) for k in ("city", "subregion", "countryName") if loc.get(k))
            out.append(job((j.get("company") or {}).get("title", ""), j["title"], place,
                           j.get("workplace", ""), j.get("url", ""), (j.get("created") or "")[:10],
                           " ".join(j.get(k) or "" for k in ("description", "requirementsSection")), "workable"))
        token = d.get("nextPageToken")
        if not token:
            break
    return out


def lever(co):
    out = []
    for j in get(f"https://api.lever.co/v0/postings/{co}?mode=json&location=India") + (
            get(f"https://api.lever.co/v0/postings/{co}?mode=json") if co != "jobgether" else []):
        if j.get("country") != "IN":
            continue
        body = j.get("descriptionPlain", "") + " " + " ".join(x["text"] + " " + x["content"] for x in j.get("lists", []))
        posted = datetime.fromtimestamp(j["createdAt"] / 1000, timezone.utc).date().isoformat()
        out.append(job(co, j["text"], j["categories"].get("location", ""), j.get("workplaceType", ""),
                       j["hostedUrl"], posted, body, "lever"))
    return out


def smartrecruiters(co):
    base = f"https://api.smartrecruiters.com/v1/companies/{co}/postings"
    out = []
    for j in get(base + "?q=salesforce&country=in").get("content", []):
        try:
            d = get(f"{base}/{j['id']}")
        except (OSError, ValueError) as e:
            WARNINGS.append(f"smartrecruiters:{co} posting {j['id']}: {type(e).__name__} {e}")
            continue
        loc = j["location"]
        mode = "remote" if loc.get("remote") else "hybrid" if loc.get("hybrid") else "on_site"
        body = " ".join(s.get("text", "") for s in d.get("jobAd", {}).get("sections", {}).values() if isinstance(s, dict))
        out.append(job(j["company"]["name"], j["name"], loc.get("fullLocation", ""), mode,
                       f"https://jobs.smartrecruiters.com/{co}/{j['id']}", j["releasedDate"][:10], body, "smartrecruiters"))
    return out


def workday(site):
    """One company at a time, paced, because Workday rate-limits bursts."""
    out, seen = [], set()
    for city in CITIES[:3] or ["india"]:
        for query in ("salesforce support", "salesforce developer", "technical support engineer"):
            try:
                out += workday_search(site, f"{query} {city}", seen)
            except (OSError, ValueError) as e:
                WARNINGS.append(f"workday:{site['company']} search '{query} {city}': {type(e).__name__} {e}")
            time.sleep(1)
    return out


def workday_search(site, query, seen):
    base = f"https://{site['host']}/wday/cxs/{site['tenant']}/{site['site']}"
    found = get(base + "/jobs", {"appliedFacets": {}, "limit": 20, "offset": 0,
                                 "searchText": query}).get("jobPostings", [])
    out = []
    for p in found:
        path = p.get("externalPath", "")
        if path in seen:
            continue
        seen.add(path)
        if not path or not re.search(r"hyderabad|india|remote|locations", path + p.get("locationsText", ""), re.I):
            continue
        if site["company"] == "Salesforce" and not re.search(r"support|developer|release|devops|success|technical", p["title"], re.I):
            continue
        if re.search(r"architect|director|marketing cloud", p["title"], re.I):
            continue  # clearly outside the target roles; saves a request each
        if site["company"] != "Salesforce" and not re.search(r"salesforce|support|copado", p["title"], re.I):
            continue
        time.sleep(0.4)
        try:
            i = get(base + path)["jobPostingInfo"]
        except (OSError, ValueError, KeyError) as e:
            WARNINGS.append(f"workday:{site['company']} posting {path}: {type(e).__name__} {e}")
            continue
        if i.get("canApply") is False:
            continue
        place = "; ".join([i.get("location", "")] + (i.get("additionalLocations") or []))
        out.append(job(site["company"], i["title"], place, i.get("remoteType", ""), i["externalUrl"],
                       i.get("startDate", ""), i.get("jobDescription", ""), "workday"))
    return out


def norm(s):
    return re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip()


def same_key(company, title, place):
    """Jobs with the same key are the same job. None means that only the URL counts."""
    return None if norm(company).startswith(AGGREGATORS) else (norm(company), norm(title), norm(place))


def suitable(j, cutoff):
    """Return a skip reason, or '' to keep."""
    if not KEY.search(j["title"] + " " + j["description"]):
        return "not Salesforce"
    if j["company"] != "Salesforce" and not (KEY.search(j["title"]) or len(KEY.findall(j["description"])) >= 3):
        return "Salesforce only mentioned"
    in_city = any(c in j["location"].lower() for c in CITIES)
    if not in_city and not (REMOTE and "remote" in (j["work_mode"] + j["location"]).lower()):
        return "location"
    if not in_city and j["source"] == "workday" and not re.search(r"\bindia\b", j["location"], re.I):
        return "location"  # Workday lists every country; the other sources are already limited to India
    if j["posted"] and j["posted"] < cutoff:
        return "too old"
    return ""


def main():
    t0 = time.time()
    jobs, errors, sources = [], [], []
    tasks = []
    if SRC.get("workable"):
        tasks += [(f"workable:{q}", workable, (q,)) for q in CFG["searches"]]
    tasks += [(f"lever:{c}", lever, (c,)) for c in SRC["lever"]]
    tasks += [(f"smartrecruiters:{c}", smartrecruiters, (c,)) for c in SRC["smartrecruiters"]]
    tasks += [(f"workday:{s['company']}", workday, (s,)) for s in SRC["workday"]]
    with ThreadPoolExecutor(6) as ex:
        for name, fut in [(n, ex.submit(f, *a)) for n, f, a in tasks]:
            try:
                got = fut.result()
                jobs += got
                sources.append(f"{name}={len(got)}")
            except Exception as e:
                errors.append(f"{name}: {type(e).__name__} {e}")

    tracker = ROOT / "tracker.csv"
    known_urls, known_names = set(), set()
    if tracker.exists():
        with tracker.open(encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                known_urls.add(r["url"])
                known_names.add(same_key(r["company"], r["title"], r["location"]))
    cutoff = (date.today() - timedelta(days=CFG["max_job_age_days"])).isoformat()
    known_names.discard(None)
    errors += WARNINGS
    keep, skipped, seen = [], {}, set()
    for j in jobs:
        name = same_key(j["company"], j["title"], f"{j['location']} ({j['work_mode']})")  # as tracker.csv stores it
        if j["url"] in seen or name in seen:
            continue
        seen.update({j["url"], name} - {None})
        why = "already tracked" if j["url"] in known_urls or name in known_names else suitable(j, cutoff)
        if why:
            skipped[why] = skipped.get(why, 0) + 1
        else:
            keep.append(j)
    keep.sort(key=lambda j: j["posted"], reverse=True)
    (ROOT / "data").mkdir(exist_ok=True)
    (ROOT / "data/candidates.json").write_text(json.dumps(
        {"fetched": date.today().isoformat(), "errors": errors, "skipped": skipped, "jobs": keep},
        indent=1, ensure_ascii=False), encoding="utf-8")
    print("sources:", "; ".join(sources))
    print("skipped:", skipped)
    print("errors:", errors or "none")
    print(f"{len(keep)} new candidates in {time.time() - t0:.0f}s")
    for n, j in enumerate(keep):
        print(n, j["posted"], j["company"], "|", j["title"], "|", j["location"], "|", j["work_mode"])
    import mail_jobs
    print("mail:", mail_jobs.sync_if_connected())
    if not jobs:
        sys.exit("No source returned jobs. Treat this run as failed, not as 'no jobs today'.")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
