import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, paths } from './config.ts';
import { writeAtomic } from './images.ts';
import type { Log } from './log.ts';

/** The plan's allowance is used up. Progress is saved; run the same command again later. */
export class PlanLimit extends Error { override name = 'PlanLimit'; }
/** A photo did not reach Claude, or the answer broke the rules. Worth another try. */
export class BadAnswer extends Error { override name = 'BadAnswer'; }
/** It was told to stop. */
export class Halted extends Error { override name = 'Halted'; }

export interface Picture { code: string; file: string }
export interface Ask<T> {
  name: string; model: string; effort: 'low' | 'medium' | 'high';
  system: string; text: string; pictures?: Picture[]; schema: Record<string, any>;
  /** Extra rules the answer must meet. Returns what is wrong, or nothing. */
  check?: (answer: T) => string | undefined;
  /** Where the answer is kept, when it isn't with the rest. */
  folder?: string;
  /** Stops it at once. Nothing is tried again after that. */
  signal?: AbortSignal;
}
export type Send = (args: string[], message: string, signal?: AbortSignal) => Promise<{ stdout: string; stderr: string; code: number | null }>;

// ---- small helpers for answer shapes ----
export const str = { type: 'string' } as const;
export const strs = { type: 'array', items: str } as const;
export const bool = { type: 'boolean' } as const;
export const int = (minimum: number, maximum: number) => ({ type: 'integer', minimum, maximum });
export const oneOf = (...v: string[]) => ({ enum: v });
export const list = (items: object) => ({ type: 'array', items });
export const obj = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

const LIMIT = /usage limit|limit reached|reached your|out of (extra )?usage|exceeded your/i;
const TEMPORARY = /overloaded|rate.?limit|too many requests|\b(429|500|502|503|504|529)\b|econnreset|etimedout|enotfound|socket hang up|network|connection error|timed out/i;

export function kindOfError(text: string): 'limit' | 'temporary' | 'final' {
  return LIMIT.test(text) ? 'limit' : TEMPORARY.test(text) ? 'temporary' : 'final';
}

const spawnClaude: Send = (args, message, signal) => new Promise((resolve, reject) => {
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY; // use the plan sign-in; never bill an API key by accident
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDECODE; // set inside a Claude Code session, where it would block a second one
  const child = spawn(config.claudeBin, args, { cwd: tmpdir(), env, stdio: ['pipe', 'pipe', 'pipe'] });
  let stdout = '', stderr = '', late = false;
  const halt = () => child.kill('SIGKILL'); signal?.addEventListener('abort', halt, { once: true });
  const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, config.claude.timeoutMs);
  child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
  child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
  child.stdin.on('error', () => { /* it exited early; the exit says why */ });
  child.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); reject(e.code === 'ENOENT' ? new Error(`Can't find Claude Code ("${config.claudeBin}"). Install it and sign in, then try again.`) : e); });
  child.on('close', (code) => { clearTimeout(timer); signal?.removeEventListener('abort', halt); resolve(late ? { stdout: '', stderr: 'timed out', code: 1 } : { stdout, stderr, code }); });
  child.stdin.end(message);
});

/**
 * Did every picture arrive? Returns the codes that count as lost, or none.
 * A dropped picture makes the list of codes shorter. A misread one keeps its length, so when the count is
 * right, a code or two may be wrong. In a big batch, one or two left off the list is a slip, not a loss.
 */
export function lostPictures(sent: string[], seen: string[]): string[] {
  const got = new Set(seen), missing = sent.filter((c) => !got.has(c)), slips = Math.min(3, Math.floor(sent.length * 0.02));
  const allowed = sent.length < 40 ? (seen.length === sent.length ? Math.max(1, Math.floor(sent.length / 10)) : 0) : slips;
  return missing.length > allowed ? missing : [];
}

export class Claude {
  private running = 0;
  private queue: (() => void)[] = [];
  used = { calls: 0, cached: 0, tokensIn: 0, tokensOut: 0 };
  constructor(private log: Log, private send: Send = spawnClaude, private wait = (ms: number) => new Promise((r) => setTimeout(r, ms))) {}

