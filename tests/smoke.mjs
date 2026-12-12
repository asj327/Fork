// Live smoke test: needs `npm start` running on PORT (default 5173) and a real key.
// Costs a fraction of a cent of the Go allowance. Run: npm run smoke
const BASE = process.env.FORK_URL ?? "http://localhost:5173";

const PROFILE =
  "I have three days off and about 200 dollars. I like being outdoors and I am trying not to " +
  "spend much, but I have a deadline I keep dodging and a partner who has been asking for time " +
  "together. I hate being scheduled and I get restless at home.";

const PROMPT = "Three days off, 200 dollars, a deadline I keep dodging, and my partner wants time.";

async function post(path, body) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${path} → ${response.status} ${data.error ?? ""}`);
  return data;
}

function check(label, condition, detail = "") {
  console.log(`${condition ? "ok  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!condition) process.exitCode = 1;
}

const health = await (await fetch(`${BASE}/api/health`)).json();
check("health", health.ok === true, JSON.stringify(health));
check("key present", health.key === true, health.key ? "" : "no key: the rest will fail");

const { traits } = await post("/api/profile", { profile: PROFILE });
check("traits derived", Array.isArray(traits) && traits.length >= 2, traits.map((t) => `${t.id}=${t.weight}`).join(" "));

const reply = await post("/api/branch", { profile: PROFILE, traits, context: "", prompt: PROMPT, lastChoice: "" });
const options = reply.options ?? [];
const shareSum = options.reduce((n, o) => n + o.share, 0);
check("options proposed", options.length >= 2, options.map((o) => o.title).join(" | "));
check("shares normalise", Math.abs(shareSum - 1) < 0.005, shareSum.toFixed(3));
check("context written", typeof reply.context === "string" && reply.context.length > 20, `${reply.context.length} chars`);
check("jev decided", Boolean(reply.jev?.choice), reply.jev ? `picked ${reply.jev.choice}, confidence ${reply.jev.confidence}` : reply.jevError);
if (reply.jev) {
  const probs = Object.values(reply.jev.probabilities);
  check("probabilities cover every option", probs.length === options.length && probs.every((p) => p >= 0 && p <= 1), probs.map((p) => p.toFixed(2)).join(" "));
}

const reweighed = await post("/api/weigh", {
  profile: PROFILE,
  traits: traits.map((t, i) => (i === 0 ? { ...t, weight: t.weight === 1 ? 0 : 1 } : t)),
  context: reply.context,
  prompt: PROMPT,
  options,
});
check("re-weigh returns maths", reweighed.options.every((o) => typeof o.fit === "number"), reweighed.options.map((o) => o.fit.toFixed(2)).join(" "));
check("re-weigh asks Jev again", Boolean(reweighed.jev?.choice) || Boolean(reweighed.jevError), reweighed.jev ? `picked ${reweighed.jev.choice}` : reweighed.jevError);

console.log(process.exitCode ? "\nsmoke: FAILED" : "\nsmoke: passed");
