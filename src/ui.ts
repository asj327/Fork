import type { Health } from "./api.js";
import {
  type Option,
  type Session,
  type Step,
  type Trait,
  chosenOption,
  drivers,
} from "./model.js";

export interface ForkState {
  session: Session;
  busy: string | null;
  error: string | null;
  health: Health | null;
  theme: "light" | "dark";
}

export interface ForkIntents {
  onRead(profile: string): void;
  onBranch(profile: string, prompt: string): void;
  onWeight(traitId: string, weight: number): void;
  onChoose(stepId: string, optionId: string): void;
  onContext(stepId: string, value: string): void;
  onWeigh(stepId: string): void;
  onBack(): void;
  onReset(): void;
  onCopy(): void;
  onTheme(theme: "light" | "dark"): void;
}

const IDEAS = [
  "Three days off, 200 dollars, a deadline I keep dodging.",
  "Two offers on the table and neither is obviously right.",
  "Do I move in with my partner this year?",
];

const pct = (value: number): string => `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%`;

const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string | null,
  text?: string,
): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
};

function button(label: string, className: string): HTMLButtonElement {
  const node = el("button", className, label);
  node.type = "button";
  return node;
}

export function mountFork(
  root: HTMLElement,
  initial: ForkState,
  intents: ForkIntents,
): { update(next: ForkState): void } {
  let state = initial;
  const drafts = { profile: initial.session.profile, prompt: "" };
  const contextDrafts = new Map<string, string>();

  function render(): void {
    const active = document.activeElement;
    const focusKey = active instanceof HTMLElement ? active.dataset["focus"] : undefined;
    const caret =
      active instanceof HTMLTextAreaElement || active instanceof HTMLInputElement
        ? active.selectionStart
        : null;

    root.replaceChildren();
    const shell = el("div", "shell");
    shell.append(masthead());
    const layout = el("div", "layout");
    layout.append(panel(), mainColumn());
    shell.append(layout);
    root.append(shell);

    if (focusKey) {
      const target = root.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`);
      target?.focus();
      if (target instanceof HTMLTextAreaElement && caret !== null) {
        target.setSelectionRange(caret, caret);
      }
    }
  }

  function masthead(): HTMLElement {
    const head = el("header", "masthead");
    const identity = el("div", "identity");
    const title = el("h1", "wordmark");
    title.append(el("span", "wordmark-mark", "⋔"), document.createTextNode("Fork"));
    identity.append(title);
    identity.append(
      el("p", "tagline", "Your description becomes weights. The weights score the branches. Jev decides."),
    );
    head.append(identity);

    const tools = el("div", "tools");
    tools.append(statusPill());
    const theme = button(state.theme === "dark" ? "Light mode" : "Dark mode", "ghost theme-toggle");
    theme.setAttribute("aria-pressed", String(state.theme === "dark"));
    theme.addEventListener("click", () => intents.onTheme(state.theme === "dark" ? "light" : "dark"));
    tools.append(theme);
    const reset = button("Start over", "ghost");
    reset.addEventListener("click", () => {
      if (window.confirm("Wipe the description, the weights and every branch?")) intents.onReset();
    });
    tools.append(reset);
    head.append(tools);
    return head;
  }

  function statusPill(): HTMLElement {
    const pill = el("span", "status");
    if (!state.health) {
      pill.classList.add("status-wait");
      pill.textContent = "checking";
    } else if (!state.health.key) {
      pill.classList.add("status-bad");
      pill.textContent = "no API key";
      pill.title = "Set OPENCODE_GO_API_KEY in the environment or ~/.hermes/.env";
    } else if (!state.health.ok) {
      pill.classList.add("status-bad");
      pill.textContent = "server down";
    } else {
      pill.classList.add("status-ok");
      pill.textContent = `jev ${state.health.judge} · ${state.health.generator}`;
    }
    return pill;
  }

  function panel(): HTMLElement {
    const aside = el("aside", "panel");
    const field = el("label", "field");
    field.append(el("span", "field-label", "About you"));
    const area = el("textarea", "profile-input");
    area.rows = 8;
    area.dataset["focus"] = "profile";
    area.value = drafts.profile;
    area.placeholder =
      "What you are like and what you are protecting: money, time, mood, obligations, what you keep saying yes to and regretting.";
    area.addEventListener("input", () => {
      drafts.profile = area.value;
    });
    field.append(area);
    aside.append(field);

    const read = button(state.busy === "reading you" ? "Reading…" : "Turn into maths", "primary wide");
    read.disabled = Boolean(state.busy);
    read.addEventListener("click", () => intents.onRead(drafts.profile));
    aside.append(read);

    const traits = el("div", "traits");
    if (state.session.traits.length === 0) {
      traits.append(
        el(
          "p",
          "empty-note",
          "No weights yet. That paragraph is the input — 3 to 6 preferences come out of it, and you can move them afterwards.",
        ),
      );
    } else {
      if (drafts.profile.trim() && state.session.traitsSource !== drafts.profile) {
        traits.append(el("p", "stale-note", "The description has changed since these weights were read."));
      }
      for (const trait of state.session.traits) traits.append(traitRow(trait));
    }
    traits.append(
      el("p", "formula", "fit = Σ weight × score ⁄ Σ weight · share = fit² normalised"),
    );
    aside.append(traits);
    return aside;
  }

  function traitRow(trait: Trait): HTMLElement {
    const row = el("div", "trait");
    const top = el("div", "trait-top");
    top.append(el("span", "trait-label", trait.label));
    const value = el("span", "trait-value", trait.weight.toFixed(2));
    top.append(value);
    row.append(top);

    const range = el("input", "trait-range");
    range.type = "range";
    range.min = "0";
    range.max = "1";
    range.step = "0.05";
    range.value = String(trait.weight);
    range.disabled = Boolean(state.busy);
    range.setAttribute("aria-label", `Weight for ${trait.label}`);
    range.addEventListener("input", () => {
      value.textContent = Number(range.value).toFixed(2);
    });
    range.addEventListener("change", () => intents.onWeight(trait.id, Number(range.value)));
    row.append(range);

    if (trait.why) row.append(el("p", "trait-why", trait.why));
    return row;
  }

  function mainColumn(): HTMLElement {
    const main = el("main", "main");
    if (state.error) {
      const banner = el("p", "banner", state.error);
      banner.setAttribute("role", "alert");
      main.append(banner);
    }
    main.append(composer());
    if (state.session.steps.length === 0) {
      main.append(ideas());
    } else {
      const list = el("ol", "steps");
      state.session.steps.forEach((step, index) => list.append(stepNode(step, index)));
      main.append(list);
    }
    main.append(footer());
    return main;
  }

  function composer(): HTMLElement {
    const section = el("section", "composer");
    const field = el("label", "field");
    field.append(el("span", "field-label", "The fork"));
    const area = el("textarea", "prompt-input");
    area.rows = 3;
    area.value = drafts.prompt;
    area.dataset["focus"] = "prompt";
    area.placeholder = "Where are you right now, and what are you choosing between?";
    area.addEventListener("input", () => {
      drafts.prompt = area.value;
    });
    area.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submit();
      }
    });
    field.append(area);

    const row = el("div", "composer-row");
    const go = button(state.busy && state.busy !== "reading you" ? `${state.busy}…` : "Branch", "primary");
    go.disabled = Boolean(state.busy);
    go.addEventListener("click", submit);
    row.append(go);
    row.append(el("span", "hint", "↵ to branch · shift+↵ for a new line · the prompt is the fork, the hidden context carries the rest"));
    section.append(field, row);

    function submit(): void {
      intents.onBranch(drafts.profile, drafts.prompt);
    }
    return section;
  }

  function ideas(): HTMLElement {
    const box = el("section", "ideas");
    box.append(el("p", "ideas-note", "No branch yet. Start with a prompt above, or try one of these:"));
    const row = el("div", "ideas-row");
    for (const idea of IDEAS) {
      const chip = button(idea, "chip");
      chip.addEventListener("click", () => {
        drafts.prompt = idea;
        render();
        root.querySelector<HTMLElement>('[data-focus="prompt"]')?.focus();
      });
      row.append(chip);
    }
    box.append(row);
    return box;
  }

  function stepNode(step: Step, index: number): HTMLElement {
    const chosen = chosenOption(step);
    const current = !chosen && index === state.session.steps.length - 1;
    const article = el("article", chosen ? "step step-chosen" : current ? "step step-current" : "step");

    const head = el("div", "step-head");
    head.append(el("span", "step-no", String(index + 1).padStart(2, "0")));
    head.append(el("p", "step-prompt", step.prompt || "Continuing from the context"));
    const tools = el("div", "step-tools");
    if (!chosen) {
      const again = button("ask Jev again", "link");
      again.disabled = Boolean(state.busy);
      again.addEventListener("click", () => intents.onWeigh(step.id));
      tools.append(again);
    }
    head.append(tools);
    article.append(head);

    if (chosen) {
      const row = el("div", "chosen-row");
      row.append(el("span", "chosen-mark", "→"), el("span", "chosen-title", chosen.title));
      row.append(el("span", "chosen-note", chosenNote(step, chosen)));
      article.append(row);
      if (chosen.detail) article.append(el("p", "chosen-detail", chosen.detail));
    } else {
      if (step.jevError) {
        article.append(el("p", "jev-error", `Jev did not answer: ${step.jevError}`));
      }
      const legend = el("div", "legend");
      const fitKey = el("span", "legend-item");
      fitKey.append(el("i", "swatch swatch-fit"), document.createTextNode("fit — how your weights score it"));
      const jevKey = el("span", "legend-item");
      jevKey.append(el("i", "swatch swatch-jev"), document.createTextNode("jev — what Jev thinks you will take"));
      legend.append(fitKey, jevKey);
      article.append(legend);
      const grid = el("div", "options");
      for (const option of step.options) grid.append(optionCard(step, option));
      article.append(grid);
      article.append(jevLine(step));
    }

    article.append(contextDrawer(step));
    return article;
  }

  function chosenNote(step: Step, chosen: Option): string {
    if (!step.jev) return "chosen · no Jev reading";
    const probability = step.jev.probabilities[chosen.id] ?? 0;
    const agreed = step.jev.choice === chosen.id;
    return `chosen · ${agreed ? "Jev agreed" : "against Jev"} ${pct(probability)}`;
  }

  function optionCard(step: Step, option: Option): HTMLElement {
    const card = el("button", "option");
    card.type = "button";
    card.disabled = Boolean(state.busy);

    const top = el("div", "option-head");
    top.append(el("span", "option-title", option.title));
    if (step.jev?.choice === option.id) top.append(el("span", "tag", "Jev's pick"));
    card.append(top);

    if (option.detail) card.append(el("p", "option-detail", option.detail));

    const probability = step.jev ? step.jev.probabilities[option.id] ?? 0 : null;
    card.append(barRow("fit", option.share, "bar-fit", pct(option.share)));
    card.append(
      barRow(
        "jev",
        probability ?? 0,
        probability === null ? "bar-jev bar-empty" : "bar-jev",
        probability === null ? "—" : pct(probability),
      ),
    );

    const pulled = drivers(option, state.session.traits);
    if (pulled.length) card.append(el("p", "drivers", `scores: ${pulled.join(" · ")}`));

    card.addEventListener("click", () => intents.onChoose(step.id, option.id));
    return card;
  }

  function barRow(label: string, value: number, className: string, text: string): HTMLElement {
    const row = el("div", "bar-row");
    row.append(el("span", "bar-label", label));
    const track = el("span", `bar ${className}`);
    const fill = el("i");
    fill.style.width = `${Math.max(0, Math.min(1, value)) * 100}%`;
    track.append(fill);
    row.append(track);
    row.append(el("span", "bar-value", text));
    return row;
  }

  function jevLine(step: Step): HTMLElement {
    const line = el("p", "jev-line");
    if (!step.jev) {
      line.classList.add("muted");
      line.textContent = step.jevError
        ? "The bars are the maths alone — Jev is unavailable for this fork."
        : "Weighing this fork…";
      return line;
    }
    const probability = step.jev.probabilities[step.jev.choice] ?? 0;
    const confidence = step.jev.confidence;
    const word = confidence >= 0.65 ? "clear" : confidence >= 0.4 ? "leaning" : "close call";
    line.append(el("span", "jev-label", "Jev's pick"));
    const pick = step.options.find((option) => option.id === step.jev?.choice);
    line.append(el("b", null, pick ? pick.title : step.jev.choice));
    line.append(
      document.createTextNode(` · ${pct(probability)} · confidence ${confidence.toFixed(2)} (${word})`),
    );

    const top = [...step.options].sort((a, b) => b.share - a.share)[0];
    if (top && step.jev.choice !== top.id) {
      line.append(el("span", "override", ` — the maths alone leans to ${top.title}`));
    }
    return line;
  }

  function contextDrawer(step: Step): HTMLElement {
    const details = el("details", "context");
    details.append(el("summary", null, "hidden context"));
    const area = el("textarea", "context-input");
    area.rows = 4;
    area.dataset["focus"] = `context:${step.id}`;
    area.value = contextDrafts.get(step.id) ?? step.context;
    area.addEventListener("input", () => contextDrafts.set(step.id, area.value));
    area.addEventListener("change", () => intents.onContext(step.id, area.value));
    details.append(area);
    return details;
  }

  function footer(): HTMLElement {
    const foot = el("footer", "footnote");
    foot.append(
      el(
        "p",
        null,
        "Share ranks the options under your weights; Jev's probability is the decision. A gap between them means what they would do is not what their own weights recommend.",
      ),
    );
    const row = el("div", "foot-row");
    const back = button("Back one step", "link");
    back.disabled = state.session.steps.length === 0 || Boolean(state.busy);
    back.addEventListener("click", () => intents.onBack());
    const copy = button("Copy path", "link");
    copy.disabled = !state.session.steps.some((step) => step.chosenId);
    copy.addEventListener("click", () => intents.onCopy());
    row.append(back, copy);
    foot.append(row);
    return foot;
  }

  render();

  return {
    update(next: ForkState): void {
      const profileWasEmpty = drafts.profile === "";
      const addedStep = next.session.steps.length > state.session.steps.length;
      state = next;
      if (profileWasEmpty && next.session.profile) drafts.profile = next.session.profile;
      if (addedStep) drafts.prompt = "";
      render();
      if (addedStep) {
        root.querySelector(".step:last-child")?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
  };
}
