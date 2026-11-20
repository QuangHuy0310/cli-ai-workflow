const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, '.data');
const RUNS_FILE = path.join(DATA, 'runs.json');
const config = JSON.parse(fs.readFileSync(fs.existsSync(path.join(ROOT, 'config.json')) ? path.join(ROOT, 'config.json') : path.join(ROOT, 'config.example.json'), 'utf8'));
fs.mkdirSync(DATA, { recursive: true });

let runs = loadJson(RUNS_FILE, []);
const clients = new Map();
const processes = new Map();

function loadJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function saveRuns() { fs.writeFileSync(RUNS_FILE, JSON.stringify(runs.slice(0, 100), null, 2)); }
function sendJson(res, status, value) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(value)); }
function readBody(req) { return new Promise((resolve, reject) => { let body = ''; req.on('data', c => { body += c; if (body.length > 1_000_000) reject(new Error('Request too large')); }); req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('Invalid JSON')); } }); req.on('error', reject); }); }
function emit(run, type, payload = {}) { const event = { at: new Date().toISOString(), type, ...payload }; run.events.push(event); run.updatedAt = event.at; saveRuns(); for (const res of clients.get(run.id) || []) res.write(`data: ${JSON.stringify(event)}\n\n`); }
function safeWorkspace(value) { const resolved = path.resolve(value || ROOT); if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new Error('Workspace does not exist'); return resolved; }
function commandLooksAvailable(command) { if (!command) return false; if (path.isAbsolute(command)) return fs.existsSync(command); const ext = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']; return (process.env.PATH || '').split(path.delimiter).some(dir => ext.some(e => fs.existsSync(path.join(dir, command + e)))); }
function publicAgents() { return Object.fromEntries(Object.entries(config.agents).map(([id, a]) => [id, { id, label: a.label || id, command: a.command, available: commandLooksAvailable(a.command) }])); }
function interpolate(value, ctx) { return value.replaceAll('{workspace}', ctx.workspace).replaceAll('{sandbox}', ctx.sandbox).replaceAll('{prompt}', ctx.prompt); }

function findWorkspaceDesignSkills(workspace) {
  const roots = ['.agents/skills', '.codex/skills', '.claude/skills'].map(relative => path.join(workspace, relative));
  const matches = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/(design|ui|ux|frontend|landing|figma|site)/i.test(entry.name)) continue;
      const skillFile = path.join(root, entry.name, 'SKILL.md');
      if (fs.existsSync(skillFile)) matches.push(skillFile);
    }
  }
  return matches;
}

function designSkillInstruction(workspace, request) {
  const hasVisibleInterface = /(giao diện|website|landing|frontend|ui\b|ux\b|figma|dashboard|trang web|responsive|game|trò chơi|caro|ứng dụng|\bapp\b|màn hình|screen|component|mobile|web app|portal|form|menu|navigation)/i.test(request);
  if (!hasVisibleInterface) return '';
  const localSkills = findWorkspaceDesignSkills(workspace);
  if (localSkills.length) return `\n\nDESIGN SKILL ROUTING: This workspace already contains design skills. Select the most relevant one for the request and read its SKILL.md completely before designing or editing UI. Candidates:\n${localSkills.map(file => `- ${file}`).join('\n')}`;
  const globalRoot = path.join(process.env.CODEX_HOME || path.join(process.env.USERPROFILE || '', '.codex'), 'skills');
  const selected = /figma/i.test(request) ? path.join(globalRoot, 'figma-designer', 'SKILL.md') : path.join(globalRoot, 'landing-page-design', 'SKILL.md');
  return `\n\nDESIGN SKILL ROUTING: No workspace-local design skill was found. Use the most relevant installed fallback skill for this task. Read this file completely before designing or editing UI, then follow it faithfully:\n- ${selected}`;
}

function selectWindowsDirectory() {
  return new Promise((resolve, reject) => {
    const script = ['Add-Type -AssemblyName System.Windows.Forms', '$d = New-Object System.Windows.Forms.FolderBrowserDialog', "$d.Description = 'Chọn workspace cho workflow'", '$d.ShowNewFolderButton = $true', "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Write-Output $d.SelectedPath }"].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-Command', script], { windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', c => out += c.toString()); child.stderr.on('data', c => err += c.toString()); child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `Folder picker exited with code ${code}`)));
  });
}

