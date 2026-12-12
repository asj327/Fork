// Pure logic for Fork: prompt building, reply validation, and the maths that
// turns a self-description into weights. No network, no filesystem — this is the
// part that gets tested.

export const GENERATOR_MODEL = "glm-5.3-flash";
export const JUDGE_MODEL = "jev-1.14";
export const MAX_CONTEXT = 1500;

export function clamp01(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.min(1, Math.max(0, v));
}

function round(n, digits = 3) {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

export function slug(raw) {
  return String(raw ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
}

/** Read KEY=VALUE out of an env file without trusting the rest of the file. */
export function parseEnv(text) {
  const out = {};
  if (typeof text !== "string") return out;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (!m) continue;
    let value = m[2] ?? "";
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1);
    out[m[1]] = value;
  }
  return out;
}

export function capContext(text, limit = MAX_CONTEXT) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const space = cut.lastIndexOf(" ");
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).trim();
}

/**
 * Preferences derived from the person's own words.
 * weight 0..1 = how much they care about that dimension, relative to the others.
 */
export function cleanTraits(raw) {
  const list = Array.isArray(raw?.traits) ? raw.traits : [];
  const seen = new Set();
  const traits = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const label = String(item.label ?? "").trim().slice(0, 40);
    const id = slug(item.id || label);
    if (!label || !id || seen.has(id)) continue;
    seen.add(id);
    traits.push({
      id,
      label,
      weight: round(clamp01(item.weight === undefined ? 0.5 : item.weight), 2),
      why: String(item.why ?? "").trim().slice(0, 140),
    });
    if (traits.length === 6) break;
  }
  if (traits.length < 2) throw new Error("the model returned fewer than two usable preferences");
  return traits;
}

/** Options, each scored 0..1 against every preference id. */
export function cleanOptions(raw, traitIds) {
  const list = Array.isArray(raw?.options) ? raw.options : [];
  const options = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const title = String(item.title ?? "").trim().slice(0, 80);
    const detail = String(item.detail ?? "").trim().slice(0, 240);
    if (!title) continue;
    const scores = {};
    for (const id of traitIds) {
      const value = item.scores?.[id];
      scores[id] = value === undefined ? 0.5 : round(clamp01(value), 2);
    }
    options.push({ id: `o${options.length + 1}`, title, detail, scores });
    if (options.length === 4) break;
  }
  if (options.length < 2) throw new Error("the model returned fewer than two usable options");
  return options;
}

export function fitOf(scores, traits) {
  let total = 0;
  let sum = 0;
  for (const trait of traits) {
    const score = scores?.[trait.id];
    sum += trait.weight;
    total += trait.weight * (score === undefined ? 0.5 : clamp01(score));
  }
  return round(sum > 0 ? total / sum : 0.5);
}

/**
 * fit  = weighted mean of the option's scores under this person's weights (0..1)
 * share = fit squared, normalised across the options — a ranking device that
 *         separates close options, not a probability. Jev supplies probabilities.
 */
export function withMaths(options, traits) {
  const fitted = options.map((option) => ({ ...option, fit: fitOf(option.scores, traits) }));
  const powered = fitted.map((option) => Math.max(option.fit, 0.001) ** 2);
  const sum = powered.reduce((a, b) => a + b, 0) || 1;
  return fitted.map((option, i) => ({ ...option, share: round(powered[i] / sum) }));
}

/** Top two preferences driving an option's fit, for display and for Jev's criteria. */
export function drivers(option, traits) {
  return [...traits]
    .map((trait) => ({ trait, pull: trait.weight * (option.scores?.[trait.id] ?? 0.5) }))
    .sort((a, b) => b.pull - a.pull)
    .slice(0, 2)
    .map(({ trait }) => `${trait.label} ${(option.scores?.[trait.id] ?? 0.5).toFixed(2)}`);
}

export function parseJsonLoose(text) {
  if (typeof text !== "string" || text.trim() === "") throw new Error("the generator returned an empty reply");
  const stripped = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    return JSON.parse(stripped);
  } catch {
    const start = stripped.indexOf("{");
    const end = stripped.lastIndexOf("}");
    if (start === -1 || end <= start) throw new Error("no JSON object in the model reply");
    return JSON.parse(stripped.slice(start, end + 1));
  }
}

