"use strict";
const TOKEN = document.querySelector("meta[name=token]").content;
const main = document.getElementById("main"), toast = document.getElementById("toast");
let S, filter = "open", toastTimer;
const drafts = {}; // unsent text, kept when the page is drawn again
const keep = (k, node) => { node.value = drafts[k] || ""; node.addEventListener("input", () => { drafts[k] = node.value; }); return node; };
// Clears the drafts that a successful action has used. Text is kept if it fails.
async function send(button, keys, path, body, done) {
  const old = keys.map(k => drafts[k]);
  keys.forEach(k => { delete drafts[k]; });
  if (!await act(button, path, body, done)) keys.forEach((k, i) => { drafts[k] ??= old[i]; });
}

// Every piece of text goes in as text, never HTML: job posts and emails are untrusted.
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e) e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false && x !== ""));
  return e;
}
const p = (text, cls) => el("p", { className: cls || "" }, text);
const link = (url, text) => /^https?:\/\//.test(url) ? el("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, text) : text;

function say(text) {
  toast.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.textContent = ""; }, 5000);
}
async function api(path, body) {
  let r;
  try {
    r = await fetch(path, body === undefined ? { headers: { "X-Token": TOKEN } } :
      { method: "POST", headers: { "X-Token": TOKEN }, body: body instanceof Blob ? body : JSON.stringify(body) });
  } catch { throw new Error("The job agent is not running. Start it again and reload this page."); }
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
async function act(button, path, body, done) {
  button.disabled = true;
  try { S = await api(path, body); show(); say(done); return true; }
  catch (e) { say(e.message); return false; }
  finally { button.disabled = false; }
}

function jobCard(j) {
  const packBox = el("div");
  const status = el("select", { ariaLabel: "Status of " + j.title, onchange: e => act(e.target, "/api/job", { id: j.id, status: e.target.value }, "Status saved.") },
    ["new", "approved", "applied", "interview", "offer", "rejected", "skipped"].map(s => el("option", { value: s, selected: s === j.status.toLowerCase() }, s[0].toUpperCase() + s.slice(1))));
  const packBtn = j.pack && el("button", { onclick: async () => {
    if (packBox.firstChild) return packBox.replaceChildren();
    try { packBox.replaceChildren(pack((await api("/api/pack/" + j.id)).text)); } catch (e) { say(e.message); }
  } }, "Application pack");
  const notes = el("input", { value: j.notes, placeholder: "Notes", ariaLabel: "Notes for " + j.title, maxLength: 1000,
    onchange: e => act(e.target, "/api/job", { id: j.id, notes: e.target.value }, "Note saved.") });
  return el("article", { className: "item" }, el("div", { className: "job" },
    el("div", { className: "score" }, j.score || "–"),
    el("div", {},
      el("h3", {}, link(j.url, j.title)),
      p(`${j.company}, ${j.location}. Posted ${j.posted || "date unknown"}.`, "soft"),
      el("span", { className: "tag " + j.decision }, { apply: "Apply", review: "Review", skip: "Skip" }[j.decision] || j.decision),
      j.matches && p("Matches: " + j.matches), j.gaps && p("Gaps: " + j.gaps), j.flags && p("Check first: " + j.flags),
      j.applied_on && p("Applied on " + j.applied_on, "soft"),
      el("div", { className: "row" }, status, packBtn), el("div", { className: "row" }, notes), packBox)));
}
function pack(text) {
  const box = el("div", { className: "pack" });
  const plain = s => s.replace(/\*\*|`/g, "").replace(/\[([^\]]+)\]\(\S+\)/g, "$1");
  const cover = text.split(/^## Cover note\s*$/m)[1];
  if (cover) box.append(el("button", { onclick: async () => {
    try { await navigator.clipboard.writeText(cover.trim()); say("Cover note copied."); } catch { say("Could not copy. Select the text instead."); }
  } }, "Copy cover note"));
  for (const line of text.split("\n")) {
    if (!line.trim() || /^# |^\|[-| ]+\|$/.test(line)) continue;
    if (line.startsWith("## ")) box.append(el("h4", {}, plain(line.slice(3))));
    else if (line.startsWith("|")) box.append(el("div", { className: "cells" }, line.split("|").slice(1, -1).map(c => el("span", {}, plain(c.trim())))));
    else box.append(p(plain(line.replace(/^- /, "• "))));
  }
  return box;
}

const tabs = {
  today() {
    const tips = S.suggestions.filter(s => !S.done.includes(s.id));
    const due = S.jobs.filter(j => j.due);
    const top = S.jobs.filter(j => j.status === "new" && j.decision === "apply").sort((a, b) => b.score - a.score);
    const ask = keep("ask", el("textarea", { maxLength: 1500, placeholder: "For example: Which skill should I learn first?" }));
    return [
      el("h2", {}, "What I suggest next"),
      p(S.last_run ? `Last found new jobs on ${S.last_run}.` : "No jobs found yet.", "soft"),
      tips.length ? tips.map(s => el("div", { className: "item" }, el("h3", {}, s.title), p(s.why), el("div", { className: "row" },
        tabs[s.tab] && s.tab !== "today" && el("button", { className: "main", onclick: () => go(s.tab) }, { jobs: "See jobs", profile: "Open my details", connect: "Open connections" }[s.tab]),
        el("button", { onclick: e => act(e.target, "/api/done", { id: s.id }, "Marked as done.") }, "Done")))) : p("Nothing waiting. New suggestions come with the next daily run."),
      due.length > 0 && [el("h2", {}, "Follow up"), p("You applied 7 or more days ago."), due.map(jobCard)],
      S.alerts.replies.length > 0 && [el("h2", {}, "Possible replies in Gmail"), p("Matched by subject line, so some may be unrelated.", "soft"),
        S.alerts.replies.slice(0, 8).map(r => el("div", { className: "item" }, el("h3", {}, r.subject), p(`${r.from}, ${r.date}`, "soft")))],
      el("h2", {}, "Ready to apply"),
      top.length ? top.map(jobCard) : p("No new job scores high enough to apply. Check the Review list under Jobs."),
      el("h2", {}, "Ask your agent"), p("Questions are answered in the next daily run, not instantly.", "soft"),
      el("label", {}, "Your question", ask),
      el("div", { className: "row" }, el("button", { className: "main", onclick: e => send(e.target, ["ask"], "/api/request", { text: ask.value }, "Question saved for the next run.") }, "Send question")),
      S.requests.slice().reverse().map(r => el("div", { className: "item" }, el("h3", {}, r.text),
        r.answer ? el("div", { className: "answer" }, r.answer) : p("Waiting for the next daily run.", "soft"))),
    ];
  },
  jobs() {
    const groups = {
      open: ["To decide", j => j.status === "approved" || (j.status === "new" && j.decision !== "skip")],
      active: ["Applied", j => ["applied", "interview", "offer"].includes(j.status.toLowerCase())],
      closed: ["Skipped or rejected", j => ["skipped", "rejected"].includes(j.status) || (j.decision === "skip" && j.status === "new")],
    };
    const list = S.jobs.filter(groups[filter][1]).sort((a, b) => (b.score || 0) - (a.score || 0));
    return [
      el("h2", {}, "Jobs"), p("Open the job link and apply there yourself, then set the status here."),
      el("div", { className: "row" }, Object.entries(groups).map(([k, [name, test]]) =>
        el("button", { className: k === filter ? "main" : "", ariaPressed: String(k === filter), onclick: () => { filter = k; show(); } }, `${name} (${S.jobs.filter(test).length})`))),
      list.length ? list.map(jobCard) : p("No jobs here yet."),
      filter === "open" && S.alerts.jobs.length > 0 && [el("h2", {}, "From your job alert emails"),
        p("Only the title is known, so these are not scored.", "soft"),
        S.alerts.jobs.slice(0, 40).map(j => el("div", { className: "item" }, el("h3", {}, link(j.url, j.title)), p(`${j.site}, ${j.date}`, "soft")))],
    ];
  },
  profile() {
    const a = S.answers, o = S.options, f = {};
    const field = (k, label, props) => el("label", {}, label, f[k] = el("input", { value: a[k] ?? "", ...props }));
    const num = (k, label) => field(k, label, { type: "number", min: 0, step: "any" });
    const checks = (k, list) => { f[k] = list.map(x => el("input", { type: "checkbox", value: x, checked: a[k].includes(x) })); return el("div", { className: "fields" }, f[k].map(c => el("label", { className: "check" }, c, c.value))); };
    const area = (k, label, hint) => el("label", {}, label, f[k] = el("textarea", { value: a[k], placeholder: hint }));
    f.remote = el("input", { type: "checkbox", checked: a.remote });
    f.skills = o.skills.map(s => el("select", { name: s }, [["", "Not answered"], ["none", "No experience"], ["basic", "Basic"], ["hands-on", "Hands-on at work"]]
      .map(([v, n]) => el("option", { value: v, selected: v === (a.skills[s] || "") }, n))));
    const n = i => i.value === "" ? null : Number(i.value), on = k => f[k].filter(c => c.checked).map(c => c.value);
    const save = el("button", { className: "main", onclick: () => act(save, "/api/answers", {
      salary_current: n(f.salary_current), salary_min: n(f.salary_min), notice_days: n(f.notice_days),
      cities: f.cities.value.split(","), remote: f.remote.checked, roles: on("roles"), shifts: on("shifts"),
      skills: Object.fromEntries(f.skills.filter(s => s.value).map(s => [s.name, s.value])), facts: f.facts.value, avoid: f.avoid.value,
    }, "Saved. Skill answers change scores now. Places, roles, times and pay apply to jobs found from the next run.") }, "Save my details");
    return [
      el("h2", {}, "My details"), p("The agent uses these to choose and score jobs. They stay on this computer, except that Claude reads them during the daily run."),
      el("fieldset", {}, el("legend", {}, "Pay and notice"), el("div", { className: "fields" },
        num("salary_min", "Minimum salary (lakh per year)"), num("salary_current", "Current salary (lakh, optional)"), num("notice_days", "Notice period (days)"))),
      el("fieldset", {}, el("legend", {}, "Where"), el("div", { className: "fields" }, field("cities", "Cities, separated by commas", { value: a.cities.join(", ") })),
        el("label", { className: "check" }, f.remote, "Remote jobs in India")),
      el("fieldset", {}, el("legend", {}, "Working times I accept"), checks("shifts", o.shifts)),
      el("fieldset", {}, el("legend", {}, "Roles I want"), checks("roles", o.roles)),
      el("fieldset", {}, el("legend", {}, "Skills missing from the resume"), p("Answer honestly. Jobs needing a skill can reach Apply only if you choose Hands-on at work.", "soft"),
        el("div", { className: "fields" }, f.skills.map(s => el("label", {}, s.name, s)))),
      el("fieldset", {}, el("legend", {}, "Anything else"), el("div", { className: "fields" },
        area("facts", "True facts to use in applications", "Projects, results, tools, reasons for career gaps"), area("avoid", "Companies or jobs to avoid", "For example: contract roles"))),
      el("div", { className: "row" }, save),
    ];
  },
  connect() {
    const m = S.mail, mail = keep("mail", el("input", { type: "email", autocomplete: "off" })), pass = keep("pass", el("input", { type: "password", autocomplete: "off" })), file = el("input", { type: "file", accept: "application/pdf" });
    return [
      el("h2", {}, "Connections"),
      el("section", { className: "item" }, el("h3", {}, "Gmail"),
        p("Finds job alerts from LinkedIn, Naukri, Indeed, Foundit and Instahyre, and possible replies from employers. The app opens the mailbox read-only. It never sends or deletes mail."),
        m ? [p("Connected: " + m.email), p(m.last_sync ? "Last checked " + m.last_sync : "Not checked yet.", "soft"), m.error && p("Last check failed: " + m.error, "error"),
          el("div", { className: "row" }, el("button", { className: "main", onclick: e => act(e.target, "/api/mail/sync", {}, "Mail checked.") }, "Check mail now"),
            el("button", { onclick: e => act(e.target, "/api/mail/disconnect", {}, "Gmail disconnected and its saved password deleted.") }, "Disconnect"))]
        : [el("ol", {}, el("li", {}, "Turn on 2-Step Verification in your Google account."),
            el("li", {}, "Create an app password at ", link("https://myaccount.google.com/apppasswords", "myaccount.google.com/apppasswords"), "."),
            el("li", {}, "Enter the 16-letter app password below. Do not use your normal Gmail password.")),
          p("An app password can open the whole mailbox. It is stored encrypted for this Windows account, and you can cancel it in Google at any time.", "soft"),
          el("div", { className: "fields" }, el("label", {}, "Gmail address", mail), el("label", {}, "App password", pass)),
          el("div", { className: "row" }, el("button", { className: "main", onclick: e => send(e.target, ["mail", "pass"], "/api/mail/connect", { email: mail.value, password: pass.value }, "Gmail connected.") }, "Connect Gmail"))]),
      el("section", { className: "item" }, el("h3", {}, "LinkedIn profile"),
        p("LinkedIn does not let apps read a full profile, so add a copy. On your profile choose More, then Save to PDF. Update it when your profile changes."),
        S.linkedin && p("Profile added " + S.linkedin + ". Suggestions come with the next daily run."),
        el("div", { className: "row" }, el("label", {}, "Profile PDF", file)),
        el("div", { className: "row" }, el("button", { className: "main", onclick: e => file.files[0] ? act(e.target, "/api/linkedin", file.files[0], "LinkedIn profile added.") : say("Choose the PDF first.") }, S.linkedin ? "Replace profile" : "Add profile"),
          S.linkedin && el("button", { onclick: e => act(e.target, "/api/linkedin/remove", {}, "LinkedIn profile removed.") }, "Remove"))),
      el("section", { className: "item" }, el("h3", {}, "LinkedIn and Naukri jobs"),
        p("Turn on daily email alerts for “Salesforce support” and “Salesforce developer” on each site. Once Gmail is connected, those jobs appear under Jobs."),
        el("div", { className: "row" }, link("https://www.linkedin.com/jobs/", "Open LinkedIn Jobs"), link("https://www.naukri.com/", "Open Naukri"))),
    ];
  },
};
function show() {
  const tab = tabs[location.hash.slice(1)] ? location.hash.slice(1) : "today";
  document.querySelectorAll("nav button").forEach(b => b.dataset.tab === tab ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current"));
  main.replaceChildren(...tabs[tab]().flat(3).filter(x => x));
}
function go(tab) { location.hash = tab; }
document.querySelectorAll("nav button").forEach(b => b.addEventListener("click", () => go(b.dataset.tab)));
addEventListener("hashchange", () => { show(); scrollTo(0, 0); });
api("/api/state").then(s => { S = s; show(); }, e => main.replaceChildren(p(e.message, "error")));