function rolePrompt(run, role) {
  const prior = run.steps.filter(s => s.output).map(s => `## ${s.role.toUpperCase()} OUTPUT\n${s.output}`).join('\n\n');
  const common = `You are the ${role} in an automated software workflow.\nWorkspace: ${run.workspace}\nUser request:\n${run.message}\n\n${prior}`;
  if (role === 'planner') return `${common}\n\nInspect the workspace. Produce a concise implementation plan, risks, and explicit acceptance criteria. Do not modify files.`;
  if (role === 'coder') return `${common}\n\nImplement the request in the workspace. Run focused checks where useful. Finish with a concise summary of changed files and remaining risks.${designSkillInstruction(run.workspace, run.message)}`;
  return `${common}\n\nAct as an independent tester. Inspect the implementation, run relevant tests/checks, and report PASS or FAIL with concrete evidence. Do not modify source files.`;
}
function extractCodexText(line) { try { const e = JSON.parse(line); if (e.type === 'item.completed' && e.item?.type === 'agent_message') return e.item.text || ''; } catch {} return ''; }
function extractAgyText(line) { try { const e = JSON.parse(line); if (e.event === 'step_update') return e.step_update?.text_delta || ''; if (e.event === 'result') return e.result?.response || e.result?.error || ''; } catch {} return ''; }
function recoverStoredSessions() {
  for (const run of runs) for (const step of run.steps || []) {
    if (step.sessionId) continue;
    for (const line of step.logs || []) try {
      const event = JSON.parse(line);
      step.sessionId = event.thread_id || event.conversation_id || event.init?.conversation_id || event.result?.conversation_id || step.sessionId;
    } catch {}
  }
}
recoverStoredSessions();

function buildInvocation(adapter, step, prompt, workspace, sandbox) {
  if (step.sessionId && adapter.eventFormat === 'codex-jsonl') return { args: ['exec', 'resume', '--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, step.sessionId, '-'], stdin: prompt };
  if (step.sessionId && adapter.eventFormat === 'agy-jsonl') return { args: ['-p', prompt, '--conversation', step.sessionId, '--output-format', 'stream-json'], stdin: null };
  const args = (adapter.args || []).map(arg => interpolate(arg, { workspace, prompt, sandbox }));
  if (adapter.eventFormat === 'codex-jsonl' && !args.includes('--skip-git-repo-check')) { const i = args.indexOf('exec'); args.splice(i >= 0 ? i + 1 : 0, 0, '--skip-git-repo-check'); }
  return { args, stdin: adapter.input === 'argument' ? null : prompt };
}

function runAgent(run, step, promptOverride = null, sandboxOverride = null) {
  return new Promise((resolve, reject) => {
    const adapter = config.agents[step.agent];
    if (!adapter) return reject(new Error(`Unknown agent: ${step.agent}`));
    const prompt = promptOverride || rolePrompt(run, step.role);
    const sandbox = sandboxOverride || (step.role === 'coder' ? 'workspace-write' : 'read-only');
    const invocation = buildInvocation(adapter, step, prompt, run.workspace, sandbox);
    step.status = 'running'; step.startedAt = new Date().toISOString(); step.logs = [];
    const selectedSkill = prompt.match(/- ([^\r\n]*SKILL\.md)/)?.[1];
    if (selectedSkill) emit(run, 'skill.selected', { stepId: step.id, role: step.role, skill: selectedSkill });
    emit(run, 'step.started', { stepId: step.id, role: step.role, agent: step.agent, resumed: Boolean(step.sessionId) });
    const child = spawn(adapter.command, invocation.args, { cwd: run.workspace, shell: false, windowsHide: true, env: process.env });
    processes.set(run.id, child);
    let output = '', buffer = '', sawTurnCompleted = false, completionTimer = null;
    const consume = chunk => {
      output += chunk.toString(); buffer += chunk.toString(); const lines = buffer.split(/\r?\n/); buffer = lines.pop();
      for (const line of lines) if (line.trim()) {
        try {
          const event = JSON.parse(line);
          if (adapter.eventFormat === 'codex-jsonl' && event.type === 'thread.started') step.sessionId = event.thread_id;
          if (adapter.eventFormat === 'agy-jsonl') step.sessionId = event.conversation_id || event.init?.conversation_id || event.result?.conversation_id || step.sessionId;
          if (adapter.eventFormat === 'codex-jsonl' && event.type === 'turn.completed' && !sawTurnCompleted) { sawTurnCompleted = true; completionTimer = setTimeout(() => { if (processes.get(run.id) === child) child.kill(); }, 300); }
        } catch {}
        const display = adapter.eventFormat === 'codex-jsonl' ? extractCodexText(line) : adapter.eventFormat === 'agy-jsonl' ? extractAgyText(line) : line;
        step.logs.push(line.slice(0, 4000)); emit(run, 'step.log', { stepId: step.id, stream: 'stdout', text: display || line.slice(0, 1200) });
      }
    };
    child.stdout.on('data', consume);
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      step.logs.push(text.slice(0, 4000));
      const isPostmanAuthNoise = text.includes('AuthRequiredError') && text.includes('mcp.postman.com');
      if (!isPostmanAuthNoise) emit(run, 'step.log', { stepId: step.id, stream: 'stderr', text: text.slice(0, 1200) });
    });
    child.on('error', reject);
    child.on('close', code => {
      if (completionTimer) clearTimeout(completionTimer); processes.delete(run.id); if (buffer.trim()) consume('\n');
      step.exitCode = code; step.finishedAt = new Date().toISOString();
      const extractor = adapter.eventFormat === 'agy-jsonl' ? extractAgyText : extractCodexText;
      const messages = step.logs.map(extractor).filter(Boolean);
      step.output = ['codex-jsonl', 'agy-jsonl'].includes(adapter.eventFormat) ? (messages.at(-1) || output.trim()) : output.trim();
      if (run.status === 'cancelled') return resolve(step.output);
      if (code === 0 || sawTurnCompleted) { step.status = 'completed'; emit(run, 'step.completed', { stepId: step.id, output: step.output, sessionId: step.sessionId }); resolve(step.output); }
      else { step.status = 'failed'; emit(run, 'step.failed', { stepId: step.id, exitCode: code }); reject(new Error(`${step.agent} exited with code ${code}`)); }
    });
    if (invocation.stdin !== null) { child.stdin.write(invocation.stdin); child.stdin.end(); }
  });
}