export function buildTraitPrompt(profile) {
  return {
    system:
      "You convert a person's self-description into the preference vector that will score every decision option. You reply with one JSON object and nothing else: no prose, no markdown.",
    user: [
      "ABOUT THE PERSON",
      String(profile ?? "").trim().slice(0, 6000),
      "",
      "TASK",
      "Derive 3 to 6 preferences that actually discriminate between options for this person — not generic virtues, not restatements of the prompt.",
      "Each preference:",
      "  id      lowercase slug a-z0-9-, max 24 chars, unique",
      "  label   what the preference is, max 40 chars",
      "  weight  0..1, how much this person cares about it relative to the others",
      "  why     max 20 words citing what they said",
      "If the description contradicts itself, keep the stronger signal. Never invent a preference the text does not imply.",
      "",
      'Reply exactly like: {"traits":[{"id":"freedom","label":"Freedom over routine","weight":0.8,"why":"says being scheduled drains them"}]}',
    ].join("\n"),
  };
}

export function buildBranchPrompt({ profile, traits, context, prompt, lastChoice }) {
  const traitLines = traits.map((t) => `- ${t.id} · weight ${t.weight} · ${t.label}${t.why ? ` — ${t.why}` : ""}`);
  const scoreKeys = traits.map((t) => t.id).join(", ");
  return {
    system:
      "You are the options engine inside Fork, a decision tool. You do not chat. You propose concrete branches at a fork and score each one against the person's preference weights. You reply with one JSON object and nothing else.",
    user: [
      "ABOUT THE PERSON",
      String(profile ?? "").trim().slice(0, 4000),
      "",
      "PREFERENCES (derived from that description; weight 0..1 = how much they care)",
      ...traitLines,
      "",
      "DECISIONS SO FAR",
      capContext(context) || "nothing yet",
      "",
      "LAST CHOICE",
      String(lastChoice ?? "").trim() || "none",
      "",
      "THIS FORK",
      String(prompt ?? "").trim() || "(no new prompt — continue from the decisions so far)",
      "",
      "TASK",
      "1. context — rewrite DECISIONS SO FAR so it still carries the essence after this fork. Max 90 words. Decisions, constraints, and what they ruled out only. No narrative, no praise.",
      "2. options — exactly 4 concrete, mutually exclusive branches a person could actually take next from THIS fork. Not sub-steps of each other, not two versions of the same thing.",
      "3. scores — for every preference id, 0..1 how well that branch serves it. 0.5 is neutral. Be discriminating: identical score vectors across branches make the maths useless.",
      "",
      `Score keys are exactly: ${scoreKeys}`,
      "Titles max 10 words. Detail max 25 words saying what taking that branch actually means.",
      "",
      'Reply exactly like: {"context":"...","options":[{"title":"...","detail":"...","scores":{"' +
        traits[0].id +
        '":0.8}}]}',
    ].join("\n"),
  };
}

/**
 * Jev does the deciding. It receives the weights and the computed fits as
 * evidence about this person, and answers which branch they will actually take.
 */
export function buildJevBody({ profile, traits, options, context, prompt }) {
  const lines = [
    "PERSON (their own words)",
    String(profile ?? "").trim().slice(0, 1600),
    "",
    "PREFERENCES TURNED INTO WEIGHTS (weight 0..1 = how much they care)",
    ...traits.map((t) => `- ${t.id} (${t.label}) weight ${t.weight}`),
    "",
    "WHAT THEY HAVE ALREADY DECIDED",
    capContext(context) || "nothing yet",
    "",
    "THE FORK",
    String(prompt ?? "").trim() || "(continuing from the decisions so far)",
    "",
    "OPTIONS WITH THE FIT THOSE WEIGHTS GIVE THEM",
    ...options.map((o) => `- ${o.id}: ${o.title} — ${o.detail} [fit ${o.fit}, share ${o.share}]`),
  ];

  const criteria = {};
  for (const option of options) {
    criteria[option.id] = `${option.title} — ${option.detail} fit ${option.fit}, share ${option.share}; strongest on ${drivers(option, traits).join(", ")}`;
  }

  return {
    model: JUDGE_MODEL,
    state: lines.join("\n"),
    questions: {
      decision: {
        type: "choice",
        instructions:
          "Which branch will this person actually take at this fork? Judge what they will do, not what is best for them. The weights and fits come from their own description: treat them as evidence about this person, not as the answer.",
        criteria,
      },
    },
  };
}

export function parseJevAnswer(body, optionIds) {
  const answer = body?.answers?.decision;
  if (!answer || answer.type !== "choice") return { error: "Jev returned no choice answer" };
  const probabilities = {};
  let sum = 0;
  for (const id of optionIds) {
    const p = clamp01(answer.probabilities?.[id] ?? 0);
    probabilities[id] = round(p, 4);
    sum += p;
  }
  if (!(sum > 0)) return { error: "Jev returned an empty distribution" };
  const choice = optionIds.includes(answer.choice)
    ? answer.choice
    : optionIds.reduce((best, id) => (probabilities[id] > probabilities[best] ? id : best), optionIds[0]);
  return {
    choice,
    probabilities,
    confidence: round(clamp01(answer.confidence ?? 0), 2),
  };
}
