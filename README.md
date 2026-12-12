# Fork

A decision explorer. You describe yourself once; that description is turned into
weighted preferences; each fork gets concrete branches scored against those
weights; and Jev — TypeSafe's System One model — decides which branch you would
actually take. You can take it, or not, and then branch again from there.

Two models, two jobs, deliberately separated:

```
your description ──► preferences (id, weight 0..1)          [generator]
fork + hidden context ──► 4 branches, each scored 0..1 per preference
maths: fit = Σ(weight × score) / Σ weight, share = fit² normalised
Jev:    choice over the branches ──► probabilities + confidence + its pick
```

The generator proposes and does arithmetic. Jev judges. Code never dresses a
guess up as a prediction: Jev evaluates options, it does not foresee outcomes.

## Run

```bash
npm install          # once, installs TypeScript
npm start            # builds, then serves http://localhost:5173
```

The key lives in `./.env` in this private repo, so pulling is enough to run it.
The server also takes `OPENCODE_GO_API_KEY` from the environment or
`~/.hermes/.env` — first non-empty wins — and `/api/health` reports which source
was used (`keySource`): `environment`, `./.env` or `~/.hermes/.env`. The value
never reaches the browser, only `https://opencode.ai/inference/go/...`.

```
PORT=5173            # server port
FORK_MODEL=glm-5.3-flash    # generator; deepseek-v4.1-flash is slower but wordier
FORK_JUDGE=jev-1.14         # jev-1.13-free exists on Console, not on Go
FORK_BASE_URL=https://opencode.ai/inference/go
```

## What it does

- **About you** → *Turn into maths*: 3–6 preferences, each with a weight and the
  phrase from your text that justified it. Every weight is a slider; moving one
  recomputes all the bars locally, and *ask Jev again* re-runs the judge.
- **The fork** → *Branch*: four mutually exclusive options with a one-line
  meaning each, scored against your weights, weighed by Jev in the same request.
  Two bars per card: `fit` (your weights speaking) and `jev` (what Jev thinks
  you will do). The gap between them is the point.
- **Choose** any card, including one Jev did not pick. The choice collapses into
  history, the hidden context is rewritten to its essence, and you type the next
  fork. *Back one step* undoes the last choice or drops an untouched branch.
- **Hidden context** — one collapsed drawer per step. The generator rewrites it
  every step, so it stays an essence of the decisions instead of a transcript.
- **Copy path** puts the chosen trail on the clipboard as plain text.
- Everything persists to `localStorage`; corrupt storage salvages what it can.

## Pulling and running it

```bash
git pull && npm ci && npm start
```

No key to fetch: `.env` is committed so the team gets a working app straight from
a pull. That also means anyone with read access to this repo, its private forks
or its history can read the key — if it ever leaves that circle, rotate it at
opencode.ai (deleting the file later does not remove it from history). To run on
your own key instead, export `OPENCODE_GO_API_KEY` in your shell: the environment
wins over the file. Without any key the app still loads — the masthead says
`no API key` and the POST routes answer `503` with the reason instead of making
numbers up.

## Test

```bash
npm test        # tsc, then 23 node:test cases over the maths, prompts and session model
npm run smoke   # live: profile → branch → weigh against the real endpoints (needs the server)
```

`npm test` asserts the client maths and the server maths agree on the same
fixture, so the two implementations cannot drift apart silently.

## Layout

```
server.mjs            static files + /api/profile, /api/branch, /api/weigh, /api/health
server/brain.mjs      prompts, validation, fit/share maths, Jev request and reply parsing
src/model.ts          session state and the same maths, DOM-free and tested
src/api.ts            typed fetch wrappers
src/ui.ts             rendering; no network, no state
src/main.ts           wiring, persistence, error handling
tests/                23 unit tests + a live smoke script
```

## Failure behaviour

If the key is missing, the pill in the masthead says `no API key`; if Jev fails,
the step keeps the maths bars and states that Jev did not answer. Nothing is
invented, and no probability is shown that did not come back from the model.
