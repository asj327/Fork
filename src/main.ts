import { branch, health, readProfile, weigh, type Health } from "./api.js";
import {
  addStep,
  choose,
  lastChoiceLine,
  newSession,
  parseSession,
  serialize,
  setProfile,
  setTraits,
  setTraitWeight,
  stepBack,
  trail,
} from "./model.js";
import { mountFork } from "./ui.js";

const STORAGE = "fork.session.v1";
const THEME_STORAGE = "fork.theme.v1";
const root = document.getElementById("app");
if (!root) throw new Error("missing #app");

let session = parseSession(localStorage.getItem(STORAGE));
let busy: string | null = null;
let error: string | null = null;
let healthInfo: Health | null = null;
let theme: "light" | "dark" = localStorage.getItem(THEME_STORAGE) === "dark" ? "dark" : "light";
document.documentElement.dataset.theme = theme;

const view = mountFork(
  root,
  { session, busy, error, health: healthInfo, theme },
  {
    onRead(profile) {
      void run("reading you", async () => {
        const trimmed = profile.trim();
        if (!trimmed) throw new Error("Write the description first — the weights are derived from it.");
        const reply = await readProfile(trimmed);
        session = setTraits(setProfile(session, trimmed), reply.traits, trimmed);
      });
    },

    onBranch(profile, prompt) {
      void run("proposing branches", async () => {
        const trimmed = profile.trim();
        if (!trimmed) throw new Error("Describe yourself first — the weights come from that text.");
        const traits = session.traitsSource === trimmed ? session.traits : [];
        const reply = await branch({
          profile: trimmed,
          traits,
          context: session.context,
          prompt: prompt.trim(),
          lastChoice: lastChoiceLine(session),
        });
        session = setProfile(session, trimmed);
        session = setTraits(session, reply.traits, trimmed);
        session = addStep(session, {
          prompt: prompt.trim(),
          context: reply.context,
          options: reply.options,
          jev: reply.jev,
          jevError: reply.jevError,
        });
      });
    },

    onWeight(traitId, weight) {
      session = setTraitWeight(session, traitId, weight);
      paint();
    },

    onChoose(stepId, optionId) {
      session = choose(session, stepId, optionId);
      paint();
    },

    onContext(stepId, value) {
      const steps = session.steps.map((step) =>
        step.id === stepId ? { ...step, context: value } : step,
      );
      const last = steps[steps.length - 1];
      session = { ...session, steps, context: last?.context ?? session.context };
      paint();
    },

    onWeigh(stepId) {
      void run("asking Jev", async () => {
        const step = session.steps.find((candidate) => candidate.id === stepId);
        if (!step) throw new Error("that fork is gone");
        const reply = await weigh({
          profile: session.profile,
          traits: session.traits,
          context: step.context,
          prompt: step.prompt,
          options: step.options,
        });
        session = {
          ...session,
          steps: session.steps.map((candidate) =>
            candidate.id === stepId
              ? { ...candidate, options: reply.options, jev: reply.jev, jevError: reply.jevError }
              : candidate,
          ),
        };
      });
    },

    onBack() {
      session = stepBack(session);
      paint();
    },

    onReset() {
      session = newSession();
      try {
        localStorage.removeItem(STORAGE);
      } catch {
        /* storage can be blocked; the in-memory reset still applies */
      }
      paint();
    },

    onCopy() {
      void run("copying", async () => {
        const text = trail(session);
        if (!text) throw new Error("nothing chosen yet");
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          const area = document.createElement("textarea");
          area.value = text;
          area.setAttribute("readonly", "");
          area.style.position = "fixed";
          area.style.opacity = "0";
          document.body.append(area);
          area.select();
          const copied = document.execCommand("copy");
          area.remove();
          if (!copied) throw new Error("this browser blocks clipboard writes");
        }
      });
    },

    onTheme(nextTheme) {
      theme = nextTheme;
      document.documentElement.dataset.theme = theme;
      try {
        localStorage.setItem(THEME_STORAGE, theme);
      } catch {
        /* a blocked localStorage must not prevent a theme change */
      }
      apply();
    },
  },
);

function apply(): void {
  view.update({ session, busy, error, health: healthInfo, theme });
}

function paint(): void {
  apply();
  try {
    localStorage.setItem(STORAGE, serialize(session));
  } catch {
    /* a full or blocked localStorage must not break the page */
  }
}

async function run(label: string, task: () => Promise<void>): Promise<void> {
  busy = label;
  error = null;
  paint();
  try {
    await task();
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught);
  } finally {
    busy = null;
    paint();
  }
}

void health().then((info) => {
  healthInfo = info;
  apply();
});
