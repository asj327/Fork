import test from "node:test";
import assert from "node:assert/strict";
import { fitOf as brainFitOf, withMaths as brainWithMaths } from "../server/brain.mjs";
import {
  addStep,
  choose,
  chosenOption,
  fitOf,
  lastChoiceLine,
  newSession,
  parseSession,
  serialize,
  setProfile,
  setTraits,
  setTraitWeight,
  stepBack,
  trail,
  withMaths,
} from "../dist/model.js";

const traits = [
  { id: "freedom", label: "Freedom over routine", weight: 0.8, why: "hates being scheduled" },
  { id: "thrift", label: "Thrift", weight: 0.4, why: "counts every dollar" },
];

const rawOptions = () => [
  { id: "o1", title: "Camp", detail: "two nights up the valley", scores: { freedom: 0.9, thrift: 0.2 }, fit: 0, share: 0 },
  { id: "o2", title: "Work", detail: "grind on the deadline", scores: { freedom: 0.1, thrift: 0.9 }, fit: 0, share: 0 },
];

const jev = { choice: "o1", probabilities: { o1: 0.62, o2: 0.38 }, confidence: 0.41 };

function sessionWithStep() {
  const blank = newSession();
  const withProfile = setProfile(blank, "broke, hates schedules");
  const weighed = setTraits(withProfile, traits, withProfile.profile);
  return addStep(weighed, {
    prompt: "three days off, what now?",
    context: "turned down the office job",
    options: rawOptions(),
    jev,
    jevError: null,
  });
}

test("client maths matches the server's for the same fixture", () => {
  const options = rawOptions();
  const client = withMaths(options, traits);
  const server = brainWithMaths(options, traits);
  assert.deepEqual(client.map((o) => o.fit), server.map((o) => o.fit));
  assert.deepEqual(client.map((o) => o.share), server.map((o) => o.share));
  assert.equal(fitOf(options[0].scores, traits), brainFitOf(options[0].scores, traits));
});

test("addStep computes the bars and carries the context forward", () => {
  const session = sessionWithStep();
  assert.equal(session.steps.length, 1);
  assert.equal(session.context, "turned down the office job");
  const [step] = session.steps;
  assert.ok(step.options[0].fit > step.options[1].fit);
  assert.ok(Math.abs(step.options[0].share + step.options[1].share - 1) < 0.002);
  assert.equal(step.chosenId, null);
});

test("choose records the branch and makes its context current", () => {
  const start = sessionWithStep();
  const session = choose(start, start.steps[0].id, "o1");
  assert.equal(session.steps[0].chosenId, "o1");
  assert.equal(chosenOption(session.steps[0]).title, "Camp");
  assert.match(lastChoiceLine(session), /three days off, what now\? → chose Camp/);
});

test("choose ignores option ids that do not exist", () => {
  const start = sessionWithStep();
  const session = choose(start, start.steps[0].id, "o9");
  assert.equal(session.steps[0].chosenId, null);
});

test("stepBack clears the last choice first, then drops the step", () => {
  const start = sessionWithStep();
  const chosen = choose(start, start.steps[0].id, "o1");
  const unChosen = stepBack(chosen);
  assert.equal(unChosen.steps.length, 1);
  assert.equal(unChosen.steps[0].chosenId, null);

  const dropped = stepBack(unChosen);
  assert.equal(dropped.steps.length, 0);
  assert.equal(dropped.context, "");
});

test("stepBack on an empty session is a no-op", () => {
  const blank = newSession();
  assert.deepEqual(stepBack(blank), blank);
});

test("moving a weight recomputes every step's bars", () => {
  const session = sessionWithStep();
  const before = session.steps[0].options[0].fit;
  const moved = setTraitWeight(session, "freedom", 0);
  const after = moved.steps[0].options[0].fit;
  assert.notEqual(before, after);
  assert.equal(moved.traits[0].weight, 0);
  assert.ok(moved.steps[0].options[1].fit > moved.steps[0].options[0].fit);
});

test("setTraits keeps existing branches on the new maths", () => {
  const session = sessionWithStep();
  const next = setTraits(session, [{ ...traits[0], weight: 0.1 }, traits[1]], session.profile);
  assert.equal(next.traits[0].weight, 0.1);
  assert.equal(next.steps.length, 1);
  assert.ok(next.steps[0].options.length === 2);
});

test("trail states whether Jev agreed", () => {
  const start = sessionWithStep();
  const session = choose(start, start.steps[0].id, "o1");
  assert.match(trail(session), /Camp \(Jev agreed\)/);
  const overruled = choose(start, start.steps[0].id, "o2");
  assert.match(trail(overruled), /Work \(against Jev\)/);
});

test("serialize/parse round-trips a session", () => {
  const start = sessionWithStep();
  const session = choose(start, start.steps[0].id, "o1");
  const restored = parseSession(serialize(session));
  assert.equal(restored.profile, session.profile);
  assert.equal(restored.traits.length, 2);
  assert.equal(restored.steps[0].chosenId, "o1");
  assert.equal(restored.steps[0].options[0].fit, session.steps[0].options[0].fit);
});

test("parseSession never throws and salvages what it can", () => {
  assert.deepEqual(parseSession("not json").steps, []);
  assert.deepEqual(parseSession(null).traits, []);

  const salvaged = parseSession(
    JSON.stringify({
      profile: "x",
      traits: [{ id: "a", label: "A", weight: 9 }, { id: "b", label: "B", weight: 0.5 }],
      steps: [
        { id: "s1", prompt: "kept", options: rawOptions(), jev, chosenId: "o2" },
        { id: "s2", prompt: "dropped", options: [{ id: "o1", title: "lonely" }] },
        { id: "s3", prompt: "bad choice", options: rawOptions(), chosenId: "nope" },
      ],
    }),
  );
  assert.equal(salvaged.traits[0].weight, 1);
  assert.deepEqual(salvaged.steps.map((step) => step.prompt), ["kept", "bad choice"]);
  assert.equal(salvaged.steps[0].chosenId, "o2");
  assert.equal(salvaged.steps[1].chosenId, null);
  assert.ok(Math.abs(salvaged.steps[0].options[0].share + salvaged.steps[0].options[1].share - 1) < 0.002);
});

test("parseSession drops a judgement that names no real option", () => {
  const parsed = parseSession(
    JSON.stringify({
      profile: "x",
      traits,
      steps: [{ id: "s1", prompt: "p", options: rawOptions(), jev: { ...jev, choice: "o9" } }],
    }),
  );
  assert.equal(parsed.steps[0].jev, null);
});
