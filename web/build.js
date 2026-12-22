// Copies the app to dist/ and adds cloud.js, which replaces the services Claude provides inside claude.ai.
import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
rmSync("dist", { recursive: true, force: true });
cpSync("online", "dist", { recursive: true });
for (const f of ["cloud.js", "cloud.css"]) cpSync("web/" + f, "dist/" + f);
let html = readFileSync("dist/index.html", "utf8");
// Gmail and Indeed connect only inside Claude, so the website says so.
for (const [from, to] of [
  ['<script src="ml.js"></script>', '<script src="cloud.js"></script>\n<script src="ml.js"></script>'],
  ["Reads job alerts and recruiter replies, only when you run a check or ask. It never sends, changes or deletes mail. Connect Gmail in Claude under Settings, Connectors, then check it here.", "This website cannot read Gmail."],
  ["Searches live jobs through Indeed's own Claude connector. Connect Indeed in Claude under Settings, Connectors, then check it here.", "This website cannot use Indeed's own search. The web search can still find some Indeed jobs."],
  ["turn on the email alert to the Gmail account you connected. The daily check then reads the alerts.", "turn on the email alert. When a good job arrives, paste it into Ask to score it."],
  ["It uses your Claude allowance and takes several minutes.", "It uses paid Claude API credit and takes several minutes."],
]) {
  if (html.split(from).length !== 2) throw new Error("online/index.html changed. Update web/build.js: " + from.slice(0, 60));
  html = html.replace(from, () => to);
}
writeFileSync("dist/index.html", html);
