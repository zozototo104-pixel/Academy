/** Local-only diagnostic: does a clean Codex app-server expose independent threads?
 * No model turns, remote provider calls, Academy records, credentials or writes.
 * Run: node scripts/experiments/campus-codex-protocol-lab.mjs
 * Use --initialize-only to test only the protocol handshake. This is NOT a live agent test.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const root = await mkdtemp(join(tmpdir(), 'academy-codex-protocol-'));
const home = join(root, 'home');
const codexHome = join(root, 'codex-home');
const cwd = join(root, 'work');
await Promise.all([home, codexHome, cwd].map(d => mkdir(d, { mode: 0o700 })));
await writeFile(join(codexHome, 'config.toml'), `model = "academy-synthetic"
model_provider = "academy_lab"
approval_policy = "never"
sandbox_mode = "read-only"
web_search = "disabled"
[model_providers.academy_lab]
name = "Academy local protocol lab"
base_url = "http://127.0.0.1:9/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`, { mode: 0o600 });
// Deliberate allowlist. Do not inherit API keys, personal auth, config or sessions.
const proc = spawn('codex', ['app-server', '--listen', 'stdio://'], {
  cwd, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home, CODEX_HOME: codexHome, TMPDIR: tmpdir() },
  stdio: ['pipe', 'pipe', 'pipe'],
});
const closed = new Promise(resolve => proc.once('close', resolve));
const pending = new Map();
let sequence = 0;
const failPending = error => {
  for (const reject of pending.values()) reject(error);
  pending.clear();
};
proc.on('error', failPending);
proc.on('exit', () => failPending(new Error('app-server exited before the reply')));
proc.stderr.resume(); // Never expose server logs or auth/config paths.
const lines = createInterface({ input: proc.stdout });
const responses = new Map();
lines.on('line', line => {
  let message;
  try { message = JSON.parse(line); } catch { return; }
  if (typeof message.id !== 'number' || !responses.has(message.id)) return;
  const { resolve, reject } = responses.get(message.id);
  responses.delete(message.id);
  if (message.error) reject(new Error(String(message.error.message ?? 'protocol error')));
  else resolve(message.result);
});
function send(message) { proc.stdin.write(`${JSON.stringify(message)}\n`); }
function rpc(method, params) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const rejected = err => { clearTimeout(timer); pending.delete(id); responses.delete(id); reject(err); };
    const timer = setTimeout(() => rejected(new Error(`${method} timed out`)), 12000);
    pending.set(id, rejected);
    responses.set(id, { resolve: result => { clearTimeout(timer); pending.delete(id); resolve(result); }, reject: rejected });
    send({ id, method, params });
  });
}
try {
  const init = await rpc('initialize', { clientInfo: { name: 'academy-agent-lab', title: 'Academy synthetic protocol test', version: '0.1.0' } });
  assert.ok(init.userAgent, 'server did not confirm initialization');
  send({ method: 'initialized', params: {} });
  console.log('PASS: actual Codex app-server initialization (no model call)');
  if (!process.argv.includes('--initialize-only')) {
    const ids = [];
    for (let i = 0; i < 2; i++) {
      const result = await rpc('thread/start', { model: 'academy-synthetic', modelProvider: 'academy_lab', cwd, approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, serviceName: 'academy-agent-lab' });
      assert.ok(result.thread?.id);
      assert.equal(result.thread.ephemeral, true);
      assert.equal(result.thread.modelProvider, 'academy_lab');
      ids.push(result.thread.id);
    }
    assert.notEqual(...ids, 'independent threads must not share an ID');
    console.log('PASS: two distinct ephemeral threads (no model call, no account data)');
  }
} catch (error) {
  console.error('BLOCKED:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  lines.close();
  proc.stdin.end();
  proc.kill();
  let timer;
  await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, 3000); })]);
  clearTimeout(timer);
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL');
  await closed;
  await rm(root, { recursive: true, force: true });
}
