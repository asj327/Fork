import type { Judgement, Option, Trait } from "./model.js";

export interface Health {
  ok: boolean;
  key: boolean;
  generator: string;
  judge: string;
}

export interface BranchReply {
  traits: Trait[];
  context: string;
  options: Option[];
  jev: Judgement | null;
  jevError: string | null;
  generator: string;
  judge: string;
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? `request failed (${response.status})`);
  return data;
}

export async function health(): Promise<Health> {
  try {
    const response = await fetch("/api/health");
    if (!response.ok) throw new Error(String(response.status));
    return (await response.json()) as Health;
  } catch {
    return { ok: false, key: false, generator: "unknown", judge: "unknown" };
  }
}

export function readProfile(profile: string): Promise<{ traits: Trait[] }> {
  return post<{ traits: Trait[] }>("/api/profile", { profile });
}

export function branch(input: {
  profile: string;
  traits: Trait[];
  context: string;
  prompt: string;
  lastChoice: string;
}): Promise<BranchReply> {
  return post<BranchReply>("/api/branch", input);
}

export function weigh(input: {
  profile: string;
  traits: Trait[];
  context: string;
  prompt: string;
  options: Option[];
}): Promise<BranchReply> {
  return post<BranchReply>("/api/weigh", input);
}
