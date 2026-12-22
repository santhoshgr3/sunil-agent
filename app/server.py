"""Sunil's job agent: a private web app that only this computer can open."""
import json, re, secrets, sys, threading, webbrowser
from datetime import date, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import mail_jobs  # noqa: E402
import tracker as t  # noqa: E402

PORT = 8765
TOKEN = secrets.token_urlsafe(24)
STATUSES = {"new", "approved", "applied", "interview", "offer", "rejected", "skipped"}
SKILLS = ["LWC", "CPQ", "Billing", "Agentforce", "Data Cloud", "Marketing Cloud", "Experience Cloud",
          "Field Service", "Health Cloud", "MuleSoft development", "Gearset", "Platform Developer II"]
ROLES = ["L3 / production support", "Support lead", "Release / DevOps (Copado)", "Salesforce developer",
         "Salesforce administrator", "Lead developer"]
SHIFTS = ["India day", "UK / Europe overlap", "US overlap (evening)", "Night"]
DEFAULTS = {"cities": ["Hyderabad"], "remote": True, "roles": ROLES[:4], "shifts": SHIFTS, "salary_current": None,
            "salary_min": None, "notice_days": None, "skills": {}, "facts": "", "avoid": ""}
LINKEDIN = ROOT / "linkedin/profile.pdf"


class Bad(Exception):
    pass


def clean_answers(a):
    def number(k, top):
        v = a.get(k)
        if v in (None, ""):
            return None
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not 0 <= v <= top:
            raise Bad(f"Check the value for {k.replace('_', ' ')}.")
        return v

    def text(k, n):
        return str(a.get(k) or "").strip()[:n]

    def picks(k, allowed):
        return [x for x in allowed if x in (a.get(k) or [])]

    cities = [str(c).strip()[:40] for c in a.get("cities") or [] if str(c).strip()][:5]
    out = {"cities": cities, "remote": a.get("remote") is True, "roles": picks("roles", ROLES),
           "shifts": picks("shifts", SHIFTS), "salary_current": number("salary_current", 500),
           "salary_min": number("salary_min", 500), "notice_days": number("notice_days", 365),
           "skills": {s: v for s, v in (a.get("skills") or {}).items() if s in SKILLS and v in ("none", "basic", "hands-on")},
           "facts": text("facts", 4000), "avoid": text("avoid", 1000), "saved": date.today().isoformat()}
    if not cities and not out["remote"]:
        raise Bad("Add at least one city, or allow remote jobs.")
    if not out["roles"] or not out["shifts"]:
        raise Bad("Choose at least one role and one working time.")
    return out


def state():
    rows = t.load()
    for r in rows:
        r["pack"] = (ROOT / "applications" / f"{int(r['id']):03d}.md").exists()
        on = t.parse_date(r["applied_on"])
        r["due"] = r["status"].lower() == "applied" and bool(on) and on <= date.today() - timedelta(days=7)
    return {"jobs": rows, "answers": {**DEFAULTS, **t.read_json("config/answers.json", {})},
            "options": {"skills": SKILLS, "roles": ROLES, "shifts": SHIFTS},
            "suggestions": t.read_json("data/suggestions.json", []), "requests": t.read_json("data/requests.json", []),
            "done": t.read_json("data/done.json", []), "mail": t.read_json("data/mail.json", None),
            "alerts": t.read_json("data/alerts.json", {"jobs": [], "replies": []}),
            "linkedin": date.fromtimestamp(LINKEDIN.stat().st_mtime).isoformat() if LINKEDIN.exists() else None,
            "last_run": max((r["found"] for r in rows), default="")}


def save_answers(b):
    t.write_json("config/answers.json", clean_answers(b))
    rows = t.load()
    t.redecide(rows)
    t.save(rows)


def save_job(b):
    rows = t.load()
    row = next((r for r in rows if r["id"] == str(b.get("id"))), None)
    if not row:
        raise Bad("That job is no longer in the list.")
    if "status" in b:
        if b["status"] not in STATUSES:
            raise Bad("Unknown status.")
        row["status"] = b["status"]
        if b["status"] in ("new", "approved", "skipped"):
            row["applied_on"] = ""
        if b["status"] == "applied" and not row["applied_on"]:
            row["applied_on"] = date.today().isoformat()
    if "notes" in b:
        row["notes"] = t.safe(str(b["notes"])[:1000])
    t.save(rows)


