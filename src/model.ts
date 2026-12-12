// Session state and the maths, kept free of DOM and network so node can test it.
// fitOf/withMaths mirror server/brain.mjs; tests/brain.test.mjs asserts the two
// implementations return the same numbers for the same fixture.

export interface Trait {
  id: string;
  label: string;
  weight: number;
  why: string;
}

export interface Scores {
  [id: string]: number;
}

export interface Option {
  id: string;
  title: string;
  detail: string;
  scores: Scores;
  fit: number;
  share: number;
}

export interface Judgement {
  choice: string;
  probabilities: Scores;
  confidence: number;
}

export interface Step {
  id: string;
  prompt: string;
  context: string;
  options: Option[];
  jev: Judgement | null;
  jevError: string | null;
  chosenId: string | null;
}

export interface Session {
  profile: string;
  traits: Trait[];
  traitsSource: string;
  context: string;
  steps: Step[];
}

export function clamp01(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function round(value: number, digits = 3): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

let counter = 0;

function newId(prefix: string): string {
  counter += 1;
  return `${prefix}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function fitOf(scores: Scores, traits: Trait[]): number {
  let total = 0;
  let sum = 0;
  for (const trait of traits) {
    const score = scores[trait.id];
    sum += trait.weight;
    total += trait.weight * (score === undefined ? 0.5 : clamp01(score));
  }
  return round(sum > 0 ? total / sum : 0.5);
}

export function withMaths(options: Option[], traits: Trait[]): Option[] {
  const fitted = options.map((option) => ({ ...option, fit: fitOf(option.scores, traits) }));
  const powered = fitted.map((option) => Math.max(option.fit, 0.001) ** 2);
  const sum = powered.reduce((a, b) => a + b, 0) || 1;
  return fitted.map((option, index) => ({ ...option, share: round((powered[index] ?? 0) / sum) }));
}

/** Two preferences that pull hardest on an option, e.g. "Thrift 0.90". */
export function drivers(option: Option, traits: Trait[]): string[] {
  return [...traits]
    .map((trait) => ({ trait, pull: trait.weight * (option.scores[trait.id] ?? 0.5) }))
    .sort((a, b) => b.pull - a.pull)
    .slice(0, 2)
    .map(({ trait }) => `${trait.label} ${(option.scores[trait.id] ?? 0.5).toFixed(2)}`);
}

export function newSession(): Session {
  return { profile: "", traits: [], traitsSource: "", context: "", steps: [] };
}

export function setProfile(session: Session, profile: string): Session {
  return { ...session, profile };
}

export function setTraits(session: Session, traits: Trait[], source: string): Session {
  const next = { ...session, traits, traitsSource: source };
  return { ...next, steps: next.steps.map((step) => ({ ...step, options: withMaths(step.options, traits) })) };
}

export function setTraitWeight(session: Session, traitId: string, weight: number): Session {
  const traits = session.traits.map((trait) =>
    trait.id === traitId ? { ...trait, weight: round(clamp01(weight), 2) } : trait,
  );
  const next = { ...session, traits };
  return { ...next, steps: next.steps.map((step) => ({ ...step, options: withMaths(step.options, traits) })) };
}

export function addStep(
  session: Session,
  input: {
    prompt: string;
    context: string;
    options: Option[];
    jev: Judgement | null;
    jevError: string | null;
  },
): Session {
  const step: Step = {
    id: newId("s"),
    prompt: input.prompt.trim(),
    context: input.context,
    options: withMaths(input.options, session.traits),
    jev: input.jev,
    jevError: input.jevError,
    chosenId: null,
  };
  return { ...session, context: input.context, steps: [...session.steps, step] };
}

export function choose(session: Session, stepId: string, optionId: string): Session {
  let context = session.context;
  const steps = session.steps.map((step) => {
    if (step.id !== stepId) return step;
    if (!step.options.some((option) => option.id === optionId)) return step;
    context = step.context;
    return { ...step, chosenId: optionId };
  });
  return { ...session, context, steps };
}

/** Undo the last choice, or drop the last untouched step. */
export function stepBack(session: Session): Session {
  const steps = [...session.steps];
  const last = steps[steps.length - 1];
  if (!last) return session;
  if (last.chosenId) {
    steps[steps.length - 1] = { ...last, chosenId: null };
    return { ...session, steps };
  }
  steps.pop();
  const previous = steps[steps.length - 1];
  return { ...session, steps, context: previous?.context ?? "" };
}

export function chosenOption(step: Step): Option | null {
  if (!step.chosenId) return null;
  return step.options.find((option) => option.id === step.chosenId) ?? null;
}

/** What the next request calls the last choice. */
export function lastChoiceLine(session: Session): string {
  const step = [...session.steps].reverse().find((candidate) => candidate.chosenId);
  if (!step) return "";
  const option = chosenOption(step);
  return option ? `${step.prompt || "(no prompt)"} → chose ${option.title}` : "";
}

export function trail(session: Session): string {
  const lines: string[] = [];
  session.steps.forEach((step, index) => {
    const option = chosenOption(step);
    if (!option) return;
    const jev = step.jev?.choice === option.id ? "Jev agreed" : "against Jev";
    lines.push(`${index + 1}. ${step.prompt || "(continuing)"}\n   → ${option.title} (${jev})`);
  });
  return lines.join("\n");
}

export function serialize(session: Session): string {
  return JSON.stringify(session);
}

function cleanTraits(raw: unknown): Trait[] {
  if (!Array.isArray(raw)) return [];
  const traits: Trait[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Partial<Trait>;
    const id = typeof record.id === "string" ? record.id : "";
    const label = typeof record.label === "string" ? record.label : "";
    if (!id || !label) continue;
    traits.push({ id, label, weight: clamp01(record.weight ?? 0.5), why: String(record.why ?? "") });
  }
  return traits;
}

function cleanScores(raw: unknown): Scores {
  const scores: Scores = {};
  if (!raw || typeof raw !== "object") return scores;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "number" && Number.isFinite(value)) scores[key] = clamp01(value);
  }
  return scores;
}

function cleanJudgement(raw: unknown, optionIds: string[]): Judgement | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Partial<Judgement>;
  if (typeof record.choice !== "string" || !optionIds.includes(record.choice)) return null;
  const probabilities: Scores = {};
  for (const id of optionIds) probabilities[id] = clamp01(record.probabilities?.[id] ?? 0);
  return { choice: record.choice, probabilities, confidence: clamp01(record.confidence ?? 0) };
}

/** Parse stored JSON into a session, salvaging whatever is well-formed. Never throws. */
export function parseSession(raw: string | null | undefined): Session {
  const empty = newSession();
  if (!raw) return empty;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!data || typeof data !== "object") return empty;
  const record = data as Partial<Session>;
  const traits = cleanTraits(record.traits);
  const steps: Step[] = [];

  if (Array.isArray(record.steps)) {
    for (const item of record.steps) {
      if (!item || typeof item !== "object") continue;
      const step = item as Partial<Step>;
      const options: Option[] = [];
      if (Array.isArray(step.options)) {
        for (const rawOption of step.options) {
          if (!rawOption || typeof rawOption !== "object") continue;
          const option = rawOption as Partial<Option>;
          if (typeof option.title !== "string" || !option.title) continue;
          options.push({
            id: typeof option.id === "string" ? option.id : `o${options.length + 1}`,
            title: option.title,
            detail: typeof option.detail === "string" ? option.detail : "",
            scores: cleanScores(option.scores),
            fit: typeof option.fit === "number" ? clamp01(option.fit) : 0,
            share: typeof option.share === "number" ? clamp01(option.share) : 0,
          });
        }
      }
      if (options.length < 2) continue;
      const ids = options.map((option) => option.id);
      steps.push({
        id: typeof step.id === "string" ? step.id : newId("s"),
        prompt: typeof step.prompt === "string" ? step.prompt : "",
        context: typeof step.context === "string" ? step.context : "",
        options,
        jev: cleanJudgement(step.jev, ids),
        jevError: typeof step.jevError === "string" ? step.jevError : null,
        chosenId: typeof step.chosenId === "string" && ids.includes(step.chosenId) ? step.chosenId : null,
      });
    }
  }

  const session: Session = {
    profile: typeof record.profile === "string" ? record.profile : "",
    traits,
    traitsSource: typeof record.traitsSource === "string" ? record.traitsSource : "",
    context: typeof record.context === "string" ? record.context : "",
    steps,
  };
  // Recompute the maths so a stale or hand-edited payload cannot show wrong bars.
  return {
    ...session,
    steps: session.steps.map((step) => ({ ...step, options: withMaths(step.options, traits) })),
  };
}
