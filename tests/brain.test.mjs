import test from "node:test";
import assert from "node:assert/strict";
import {
  buildBranchPrompt,
  buildJevBody,
  capContext,
  cleanOptions,
  cleanTraits,
  drivers,
  fitOf,
  parseEnv,
  parseJevAnswer,
  parseJsonLoose,
  withMaths,
} from "../server/brain.mjs";

const traits = [
  { id: "freedom", label: "Freedom over routine", weight: 0.8, why: "hates being scheduled" },
  { id: "thrift", label: "Thrift", weight: 0.4, why: "counts every dollar" },
];

const options = () =>
  cleanOptions(
    {
      options: [
        { title: "Camp", detail: "two nights up the valley", scores: { freedom: 0.9, thrift: 0.2 } },
        { title: "Work", detail: "grind on the deadline", scores: { freedom: 0.1, thrift: 0.9 } },
      ],
    },
    ["freedom", "thrift"],
  );

test("parseJsonLoose unwraps fenced and chatty replies", () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('here you go: {"a":2} — thanks'), { a: 2 });
  assert.throws(() => parseJsonLoose("no json here"), /no JSON object/);
  assert.throws(() => parseJsonLoose("  "), /empty reply/);
});

test("parseEnv reads quoted values and ignores junk lines", () => {
  const env = parseEnv('# comment\nOPENCODE_GO_API_KEY="abc" \nOTHER=\'d e f\'\nBAD LINE\n');
  assert.equal(env.OPENCODE_GO_API_KEY, "abc");
  assert.equal(env.OTHER, "d e f");
  assert.equal(env.BAD, undefined);
});

test("capContext flattens whitespace and cuts at a word boundary", () => {
  assert.equal(capContext("  a\n\nb   c "), "a b c");
  const long = "word ".repeat(400);
  const capped = capContext(long, 50);
  assert.ok(capped.length <= 50);
  assert.ok(!capped.endsWith("wor"));
});

test("cleanTraits slugs ids, clamps weights and drops duplicates", () => {
  const out = cleanTraits({
    traits: [
      { id: "Freedom!", label: "Freedom", weight: 4 },
      { id: "freedom", label: "duplicate id", weight: 0.4 },
      { label: "Money Worry", weight: -2 },
    ],
  });
  assert.deepEqual(out.map((t) => t.id), ["freedom", "money-worry"]);
  assert.equal(out[0].weight, 1);
  assert.equal(out[1].weight, 0);
  assert.throws(() => cleanTraits({ traits: [{ label: "only one" }] }), /fewer than two/);
});

test("cleanOptions fills unscored preferences with a neutral 0.5", () => {
  const [camp, work] = cleanOptions(
    { options: [{ title: "Camp", scores: { freedom: 5 } }, { title: "Work", detail: "grind" }] },
    ["freedom", "thrift"],
  );
  assert.equal(camp.id, "o1");
  assert.equal(camp.scores.freedom, 1);
  assert.equal(camp.scores.thrift, 0.5);
  assert.equal(work.scores.thrift, 0.5);
  assert.throws(() => cleanOptions({ options: [{ title: "one" }] }, ["freedom"]), /fewer than two/);
});

test("fitOf is the weighted mean and treats missing scores as neutral", () => {
  assert.equal(fitOf({ freedom: 1, thrift: 0 }, traits), 0.667);
  assert.equal(fitOf({}, traits), 0.5);
  assert.equal(fitOf({ freedom: 1, thrift: 1 }, []), 0.5);
});

test("withMaths gives fit-squared shares that sum to one and rank the options", () => {
  const out = withMaths(options(), traits);
  const sum = out.reduce((n, option) => n + option.share, 0);
  assert.ok(Math.abs(sum - 1) < 0.002, `shares should sum to 1, got ${sum}`);
  assert.ok(out[0].fit > out[1].fit);
  assert.ok(out[0].share > out[1].share);
});

test("drivers names the two preferences pulling hardest", () => {
  const [camp] = options();
  assert.deepEqual(drivers(camp, traits), ["Freedom over routine 0.90", "Thrift 0.20"]);
});

test("buildBranchPrompt carries the weights, the profile and the score keys", () => {
  const request = buildBranchPrompt({
    profile: "I hate schedules and I am broke",
    traits,
    context: "already turned down the office job",
    prompt: "what do I do with three days off?",
    lastChoice: "",
  });
  assert.match(request.user, /freedom · weight 0\.8/);
  assert.match(request.user, /Score keys are exactly: freedom, thrift/);
  assert.match(request.user, /I hate schedules/);
  assert.match(request.user, /already turned down the office job/);
  assert.match(request.system, /JSON/);
});

test("buildJevBody asks Jev to choose, with the maths as evidence", () => {
  const weighed = withMaths(options(), traits);
  const body = buildJevBody({
    profile: "I hate schedules and I am broke",
    traits,
    options: weighed,
    context: "already turned down the office job",
    prompt: "what do I do with three days off?",
  });
  assert.equal(body.model, "jev-1.14");
  assert.equal(body.questions.decision.type, "choice");
  assert.deepEqual(Object.keys(body.questions.decision.criteria).sort(), ["o1", "o2"]);
  assert.match(body.state, /weight 0\.8/);
  assert.match(body.state, /fit 0\.667/);
  assert.match(body.questions.decision.criteria.o2, /strongest on/);
  assert.match(body.questions.decision.instructions, /which branch/i);
});

test("parseJevAnswer keeps the distribution and repairs an unknown pick", () => {
  const answer = parseJevAnswer(
    { answers: { decision: { type: "choice", choice: "o1", confidence: 0.4, probabilities: { o1: 0.61, o2: 0.39 } } } },
    ["o1", "o2"],
  );
  assert.deepEqual(answer, { choice: "o1", probabilities: { o1: 0.61, o2: 0.39 }, confidence: 0.4 });

  const repaired = parseJevAnswer(
    { answers: { decision: { type: "choice", choice: "nope", probabilities: { o1: 0.2, o2: 0.7, o3: 0.1 } } } },
    ["o1", "o2", "o3"],
  );
  assert.equal(repaired.choice, "o2");

  assert.match(parseJevAnswer({ answers: {} }, ["o1"]).error, /no choice answer/);
  assert.match(
    parseJevAnswer({ answers: { decision: { type: "choice", probabilities: {} } } }, ["o1"]).error,
    /empty distribution/,
  );
});
