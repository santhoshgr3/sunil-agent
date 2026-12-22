"""Read-only Gmail access for job alerts and employer replies.

The app password is encrypted with Windows DPAPI, so only this Windows user can decrypt it.
Mail is opened read-only, and only messages matching the searches below are read.
"""
import base64, ctypes, email, email.policy, email.utils, imaplib, re, sys
from ctypes import wintypes
from datetime import date, datetime, timedelta
from html.parser import HTMLParser

from tracker import ROOT, read_json, write_json

SECRET = ROOT / "data/mail.secret"
ALERT_SENDERS = {"linkedin.com": "LinkedIn", "naukri.com": "Naukri", "indeed.com": "Indeed",
                 "foundit.in": "Foundit", "instahyre.com": "Instahyre"}
REPLY_WORDS = ["interview", "your application", "shortlisted", "assessment", "offer letter"]
KEY = re.compile(r"salesforce|sfdc|copado|apex", re.I)
DAYS = 14


class Blob(ctypes.Structure):
    _fields_ = [("n", wintypes.DWORD), ("p", ctypes.POINTER(ctypes.c_char))]


def _dpapi(data, protect):
    fn = getattr(ctypes.windll.crypt32, "CryptProtectData" if protect else "CryptUnprotectData")
    buf = ctypes.create_string_buffer(data, len(data))
    src, out = Blob(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), Blob()
    if not fn(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(out)):
        raise RuntimeError("Windows could not open the saved mail password. Connect Gmail again.")
    try:
        return ctypes.string_at(out.p, out.n)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.cast(out.p, ctypes.c_void_p))


def login(address, password):
    box = imaplib.IMAP4_SSL("imap.gmail.com", timeout=20)
    try:
        box.login(address, password)
    except imaplib.IMAP4.error:
        box.shutdown()
        raise RuntimeError("Gmail refused the sign-in. Check the address and use a 16-letter app password, "
                           "not the normal Gmail password.")
    return box


def connect(address, password):
    password = re.sub(r"\s", "", password)
    if not re.fullmatch(r"[^@\s\"\\]+@[^@\s\"\\]+\.\w+", address):
        raise RuntimeError("That email address does not look right.")
    if not re.fullmatch(r"[a-zA-Z]{16}", password):
        raise RuntimeError("Use a Google app password: 16 letters. Never enter the normal Gmail password here.")
    try:
        login(address, password).logout()
    except imaplib.IMAP4.error:
        raise RuntimeError("Gmail stopped answering. Try again in a few minutes.")
    SECRET.parent.mkdir(exist_ok=True)
    SECRET.write_bytes(base64.b64encode(_dpapi(password.encode(), True)))
    write_json("data/mail.json", {"email": address, "last_sync": "", "error": ""})


def disconnect():
    for name in ("mail.secret", "mail.json", "alerts.json"):
        (ROOT / "data" / name).unlink(missing_ok=True)


class Links(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.href, self.buf = [], None, []

    def handle_starttag(self, tag, attrs):
        if tag == "a":
            self.href, self.buf = dict(attrs).get("href"), []

    def handle_data(self, data):
        if self.href:
            self.buf.append(data)

    def handle_endtag(self, tag):
        if tag == "a" and self.href:
            self.links.append((re.sub(r"\s+", " ", " ".join(self.buf)).strip(), self.href))
            self.href = None


def sender_site(msg):
    domain = email.utils.parseaddr(str(msg["From"] or ""))[1].lower().rpartition("@")[2]
    return next((n for d, n in ALERT_SENDERS.items() if domain == d or domain.endswith("." + d)), None)


def when(msg):
    try:
        return email.utils.parsedate_to_datetime(str(msg["Date"])).date().isoformat()
    except (TypeError, ValueError):
        return ""


def alert_jobs(msg):
    site, body = sender_site(msg), msg.get_body(("html",))
    if not site or not body:
        return []
    parser = Links()
    try:
        parser.feed(body.get_content())
    except LookupError:  # unknown character set: skip this email, keep the rest
        return []
    out = []
    for text, url in parser.links:
        if not KEY.search(text) or len(text) > 160 or not url.startswith("https://"):
            continue
        if re.search(r"\b(unsubscribe|see all|view all)\b|^manage\b|\bmanage (your |my )?(job )?alerts?\b", text, re.I):
            continue
        m = re.search(r"linkedin\.com/(?:comm/)?jobs/view/(?:[^/?]*-)?(\d+)", url)
        if site == "LinkedIn":
            if not m:
                continue
            url = f"https://www.linkedin.com/jobs/view/{m[1]}/"  # drops the auto-login token
        out.append({"title": text, "url": url, "site": site, "date": when(msg)})
    return out


def fetch(box, ids):
    for i in ids:
        ok, data = box.fetch(i, "(BODY.PEEK[])")
        if ok == "OK" and data and isinstance(data[0], tuple):
            yield email.message_from_bytes(data[0][1], policy=email.policy.default)


def sync():
    info = read_json("data/mail.json", None)
    if not info or not SECRET.exists():
        raise RuntimeError("Gmail is not connected.")
    box = login(info["email"], _dpapi(base64.b64decode(SECRET.read_bytes()), False).decode())
    try:
        box.select("INBOX", readonly=True)
        d = date.today() - timedelta(days=DAYS)
        months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
        since = f"{d.day:02d}-{months[d.month - 1]}-{d.year}"

        def search(field, word):
            ok, data = box.search(None, "SINCE", since, field, f'"{word}"')
            return data[0].split()[-25:] if ok == "OK" and data[0] else []

        jobs, replies = {}, {}
        for domain in ALERT_SENDERS:
            for msg in fetch(box, search("FROM", domain)):
                for j in alert_jobs(msg):
                    jobs[j["url"]] = j
        ids = sorted({i for w in REPLY_WORDS for i in search("SUBJECT", w)}, key=int)[-40:]
        for msg in fetch(box, ids):
            if not sender_site(msg):
                name, addr = email.utils.parseaddr(str(msg["From"] or ""))
                subject = str(msg["Subject"] or "")
                replies[(addr, subject)] = {"from": name or addr, "subject": subject, "date": when(msg)}
    except (imaplib.IMAP4.error, LookupError):
        raise RuntimeError("Gmail stopped answering or sent an email that could not be read. Try again in a few minutes.")
    finally:
        try:
            box.logout()
        except (imaplib.IMAP4.error, OSError):
            pass
    newest = lambda v: sorted(v, key=lambda x: x["date"], reverse=True)
    write_json("data/alerts.json", {"jobs": newest(jobs.values()), "replies": newest(replies.values())})
    write_json("data/mail.json", dict(info, last_sync=datetime.now().strftime("%Y-%m-%d %H:%M"), error=""))
    return f"{len(jobs)} alert jobs, {len(replies)} possible replies"


def sync_if_connected():
    if not SECRET.exists():
        return "not connected"
    try:
        return sync()
    except (RuntimeError, OSError, imaplib.IMAP4.error) as e:
        write_json("data/mail.json", dict(read_json("data/mail.json", {}), error=str(e)))
        return f"FAILED: {e}"


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print(sync_if_connected())
