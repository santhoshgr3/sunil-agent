// One Claude request. The browser runs the app's own tools and calls again with their results,
// so the API key stays here. Replies are lines of JSON: {t} text, then {done} or {error, code}.
import Anthropic from "@anthropic-ai/sdk";
import { blocked, body, send } from "./_lib.js";

const MODEL = process.env.CLAUDE_MODEL || "claude-opus-5-6";
const problem = e => {
  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) return { error: "Claude did not accept the API key. Check ANTHROPIC_API_KEY in Vercel, then redeploy." };
  if (e instanceof Anthropic.RateLimitError) return { code: "rate_limited" };
  if (e instanceof Anthropic.BadRequestError) return { error: "Claude could not take this request: " + (e.error?.error?.message || e.message) };
  if (e instanceof Anthropic.APIError) return { error: "Claude is not answering. Try again in a minute." };
  return { error: "The connection to Claude was lost. Try again." };
};

export default async function handler(req, res) {
  if (blocked(req, res)) return;
  if (req.method !== "POST") return send(res, 405, { error: "Use POST." });
  if (!process.env.ANTHROPIC_API_KEY) return send(res, 400, { error: "The AI is not switched on yet. Everything else works." });
  const { messages, tools = [], web, cache, container } = await body(req).catch(() => ({}));
  if (!Array.isArray(messages) || !messages.length || !Array.isArray(tools)) return send(res, 400, { error: "Nothing was sent." });

  res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform" });
  const line = o => res.writableEnded || res.write(JSON.stringify(o) + "\n");
  const beat = setInterval(() => line({}), 10000);
  let stream;
  try {
    stream = new Anthropic().beta.messages.stream({
      model: MODEL, max_tokens: 32000, messages,
      betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
      thinking: { type: "adaptive" }, output_config: { effort: "medium" },
      ...(cache ? { cache_control: { type: "ephemeral" } } : {}),
      ...(container ? { container } : {}),
      ...(tools.length || web ? { tools: [
        ...tools.map(t => ({ name: t.name, description: t.description, input_schema: t.input_schema })),
        ...(web ? [{ type: "web_search_20260318", name: "web_search", max_uses: 10 }] : []),
      ] } : {}),
    });
    res.on("close", () => stream.abort()); // Stop pressed or page closed: stop paying for the answer.
    stream.on("text", t => line({ t }));
    const m = await stream.finalMessage();
    line({ done: { content: m.content, stop: m.stop_reason, container: m.container?.id } });
  } catch (e) {
    if (!(e instanceof Anthropic.APIUserAbortError)) console.error(e);
    line(problem(e));
  } finally { clearInterval(beat); res.end(); }
}