def save_request(b):
    text = str(b.get("text") or "").strip()[:1500]
    if not text:
        raise Bad("Write a question first.")
    items = t.read_json("data/requests.json", [])
    items.append({"id": max([i["id"] for i in items] or [0]) + 1, "text": text, "asked": date.today().isoformat(),
                  "answer": "", "answered": ""})
    t.write_json("data/requests.json", items)


def save_done(b):
    done = set(t.read_json("data/done.json", []))
    done.add(str(b.get("id"))[:80])
    t.write_json("data/done.json", sorted(done))


POSTS = {
    "/api/answers": save_answers, "/api/job": save_job, "/api/request": save_request, "/api/done": save_done,
    "/api/mail/connect": lambda b: mail_jobs.connect(str(b.get("email") or "").strip(), str(b.get("password") or "")),
    "/api/mail/disconnect": lambda b: mail_jobs.disconnect(), "/api/mail/sync": lambda b: mail_jobs.sync(),
    "/api/linkedin/remove": lambda b: LINKEDIN.unlink(missing_ok=True),
}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body, kind="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        for k, v in {"Content-Type": kind + "; charset=utf-8", "Content-Length": len(data), "Cache-Control": "no-store",
                     "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
                     "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; "
                                                "connect-src 'self'; img-src data:; form-action 'none'; base-uri 'none'"}.items():
            self.send_header(k, str(v))
        self.end_headers()
        self.wfile.write(data)

    def local(self):
        """Refuse other sites that point their own domain name at this computer."""
        if self.headers.get("Host") in (f"127.0.0.1:{PORT}", f"localhost:{PORT}"):
            return True
        self.send(403, {"error": "Not allowed."})

    def authed(self):
        if secrets.compare_digest(self.headers.get("X-Token") or "", TOKEN):
            return True
        self.send(403, {"error": "This page is out of date. Reload it and try again."})

    def do_GET(self):
        if not self.local():
            return
        files = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"), "/app.css": ("app.css", "text/css")}
        if self.path in files:
            name, kind = files[self.path]
            body = (ROOT / "app" / name).read_text(encoding="utf-8").replace("__TOKEN__", TOKEN)
            return self.send(200, body.encode(), kind)
        if not self.authed():
            return
        pack = re.fullmatch(r"/api/pack/(\d+)", self.path)
        if self.path == "/api/state":
            return self.send(200, state())
        if pack:
            p = ROOT / "applications" / f"{int(pack[1]):03d}.md"
            if p.exists():
                return self.send(200, {"text": p.read_text(encoding="utf-8")})
        self.send(404, {"error": "Not found."})

    def do_POST(self):
        if not self.local() or not self.authed():
            return
        size = int(self.headers.get("Content-Length") or 0)
        if size > 10_000_000:
            self.close_connection = True
            return self.send(413, {"error": "That file is over 10 MB."})
        raw = self.rfile.read(size)
        try:
            if self.path == "/api/linkedin":
                if not raw.startswith(b"%PDF-"):
                    raise Bad("That is not a PDF. On LinkedIn choose More, then Save to PDF.")
                LINKEDIN.parent.mkdir(exist_ok=True)
                LINKEDIN.write_bytes(raw)
            elif self.path in POSTS:
                body = json.loads(raw or b"{}")
                if not isinstance(body, dict):
                    raise Bad("Bad request.")
                if self.path.startswith("/api/mail/"):  # slow network calls must not hold the lock
                    POSTS[self.path](body)
                else:
                    with t.locked():
                        POSTS[self.path](body)
            else:
                return self.send(404, {"error": "Not found."})
            self.send(200, state())
        except (Bad, RuntimeError, ValueError) as e:
            self.send(400, {"error": str(e)})
        except OSError:
            self.send(502, {"error": "Could not reach the mail server or save the file. Check the internet connection and try again."})


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # on Windows, reuse would let two copies share the port
    daemon_threads = True


if __name__ == "__main__":
    url = f"http://127.0.0.1:{PORT}/"
    try:
        server = Server(("127.0.0.1", PORT), Handler)
    except OSError:
        print("Already running. Opening", url)
        if "--no-browser" not in sys.argv:
            webbrowser.open(url)
        sys.exit()
    print(f"Job agent is running at {url}\nKeep this window open while you use it.")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.5, webbrowser.open, (url,)).start()
    server.serve_forever()