async function execute(run, startIndex = 0) {
  run.status = 'running'; emit(run, 'run.started');
  try {
    const selectedSteps = run.initialMode === 'plan' && startIndex === 0 ? run.steps.slice(0, 1) : run.steps.slice(startIndex);
    for (const step of selectedSteps) { if (run.status === 'cancelled') break; await runAgent(run, step); }
    if (run.status !== 'cancelled') {
      if (run.initialMode === 'plan' && startIndex === 0) { run.status = 'awaiting_approval'; emit(run, 'run.planned'); }
      else { run.status = 'completed'; emit(run, 'run.completed'); }
    }
  } catch (error) { if (run.status !== 'cancelled') { run.status = 'failed'; run.error = error.message; emit(run, 'run.failed', { error: error.message }); } }
}
async function continueChat(run, step, message, mode) {
  run.status = 'running'; run.chat ||= []; emit(run, 'run.started');
  const userMessage = { id: randomUUID(), role: 'user', target: step.role, mode, text: message, at: new Date().toISOString() }; run.chat.push(userMessage); emit(run, 'chat.message', { message: userMessage });
  try {
    const startIndex = run.steps.findIndex(item => item.id === step.id);
    let upstreamOutput = '';
    let previousRole = 'user';
    for (const currentStep of run.steps.slice(startIndex)) {
      const discussionInstruction = `DISCUSSION-ONLY MODE. Do not edit, create, move, or delete files. Do not run commands that change state. Contribute as the ${currentStep.role}: analyze the request and the upstream response, identify questions, tradeoffs, risks, and recommendations for user approval.`;
      const executionInstruction = currentStep.role === 'planner'
        ? 'EXECUTION WORKFLOW IS APPROVED. Act as planner: inspect the workspace read-only, finalize the concrete plan and acceptance criteria, then hand it to the coder. Do not edit files.'
        : currentStep.role === 'coder'
          ? 'EXECUTION WORKFLOW IS APPROVED. Act as coder: implement the approved plan in the workspace, run focused checks, and hand concrete results to the tester.'
          : 'EXECUTION WORKFLOW IS APPROVED. Act as tester: independently inspect the implementation, run relevant checks, and report PASS or FAIL with evidence. Do not modify source files.';
      const skillRouting = currentStep.role === 'coder' ? designSkillInstruction(run.workspace, `${run.message}\n${message}`) : '';
      const prompt = `${mode === 'discuss' ? discussionInstruction : executionInstruction}\n\nUser message:\n${message}${upstreamOutput ? `\n\nUpstream handoff from ${previousRole}:\n${upstreamOutput}` : ''}${skillRouting}`;
      if (currentStep.id !== step.id) emit(run, 'workflow.handoff', { from: previousRole, to: currentStep.role, stepId: currentStep.id });
      const sandbox = mode === 'execute' && currentStep.role === 'coder' ? 'workspace-write' : 'read-only';
      upstreamOutput = await runAgent(run, currentStep, prompt, sandbox);
      const reply = { id: randomUUID(), role: 'assistant', target: currentStep.role, agent: currentStep.agent, mode, text: upstreamOutput, at: new Date().toISOString() };
      run.chat.push(reply); emit(run, 'chat.message', { message: reply });
      previousRole = currentStep.role;
    }
    run.status = 'completed'; emit(run, 'run.completed');
  }
  catch (error) { run.status = 'failed'; run.error = error.message; emit(run, 'run.failed', { error: error.message }); }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/bootstrap') return sendJson(res, 200, { agents: publicAgents(), runs });
    if (req.method === 'POST' && url.pathname === '/api/select-directory') { const selected = await selectWindowsDirectory(); return sendJson(res, 200, { path: selected || null, cancelled: !selected }); }
    if (req.method === 'POST' && url.pathname === '/api/runs') {
      const body = await readBody(req); if (!body.message?.trim()) return sendJson(res, 400, { error: 'Message is required' });
      const workspace = safeWorkspace(body.workspace), roles = ['planner', 'coder', 'tester']; for (const role of roles) if (!config.agents[body.agents?.[role]]) return sendJson(res, 400, { error: `Choose an agent for ${role}` });
      const initialMode = body.initialMode === 'plan' ? 'plan' : 'execute';
      const now = new Date().toISOString(), run = { id: randomUUID(), title: body.message.trim().slice(0, 80), message: body.message.trim(), workspace, initialMode, status: 'queued', createdAt: now, updatedAt: now, events: [], chat: [], steps: roles.map(role => ({ id: randomUUID(), role, agent: body.agents[role], status: 'queued', output: '', logs: [], sessionId: null })) };
      runs.unshift(run); saveRuns(); sendJson(res, 201, run); setImmediate(() => execute(run)); return;
    }
    const chat = url.pathname.match(/^\/api\/runs\/([^/]+)\/chat$/);
    if (req.method === 'POST' && chat) { const run = runs.find(r => r.id === chat[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' }); if (processes.has(run.id)) return sendJson(res, 409, { error: 'Workflow is already running' }); const body = await readBody(req); const step = run.steps.find(s => s.role === body.role); if (!step) return sendJson(res, 400, { error: 'Invalid role' }); if (!body.message?.trim()) return sendJson(res, 400, { error: 'Message is required' }); const mode = body.mode === 'execute' ? 'execute' : 'discuss'; if (!step.sessionId) return sendJson(res, 409, { error: 'Role này chưa có session để tiếp tục. Hãy chạy step đó trước.' }); sendJson(res, 202, run); setImmediate(() => continueChat(run, step, body.message.trim(), mode)); return; }
    const cancel = url.pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancel) { const run = runs.find(r => r.id === cancel[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' }); run.status = 'cancelled'; processes.get(run.id)?.kill(); emit(run, 'run.cancelled'); return sendJson(res, 200, run); }
    const retry = url.pathname.match(/^\/api\/runs\/([^/]+)\/steps\/([^/]+)\/retry$/);
    if (req.method === 'POST' && retry) { const run = runs.find(r => r.id === retry[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' }); if (processes.has(run.id)) return sendJson(res, 409, { error: 'Workflow is already running' }); const startIndex = run.steps.findIndex(s => s.id === retry[2]); if (startIndex < 0 || run.steps[startIndex].status !== 'failed') return sendJson(res, 409, { error: 'Only a failed step can be retried' }); for (const step of run.steps.slice(startIndex)) { step.status = 'queued'; step.output = ''; step.logs = []; } run.status = 'queued'; delete run.error; emit(run, 'run.retrying', { stepId: retry[2] }); sendJson(res, 202, run); setImmediate(() => execute(run, startIndex)); return; }
    const stream = url.pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (req.method === 'GET' && stream) { const run = runs.find(r => r.id === stream[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' }); res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(`data: ${JSON.stringify({ type: 'snapshot', run })}\n\n`); const set = clients.get(run.id) || new Set(); set.add(res); clients.set(run.id, set); req.on('close', () => set.delete(res)); return; }
    if (req.method === 'GET') { const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1), file = path.resolve(PUBLIC, relative); if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return sendJson(res, 404, { error: 'Not found' }); const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }; res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' }); fs.createReadStream(file).pipe(res); return; }
    sendJson(res, 404, { error: 'Not found' });
  } catch (error) { sendJson(res, 400, { error: error.message }); }
});
server.listen(config.port || 4317, '127.0.0.1', () => console.log(`Agent Workflow Studio: http://127.0.0.1:${config.port || 4317}`));
