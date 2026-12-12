// Fork — static file server plus the two upstream calls.
// The API key lives here and never reaches the browser.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import {
  GENERATOR_MODEL,
  JUDGE_MODEL,
  buildBranchPrompt,
  buildJevBody,
  buildTraitPrompt,
  capContext,
  cleanOptions,
  cleanTraits,
  parseEnv,
  parseJevAnswer,
  parseJsonLoose,
  withMaths,
} from "./server/brain.mjs";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const PORT = Number(process.env.PORT ?? 5173);
const BASE = (process.env.FORK_BASE_URL ?? "https://opencode.ai/inference/go").replace(/\/$/, "");
const MODEL = process.env.FORK_MODEL ?? GENERATOR_MODEL;
const JUDGE = process.env.FORK_JUDGE ?? JUDGE_MODEL;
const SESSION = "fork-app";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function readEnvFile(path) {
  try {
    return parseEnv(readFileSync(path, "utf8")).OPENCODE_GO_API_KEY ?? "";
  } catch {
    return "";
  }
}

/** Key lookup order: environment, then ./.env, then ~/.hermes/.env. Value never logged. */
function loadKey() {
  const sources = [
    ["environment", () => process.env.OPENCODE_GO_API_KEY ?? ""],
    ["./.env", () => readEnvFile(join(ROOT, ".env"))],
    ["~/.hermes/.env", () => readEnvFile(join(homedir(), ".hermes", ".env"))],
  ];
  for (const [name, read] of sources) {
    const value = read();
    if (value) return { value, source: name };
  }
  return { value: "", source: "none" };
}

const { value: KEY, source: KEY_SOURCE } = loadKey();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function upstream(path, body, timeoutMs) {
  const attempt = async () => {
    const res = await fetch(`${BASE}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${KEY}`,
        "content-type": "application/json",
        "x-opencode-session": SESSION,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (!res.ok) {
      const detail = data?.error?.message ?? data?.error ?? raw.slice(0, 200);
      throw new Error(
        `${path} → ${res.status}: ${typeof detail === "string" ? detail : JSON.stringify(detail)}`,
      );
    }
    return data;
  };
  try {
    return await attempt();
  } catch (error) {
    if (!KEY) throw new HttpError(503, "no OPENCODE_GO_API_KEY: set it in the environment, ./.env or ~/.hermes/.env");
    await new Promise((r) => setTimeout(r, 400));
    return attempt();
  }
}

async function generate(system, user, maxTokens) {
  const data = await upstream(
    "/v1/chat/completions",
    {
      model: MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
    },
    45000,
  );
  const content = data?.choices?.[0]?.message?.content ?? "";
  if (!String(content).trim()) {
    throw new Error(
      "the generator spent its whole budget on reasoning and returned no content — raise max_tokens or set FORK_MODEL",
    );
  }
  try {
    return parseJsonLoose(content);
  } catch (error) {
    throw new Error(`could not read the generator's JSON: ${error.message}`);
  }
}

function text(value, limit) {
  return String(value ?? "").slice(0, limit).trim();
}

async function judge(profile, traits, options, context, prompt) {
  const body = buildJevBody({ profile, traits, options, context, prompt });
  if (JUDGE !== JUDGE_MODEL) body.model = JUDGE;
  const data = await upstream("/systemone/v1/systemone", body, 25000);
  return parseJevAnswer(data, options.map((o) => o.id));
}

const routes = {
  "GET /api/health": async () => ({ ok: true, key: Boolean(KEY), keySource: KEY_SOURCE, generator: MODEL, judge: JUDGE }),

  "POST /api/profile": async (body) => {
    const profile = text(body.profile, 8000);
    if (!profile) throw new HttpError(400, "describe yourself first — the weights are derived from that text");
    const request = buildTraitPrompt(profile);
    return { traits: cleanTraits(await generate(request.system, request.user, 1400)), generator: MODEL };
  },

  "POST /api/branch": async (body) => {
    const profile = text(body.profile, 8000);
    const prompt = text(body.prompt, 2000);
    const context = text(body.context, 4000);
    const lastChoice = text(body.lastChoice, 300);
    if (!profile) throw new HttpError(400, "describe yourself first — the weights are derived from that text");

    const traits =
      Array.isArray(body.traits) && body.traits.length
        ? cleanTraits({ traits: body.traits })
        : cleanTraits(await (async () => {
            const request = buildTraitPrompt(profile);
            return generate(request.system, request.user, 1400);
          })());

    const request = buildBranchPrompt({ profile, traits, context, prompt, lastChoice });
    const reply = await generate(request.system, request.user, 1800);
    const options = withMaths(cleanOptions(reply, traits.map((t) => t.id)), traits);
    const nextContext = capContext(reply.context);
    if (!nextContext) throw new Error("the generator returned an empty context");

    let jev = null;
    let jevError = null;
    try {
      const answer = await judge(profile, traits, options, nextContext, prompt);
      if (answer.error) jevError = answer.error;
      else jev = answer;
    } catch (error) {
      jevError = error.message ?? String(error);
    }

    return { traits, context: nextContext, options, jev, jevError, generator: MODEL, judge: JUDGE };
  },

  "POST /api/weigh": async (body) => {
    const profile = text(body.profile, 8000);
    const prompt = text(body.prompt, 2000);
    const context = text(body.context, 4000);
    if (!profile) throw new HttpError(400, "describe yourself first");
    if (!Array.isArray(body.options) || body.options.length < 2) {
      throw new HttpError(400, "at least two options are needed to weigh");
    }
    const traits = cleanTraits({ traits: body.traits });
    const options = withMaths(cleanOptions({ options: body.options }, traits.map((t) => t.id)), traits);

    let jev = null;
    let jevError = null;
    try {
      const answer = await judge(profile, traits, options, context, prompt);
      if (answer.error) jevError = answer.error;
      else jev = answer;
    } catch (error) {
      jevError = error.message ?? String(error);
    }
    return { traits, context: capContext(context), options, jev, jevError, generator: MODEL, judge: JUDGE };
  },
};

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new HttpError(413, "request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolveBody({});
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new HttpError(400, "body must be JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const pathname = decodeURIComponent(url.pathname);
  const key = `${req.method} ${pathname}`;

  if (routes[key]) {
    try {
      const body = req.method === "POST" ? await readBody(req) : {};
      sendJson(res, 200, await routes[key](body));
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 502;
      sendJson(res, status, { error: error.message ?? String(error) });
    }
    return;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: `no route for ${key}` });
    return;
  }

  let file = pathname;
  if (file.endsWith("/")) file += "index.html";
  const target = resolve(join(ROOT, normalize(file)));
  if (!target.startsWith(ROOT)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {
      "content-type": TYPES[extname(target)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(await readFile(target));
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  }
});

server.listen(PORT, () => {
  console.log(
    `Fork → http://localhost:${PORT}  (generator ${MODEL}, judge ${JUDGE}, key from ${KEY_SOURCE})`,
  );
});
