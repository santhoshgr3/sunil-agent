"use strict";
// Small machine-learning models that run in the browser. Nothing leaves the page.
const JobML = (() => {
  const STOP = new Set("the and for with not are was has have from this that you your will can any all but its per new use one job jobs role india required resume years experience salesforce".split(" "));
  const words = s => String(s || "").toLowerCase().match(/[a-z][a-z0-9+#]{1,}/g)?.filter(w => !STOP.has(w)) || [];
  const terms = s => { const w = words(s); return [...w, ...w.slice(1).map((x, i) => w[i] + " " + x)]; };
  const jobText = j => [j.title, j.title, j.location, j.matches, (j.missing || []).join(" "), j.flags].join(" ");

  // TF-IDF vectors, normalised to length 1.
  function vectoriser(texts) {
    const df = new Map(); for (const t of texts) for (const w of new Set(terms(t))) df.set(w, (df.get(w) || 0) + 1);
    return t => {
      const v = new Map(); for (const w of terms(t)) v.set(w, (v.get(w) || 0) + 1);
      let len = 0; for (const [w, n] of v) { const x = (1 + Math.log(n)) * (Math.log((1 + texts.length) / (1 + (df.get(w) || 0))) + 1); v.set(w, x); len += x * x; }
      len = Math.sqrt(len) || 1; for (const [w, x] of v) v.set(w, x / len);
      return v;
    };
  }
  const cosine = (a, b) => { let s = 0; for (const [w, x] of a) s += x * (b.get(w) || 0); return s; };
  const sameJob = (a, b) => { const v = vectoriser([a.title, b.title]); return cosine(v(a.title), v(b.title)) > 0.8; };

  // Logistic regression with L2 regularisation and balanced classes.
  const sigmoid = z => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));
  function fit(X, y) {
    const names = [...new Set(X.flatMap(x => [...x.keys()]))], at = new Map(names.map((k, i) => [k, i]));
    const rows = X.map(x => [Int32Array.from(x.keys(), k => at.get(k)), Float64Array.from(x.values())]), w = new Float64Array(names.length); let b = 0;
    const pos = y.filter(Boolean).length, weight = [y.length / (2 * (y.length - pos)), y.length / (2 * pos)];
    for (let step = 0; step < 200; step++) {
      const g = new Float64Array(w.length); let gb = 0;
      rows.forEach(([k, v], i) => { let z = b; for (let n = 0; n < k.length; n++) z += v[n] * w[k[n]]; const e = (sigmoid(z) - y[i]) * weight[y[i]]; gb += e; for (let n = 0; n < k.length; n++) g[k[n]] += e * v[n]; });
      for (let n = 0; n < w.length; n++) w[n] -= g[n] / rows.length + 0.02 * w[n];
      b -= gb / rows.length;
    }
    return x => { let z = b; const why = []; for (const [k, v] of x) { const c = v * (w[at.get(k)] || 0); z += c; why.push([k, c]); } return { p: sigmoid(z), why: why.sort((m, n) => Math.abs(n[1]) - Math.abs(m[1])).slice(0, 3) }; };
  }

  const LIKED = ["approved", "applied", "interview", "offer", "rejected"]; // "rejected" is the employer's choice: Sunil still wanted the job.
  const NEED = 5;
  function train(jobs, resume) {
    const vec = vectoriser([...jobs.map(jobText), resume || ""]), r = vec(resume || "");
    const features = j => { const v = new Map(vec(jobText(j))); v.set("overall score", (j.raw ?? 40) / 100); v.set("missing skills", Math.min(4, (j.missing || []).length) / 4); return v; };
    const seen = jobs.filter(j => LIKED.includes(j.status) || j.status === "skipped").slice(-400), y = seen.map(j => LIKED.includes(j.status) ? 1 : 0), X = seen.map(features);
    const likes = y.filter(Boolean).length, passes = y.length - likes;
    const out = { likes, passes, need: NEED, active: false, accuracy: null, similarity: j => cosine(vec(jobText(j)), r) };
    if (Math.min(likes, passes) < NEED) return out;
    // Five-fold test on choices the model has not seen. It is used only when it beats guessing by more than luck would.
    const hit = [0, 0], count = [0, 0], fold = y.map(v => count[v]++ % 5);
    for (let f = 0; f < 5; f++) { const m = fit(X.filter((_, i) => fold[i] !== f), y.filter((_, i) => fold[i] !== f)); X.forEach((x, i) => { if (fold[i] === f && (m(x).p > 0.5 ? 1 : 0) === y[i]) hit[y[i]]++; }); }
    out.accuracy = (hit[0] / passes + hit[1] / likes) / 2;
    out.active = out.accuracy >= Math.max(0.6, 0.5 + 0.82 * Math.sqrt((1 / likes + 1 / passes) / 4));
    const model = fit(X, y); out.predict = j => model(features(j));
    return out;
  }
  return { train, sameJob };
})();