  /**
   * One question, answered as JSON. Each answer is kept on disk under a key made from everything
   * that went in, so running again never repeats a finished call.
   */
  async ask<T>(q: Ask<T>): Promise<T> {
    const pictures = q.pictures ?? [];
    const bytes = pictures.reduce((s, p) => s + statSync(p.file).size, 0);
    if (bytes > config.claude.maxImageBytes) throw new Error(`${q.name}: ${Math.round(bytes / 1e6)} MB of photos is over the ${config.claude.maxImageBytes / 1e6} MB limit for one request`);
    const schema = pictures.length ? { ...q.schema, properties: { codes_seen: strs, ...q.schema.properties }, required: ['codes_seen', ...q.schema.required] } : q.schema;
    const text = pictures.length ? `${q.text}\n\ncodes_seen: read the code off every photo you received, in order, and list them all.` : q.text;
    const images = pictures.map((p) => readFileSync(p.file));

    const hash = createHash('sha256').update(JSON.stringify([q.model, q.effort, q.system, text, schema]));
    for (const i of images) hash.update(createHash('sha256').update(i).digest());
    const key = hash.digest('hex').slice(0, 24);
    const folder = q.folder ?? paths.calls();
    mkdirSync(folder, { recursive: true });
    const saved = join(folder, `${key}.json`);
    if (existsSync(saved)) {
      this.used.cached++;
      this.log.event('claude-cached', { call: q.name });
      return JSON.parse(readFileSync(saved, 'utf8')).answer as T;
    }

    const message = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }, ...images.map((d) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d.toString('base64') } }))] } }) + '\n';
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', q.model, '--effort', q.effort,
      '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence', '--system-prompt', q.system, '--json-schema', JSON.stringify(schema)];

    let bad = 0, first: Error | undefined;
    for (let attempt = 1; ; attempt++) {
      // However the work is split up, only a few copies of Claude run at once.
      while (this.running >= config.claude.parallel) await new Promise<void>((go) => this.queue.push(go));
      if (q.signal?.aborted) { this.queue.shift()?.(); throw new Halted(`${q.name}: stopped`); }
      this.running++;
      const t = Date.now();
      this.log.event('claude-start', { call: q.name, key, model: q.model, photos: pictures.length || undefined, mb: bytes ? Math.round(bytes / 1e5) / 10 : undefined, attempt });
      const reply = await this.send(args, message, q.signal).finally(() => { this.running--; this.queue.shift()?.(); });
      if (q.signal?.aborted) { this.log.event('claude-stopped', { call: q.name }); throw new Halted(`${q.name}: stopped`); }
      const raw = join(folder, `${key}.reply-${attempt}.jsonl`);
      await writeAtomic(raw, reply.stdout || reply.stderr); // keep the raw reply before trying to read it
      try {
        const { answer, usage, model } = readReply<T & { codes_seen?: string[] }>(reply);
        const sent = pictures.map((p) => p.code), seen = answer.codes_seen ?? [], missing = sent.filter((c) => !seen.includes(c)), lost = lostPictures(sent, seen);
        if (lost.length) throw new BadAnswer(`${lost.length} of ${sent.length} photos did not reach Claude (${lost.slice(0, 8).join(', ')})`);
        const wrong = q.check?.(answer);
        if (wrong) throw new BadAnswer(wrong);
        const tokensIn = (usage?.input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) + (usage?.cache_read_input_tokens ?? 0), tokensOut = usage?.output_tokens ?? 0;
        this.used.calls++; this.used.tokensIn += tokensIn; this.used.tokensOut += tokensOut;
        await writeAtomic(saved, JSON.stringify({ call: q.name, model, at: new Date().toISOString(), sent, missing, tokensIn, tokensOut, answer }, null, 1));
        this.log.event('claude-finish', { call: q.name, secs: Math.round((Date.now() - t) / 100) / 10, tokensIn, tokensOut, misread: missing.length ? missing : undefined });
        return answer;
      } catch (e) {
        const err = e as Error;
        first ??= err;
        const again = !(err instanceof PlanLimit) && (err instanceof BadAnswer ? ++bad < 3 : kindOfError(err.message) === 'temporary' && attempt < config.claude.retries);
        this.log.event(again ? 'claude-retry' : 'claude-fail', { call: q.name, error: err.message, reply: raw });
        if (err instanceof PlanLimit) throw err;
        if (!again) throw new Error(`${q.name}: ${first.message}`);
        if (!(err instanceof BadAnswer)) await this.wait(config.claude.retryWaitMs * 3 ** (attempt - 1));
      }
    }
  }
}

function readReply<T>(r: { stdout: string; stderr: string; code: number | null }): { answer: T; usage?: Record<string, number>; model?: string } {
  const events = r.stdout.split('\n').filter((l) => l.startsWith('{')).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
  const result = events.filter((e) => e.type === 'result').at(-1);
  if (result?.structured_output && !result.is_error) return { answer: result.structured_output, usage: result.usage, model: events.find((e) => e.subtype === 'init')?.model };
  const said = String(result?.result || result?.error || r.stderr || `Claude stopped with code ${r.code} and no answer`).slice(0, 500);
  if (result?.is_error || !result) {
    if (kindOfError(said) === 'limit') throw new PlanLimit(said);
    throw new Error(said);
  }
  throw new BadAnswer(`the answer was not in the agreed shape: ${said.slice(0, 200)}`);
}
