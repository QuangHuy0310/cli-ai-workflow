const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const { convertAttachments, attachmentContext } = require('./attachments');
const { loadJson, saveJsonAtomic } = require('./persistence');
const { profiles, selectProfile, approvalBefore, workflowPrompt, workflowRoleFiles, workflowSkillInstruction, hasBrowserEvidence } = require('./workflow');

const ROOT = __dirname;
const PUBLIC = path.join(ROOT, 'public');
const DATA = process.env.DATA_DIR || path.join(ROOT, '.data');
const RUNS_FILE = path.join(DATA, 'runs.json');
const SESSIONS_FILE = path.join(DATA, 'improvement-sessions.json');
const localConfig = path.join(ROOT, 'config.json');
const configFile = process.env.WORKFLOW_CONFIG_FILE || (fs.existsSync(localConfig) ? localConfig : path.join(ROOT, 'config.example.json'));
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
fs.mkdirSync(DATA, { recursive: true });

const SERVER_RESTART_ERROR = 'Server đã khởi động lại giữa workflow.';
const ACTIVE_SESSION_STATUSES = ['running', 'analyzing', 'planning', 'coding', 'testing'];
const ACTIVE_CYCLE_STATUSES = ACTIVE_SESSION_STATUSES;
const ACTIVE_STEP_STATUSES = ['running', 'queued'];
const SESSION_RESTART_REASON = 'Server đã khởi động lại (Tạm dừng phiên)';
const MAX_PERSISTED_RUNS = 100;
const MAX_PERSISTED_SESSIONS = 50;
const DEFAULT_BODY_LIMIT = 1_000_000;
const RUNS_BODY_LIMIT = 8_000_000;
const WINDOWS_CMD_ARG_LIMIT = 30_000;
const CODEX_COMPLETION_GRACE_MS = 300;
const MAX_LOG_LINE_LENGTH = 4000;
const MAX_SSE_LOG_LENGTH = 1200;
const MAX_STEP_LOGS = 500;
const MAX_EVENTS = 1000;
const VALID_DISCIPLINES = ['fe', 'be', 'mixed'];
const DEFAULT_IMPROVEMENT_SCOPE = ['ui', 'functionality', 'workflow', 'code_quality'];

class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let runs = loadJson(RUNS_FILE, []);
let modifiedRuns = false;
for (const run of runs) {
  if (!ACTIVE_STEP_STATUSES.includes(run.status)) continue;
  const recoveredAt = new Date().toISOString();
  run.status = 'failed';
  run.error = SERVER_RESTART_ERROR;
  run.updatedAt = recoveredAt;
  const step = Array.isArray(run.steps)
    ? run.steps.find(item => ACTIVE_STEP_STATUSES.includes(item.status))
    : null;
  if (step) step.status = 'failed';
  if (!Array.isArray(run.events)) run.events = [];
  run.events.push({ at: recoveredAt, type: 'run.failed', error: run.error });
  modifiedRuns = true;
}
let improvementSessions = (() => {
  if (process.env.TEST_SESSIONS) {
    try { return JSON.parse(process.env.TEST_SESSIONS); }
    catch (err) { console.warn('[server] Invalid TEST_SESSIONS JSON:', err.message); }
  }
  return loadJson(SESSIONS_FILE, []);
})();

function recoverImprovementSessions(sessions) {
  let modified = false;
  for (const session of sessions) {
    if (!session || !ACTIVE_SESSION_STATUSES.includes(session.status)) continue;

    const recoveredAt = new Date().toISOString();
    const cycles = Array.isArray(session.cycles) ? session.cycles : [];
    const byId = session.currentCycleId
      ? cycles.find(c => c && c.id === session.currentCycleId) || null
      : null;
    const latestActiveCycle = [...cycles].reverse().find(c => c && ACTIVE_CYCLE_STATUSES.includes(c.status)) || null;
    const targetCycle = (byId && ACTIVE_CYCLE_STATUSES.includes(byId.status)) ? byId : latestActiveCycle;

    const priorPhase = targetCycle?.status || session.phase || session.status;
    let interruptedStep = null;

    for (const cycle of cycles) {
      if (!cycle || !ACTIVE_CYCLE_STATUSES.includes(cycle.status)) continue;
      const steps = Array.isArray(cycle.steps) ? cycle.steps : [];
      const activeSteps = steps.filter(step => step && ACTIVE_STEP_STATUSES.includes(step.status));
      if (cycle === targetCycle) {
        interruptedStep = activeSteps.find(step => step.status === 'running')
          || activeSteps[activeSteps.length - 1]
          || null;
      }
      for (const step of activeSteps) {
        step.status = 'failed';
        step.finishedAt = recoveredAt;
        step.error = SESSION_RESTART_REASON;
        step.stopReason = SESSION_RESTART_REASON;
      }
      cycle.status = 'failed';
      cycle.finishedAt = recoveredAt;
      cycle.error = SESSION_RESTART_REASON;
      cycle.stopReason = SESSION_RESTART_REASON;
    }

    session.status = 'paused';
    session.stopReason = SESSION_RESTART_REASON;
    session.updatedAt = recoveredAt;
    if (!Array.isArray(session.events)) session.events = [];
    session.events.push({
      at: recoveredAt,
      type: 'session.recovered',
      sessionId: session.id,
      cycleId: targetCycle ? targetCycle.id : null,
      cycleNumber: targetCycle ? targetCycle.cycleNumber : null,
      stepId: interruptedStep ? interruptedStep.id : null,
      stepRole: interruptedStep ? interruptedStep.role : null,
      priorPhase,
      reason: SESSION_RESTART_REASON
    });
    modified = true;
  }
  return modified;
}

// Recover dangling running improvement sessions on server start: pause them cleanly
const modifiedSessions = recoverImprovementSessions(improvementSessions);

const clients = new Map();
const sessionClients = new Map();
const processes = new Map();

function saveRuns() { saveJsonAtomic(RUNS_FILE, runs.slice(0, MAX_PERSISTED_RUNS)); }
function saveSessions() { saveJsonAtomic(SESSIONS_FILE, improvementSessions.slice(0, MAX_PERSISTED_SESSIONS)); }

if (modifiedRuns) saveRuns();
if (modifiedSessions) saveSessions();

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value));
}

function subscribeSse(req, res, clientsMap, id, snapshot) {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
  const set = clientsMap.get(id) || new Set();
  set.add(res);
  clientsMap.set(id, set);
  req.on('close', () => set.delete(res));
}

function appendStepLog(step, text) {
  step.logs ||= [];
  step.logs.push(text.slice(0, MAX_LOG_LINE_LENGTH));
  if (step.logs.length > MAX_STEP_LOGS) {
    step.logs.splice(0, step.logs.length - MAX_STEP_LOGS);
  }
}

function readBody(req, limit = DEFAULT_BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', chunk => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else reject(new AppError(413, 'Request too large'));
    });
    req.on('end', () => {
      if (size > limit) return;
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new AppError(400, 'Invalid JSON')); }
    });
    req.on('error', reject);
  });
}

function emit(run, type, payload = {}) {
  const event = { at: new Date().toISOString(), type, ...payload };
  run.events ||= [];
  run.events.push(event);
  if (run.events.length > MAX_EVENTS) run.events.splice(0, run.events.length - MAX_EVENTS);
  run.updatedAt = event.at;
  if (type !== 'step.log') saveRuns();
  for (const res of clients.get(run.id) || []) res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function emitSession(session, type, payload = {}) {
  const event = { at: new Date().toISOString(), type, ...payload };
  session.events ||= [];
  session.events.push(event);
  if (session.events.length > MAX_EVENTS) session.events.splice(0, session.events.length - MAX_EVENTS);
  session.updatedAt = event.at;
  if (type !== 'step.log') saveSessions();
  for (const res of sessionClients.get(session.id) || []) res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function safeWorkspace(value) {
  const resolved = path.resolve(value || ROOT);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) throw new AppError(400, 'Workspace does not exist');
  return fs.realpathSync.native(resolved);
}

function workspaceKey(workspace) {
  let resolved = path.resolve(workspace);
  try { resolved = fs.realpathSync.native(resolved); }
  catch (err) { if (err.code !== 'ENOENT') console.warn('[server] realpathSync failed:', err.message); }
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

const workspaceBusyMessage = 'Workspace đang có một workflow khác hoạt động hoặc chờ duyệt.';
const CANCELLABLE_RUN_STATES = new Set(['queued', 'running', 'awaiting_approval']);

function workspaceBusy(workspace, exceptId) {
  const key = workspaceKey(workspace);
  const activeRunStates = [...CANCELLABLE_RUN_STATES];
  const occupiesWorkspace = (item, activeStates) => item.id !== exceptId
    && (activeStates.includes(item.status) || processes.has(item.id))
    && workspaceKey(item.workspace) === key;
  return runs.some(run => occupiesWorkspace(run, activeRunStates))
    || improvementSessions.some(session => occupiesWorkspace(session, ACTIVE_SESSION_STATUSES));
}

function commandLooksAvailable(command) {
  if (!command) return false;
  if (path.isAbsolute(command)) return fs.existsSync(command);
  const ext = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  return (process.env.PATH || '').split(path.delimiter).some(dir => ext.some(e => fs.existsSync(path.join(dir, command + e))));
}

function publicAgents() {
  return Object.fromEntries(Object.entries(config.agents).map(([id, a]) => [id, { id, label: a.label || id, command: a.command, available: commandLooksAvailable(a.command) }]));
}

function interpolate(value, ctx) {
  return value.replaceAll('{workspace}', ctx.workspace).replaceAll('{sandbox}', ctx.sandbox).replaceAll('{prompt}', ctx.prompt);
}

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
    child.stdout.on('data', c => out += c.toString());
    child.stderr.on('data', c => err += c.toString());
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err.trim() || `Folder picker exited with code ${code}`)));
  });
}

function rolePrompt(run, role) {
  if (run.profile) {
    const step = run.steps.find(item => item.role === role);
    const independentReview = ['reviewer', 'impactReviewer'].includes(role);
    const prior = run.steps.slice(0, run.steps.indexOf(step))
      .filter(item => item.status === 'completed' && (!independentReview || ['planner', 'coder'].includes(item.role)))
      .map(item => `## ${item.role}\n${item.output}`).join('\n\n');
    return workflowPrompt(run, step, prior) + attachmentContext(run, role);
  }
  const prior = run.steps.filter(s => s.output).map(s => `## ${s.role.toUpperCase()} OUTPUT\n${s.output}`).join('\n\n');
  const common = `You are the ${role} in an automated software workflow.\nWorkspace: ${run.workspace}\nUser request:\n${run.message}\n\n${prior}`;
  if (role === 'planner') return `${common}\n\nInspect the workspace. Produce a concise implementation plan, risks, and explicit acceptance criteria. Do not modify files.${attachmentContext(run, role)}`;
  if (role === 'coder') return `${common}\n\nImplement the request in the workspace. Run focused checks where useful. Finish with a concise summary of changed files and remaining risks.${designSkillInstruction(run.workspace, run.message)}`;
  return `${common}\n\nAct as an independent tester. Inspect the implementation, run relevant tests/checks, and report PASS or FAIL with concrete evidence. Do not modify source files.`;
}

function extractCodexText(line) { try { const e = JSON.parse(line); if (e.type === 'item.completed' && e.item?.type === 'agent_message') return e.item.text || ''; } catch {} return ''; }
function extractAgyText(line) { try { const e = JSON.parse(line); if (e.event === 'result') return e.result?.response || e.result?.error || ''; if (e.event === 'step_update') return e.step_update?.text_delta?.trim() ? e.step_update.text_delta : ''; } catch {} return ''; }

function buildInvocation(adapter, step, prompt, workspace, sandbox) {
  if (step.sessionId && adapter.eventFormat === 'codex-jsonl') return { args: ['exec', 'resume', '--json', '--skip-git-repo-check', '-c', `sandbox_mode="${sandbox}"`, step.sessionId, '-'], stdin: prompt };
  if (step.sessionId && adapter.eventFormat === 'agy-jsonl') return { args: ['-p', prompt, '--conversation', step.sessionId, '--output-format', 'stream-json'], stdin: null };
  const args = (adapter.args || []).map(arg => interpolate(arg, { workspace, prompt, sandbox }));
  if (adapter.eventFormat === 'codex-jsonl' && !args.includes('--skip-git-repo-check')) { const i = args.indexOf('exec'); args.splice(i >= 0 ? i + 1 : 0, 0, '--skip-git-repo-check'); }
  return { args, stdin: adapter.input === 'argument' ? null : prompt };
}

function validateAttachmentInvocation(run, invocation) {
  if (process.platform !== 'win32' || !run.attachments?.length) return;
  const argumentLength = invocation.args.reduce((length, arg) => length + JSON.stringify(arg).length + 1, 0);
  if (argumentLength > WINDOWS_CMD_ARG_LIMIT) {
    throw new AppError(400, 'Nội dung quá dài cho agent truyền prompt qua dòng lệnh Windows. Hãy giảm tài liệu hoặc chọn Codex CLI làm Planner.');
  }
}

function runAgent(context, step, promptOverride = null, sandboxOverride = null, emitter = emit) {
  return new Promise((resolve, reject) => {
    const adapter = config.agents[step.agent];
    if (!adapter) return reject(new Error(`Unknown agent: ${step.agent}`));
    let prompt = promptOverride || rolePrompt(context, step.role);
    if (emitter === emitSession) {
      prompt += '\n\n' + workflowSkillInstruction({ discipline: context.scope.includes('ui') ? 'mixed' : 'be' }, step);
    }
    const sandbox = sandboxOverride || (['coder', 'resolver'].includes(step.role) ? 'workspace-write' : 'read-only');
    const invocation = buildInvocation(adapter, step, prompt, context.workspace, sandbox);
    validateAttachmentInvocation(context, invocation);
    step.status = 'running'; step.startedAt = new Date().toISOString(); step.logs = [];
    const selectedSkill = prompt.match(/- ([^\r\n]*SKILL\.md)/)?.[1];
    if (selectedSkill) emitter(context, 'skill.selected', { stepId: step.id, role: step.role, skill: selectedSkill });
    emitter(context, 'step.started', { stepId: step.id, role: step.role, agent: step.agent, resumed: Boolean(step.sessionId) });
    const child = spawn(adapter.command, invocation.args, { cwd: context.workspace, shell: false, windowsHide: true, env: process.env });
    processes.set(context.id, child);
    let output = '', buffer = '', sawTurnCompleted = false, completionTimer = null;
    let agyResultResponse = '', lastAgentMessage = '';
    const consume = chunk => {
      output += chunk.toString(); buffer += chunk.toString(); const lines = buffer.split(/\r?\n/); buffer = lines.pop();
      for (const line of lines) if (line.trim()) {
        try {
          const event = JSON.parse(line);
          if (adapter.eventFormat === 'codex-jsonl' && event.type === 'thread.started') step.sessionId = event.thread_id;
          if (adapter.eventFormat === 'agy-jsonl') {
            step.sessionId = event.conversation_id || event.init?.conversation_id || event.result?.conversation_id || step.sessionId;
            if (event.event === 'result') agyResultResponse = event.result?.response || event.result?.error || '';
          }
          if (adapter.eventFormat === 'codex-jsonl' && event.type === 'turn.completed' && !sawTurnCompleted) { sawTurnCompleted = true; completionTimer = setTimeout(() => { if (processes.get(context.id) === child) child.kill(); }, CODEX_COMPLETION_GRACE_MS); }
        } catch {}
        const display = adapter.eventFormat === 'codex-jsonl' ? extractCodexText(line) : adapter.eventFormat === 'agy-jsonl' ? extractAgyText(line) : line;
        if (display) lastAgentMessage = display;
        appendStepLog(step, line);
        emitter(context, 'step.log', { stepId: step.id, stream: 'stdout', text: display || line.slice(0, MAX_SSE_LOG_LENGTH) });
      }
    };
    child.stdout.on('data', consume);
    child.stderr.on('data', chunk => {
      const text = chunk.toString();
      appendStepLog(step, text);
      const isPostmanAuthNoise = text.includes('AuthRequiredError') && text.includes('mcp.postman.com');
      if (!isPostmanAuthNoise) emitter(context, 'step.log', { stepId: step.id, stream: 'stderr', text: text.slice(0, MAX_SSE_LOG_LENGTH) });
    });
    child.on('error', reject);
    child.on('close', code => {
      if (completionTimer) clearTimeout(completionTimer); processes.delete(context.id); if (buffer.trim()) consume('\n');
      step.exitCode = code; step.finishedAt = new Date().toISOString();
      step.output = adapter.eventFormat === 'agy-jsonl'
        ? (agyResultResponse || lastAgentMessage || output.trim())
        : (adapter.eventFormat === 'codex-jsonl' ? (lastAgentMessage || output.trim()) : output.trim());
      if (context.status === 'cancelled' || context.status === 'paused') return resolve(step.output);
      if (code === 0 || sawTurnCompleted) { step.status = 'completed'; emitter(context, 'step.completed', { stepId: step.id, output: step.output, sessionId: step.sessionId }); resolve(step.output); }
      else { step.status = 'failed'; emitter(context, 'step.failed', { stepId: step.id, exitCode: code }); reject(new Error(`${step.agent} exited with code ${code}`)); }
    });
    if (invocation.stdin !== null) { child.stdin.write(invocation.stdin); child.stdin.end(); }
  });
}

async function execute(run, startIndex = 0) {
  if (run.status === 'cancelled') return;
  run.status = 'running'; emit(run, 'run.started');
  try {
    if (run.profile) {
      for (let index = startIndex; index < run.steps.length; index++) {
        if (run.status === 'cancelled') return;
        const step = run.steps[index];
        const gate = approvalBefore(run, index);
        if (gate && !step.approved) {
          run.pendingApproval = { gate, stepId: step.id };
          run.status = 'awaiting_approval';
          emit(run, 'run.planned', { pendingApproval: run.pendingApproval });
          return;
        }
        try {
          const output = await runAgent(run, step);
          if (run.status === 'cancelled') return;
          if (step.role === 'tester' && extractFinalVerdict(output) !== 'PASS') {
            throw new Error('Tester chưa xác nhận VERDICT: PASS.');
          }
          if (step.role === 'tester' && run.browserQA && !hasBrowserEvidence(output)) {
            throw new Error('Browser QA chưa xác nhận PASS kèm bằng chứng kiểm thử.');
          }
        } catch (error) {
          if (step.status !== 'failed' && run.status !== 'cancelled') {
            step.status = 'failed';
            emit(run, 'step.failed', { stepId: step.id });
          }
          throw error;
        }
      }
      run.status = 'completed'; emit(run, 'run.completed');
      return;
    }
    const selectedSteps = run.initialMode === 'plan' && startIndex === 0 ? run.steps.slice(0, 1) : run.steps.slice(startIndex);
    for (const step of selectedSteps) { if (run.status === 'cancelled') break; await runAgent(run, step); }
    if (run.status !== 'cancelled') {
      if (run.initialMode === 'plan' && startIndex === 0) { run.status = 'awaiting_approval'; emit(run, 'run.planned'); }
      else { run.status = 'completed'; emit(run, 'run.completed'); }
    }
  } catch (error) { if (run.status !== 'cancelled') { run.status = 'failed'; run.error = error.message; emit(run, 'run.failed', { error: error.message }); } }
}

async function continueChat(run, step, message, mode) {
  if (run.status === 'cancelled') return;
  run.status = 'running'; run.chat ||= []; emit(run, 'run.started');
  const userMessage = { id: randomUUID(), role: 'user', target: step.role, mode, text: message, at: new Date().toISOString() }; run.chat.push(userMessage); emit(run, 'chat.message', { message: userMessage });
  try {
    const startIndex = run.steps.findIndex(item => item.id === step.id);
    const chatSteps = mode === 'discuss' ? [step] : run.steps.slice(startIndex);
    let upstreamOutput = '';
    let previousRole = 'user';
    for (const currentStep of chatSteps) {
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
      upstreamOutput = await runAgent(run, currentStep, prompt + attachmentContext(run, currentStep.role), sandbox);
      if (run.status === 'cancelled') return;
      const reply = { id: randomUUID(), role: 'assistant', target: currentStep.role, agent: currentStep.agent, mode, text: upstreamOutput, at: new Date().toISOString() };
      run.chat.push(reply); emit(run, 'chat.message', { message: reply });
      previousRole = currentStep.role;
    }
    if (mode === 'discuss' && run.initialMode === 'plan') { run.status = 'awaiting_approval'; emit(run, 'run.planned'); }
    else { run.status = 'completed'; emit(run, 'run.completed'); }
  }
  catch (error) { if (run.status !== 'cancelled') { run.status = 'failed'; run.error = error.message; emit(run, 'run.failed', { error: error.message }); } }
}

// ==========================================================================
// CONTINUOUS SELF-IMPROVEMENT LOOP ORCHESTRATION
// ==========================================================================

/**
 * Fixed maximum number of coder retry attempts allowed per improvement cycle,
 * separate from the initial coder attempt.
 * A value of 2 allows 1 initial attempt plus up to 2 retries (up to 3 total coder invocations).
 */
const DEFAULT_MAX_RETRIES_PER_CYCLE = 2;

function extractJsonBlock(text) {
  if (!text) return null;
  const match = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/) || text.match(/(\{[\s\S]*?"hasImprovement"[\s\S]*?\})/);
  if (match) {
    try { return JSON.parse(match[1]); } catch {}
  }
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try { return JSON.parse(trimmed); } catch {}
  }
  return null;
}

function extractFinalVerdict(text) {
  if (!text) return null;
  const verdicts = [...text.matchAll(/^\s*(?:[-*>]\s*)?(?:\*\*)?VERDICT:\s*(PASS|FAIL)\b[^\r\n]*(?:\*\*)?\s*$/gim)];
  if (!verdicts.length) return null;
  return verdicts[verdicts.length - 1][1].toUpperCase();
}

function analyzerPrompt(session) {
  const completed = (session.cycles || [])
    .filter(c => c.status === 'completed' && c.improvement?.title)
    .map(c => `- [Vòng ${c.cycleNumber}] ${c.improvement.title}: ${c.improvement.problem}`)
    .join('\n') || '(Chưa có)';

  return `You are an automated software quality analyzer for the workspace: ${session.workspace}.
Analysis Scope: ${session.scope.join(', ')}.
Completed improvements from previous cycles:
${completed}

TASK:
Inspect the workspace files. Propose ONE specific, high-priority, realistic improvement within the allowed scope that has NOT been done yet.
Do NOT propose subjective restyling, giant rewrites, or dependency updates.
Do NOT modify any files.

OUTPUT FORMAT:
You MUST respond with a single valid JSON block enclosed in \`\`\`json ... \`\`\`:
\`\`\`json
{
  "hasImprovement": true,
  "title": "Short descriptive title of improvement",
  "category": "ui | functionality | workflow | code_quality",
  "problem": "Clear description of issue or missing capability",
  "evidence": "Specific file paths, lines, or behavioral flaws observed",
  "impact": 8,
  "confidence": 9,
  "effort": 3,
  "risk": 2,
  "priority": 36,
  "proposedScope": "Files or components to adjust",
  "acceptanceCriteria": "Concrete testable criteria to verify completion"
}
\`\`\`
If no significant improvements remain within scope, respond with:
\`\`\`json
{
  "hasImprovement": false,
  "reason": "Workspace meets quality standards within the selected scope."
}
\`\`\``;
}

async function runImprovementCycle(session, customAgentRunner = null) {
  const agentRunner = customAgentRunner || session.agentRunner || runAgent;
  if (session.status !== 'running') return;

  session.maxRetriesPerCycle = Number.isInteger(session.maxRetriesPerCycle) && session.maxRetriesPerCycle >= 0
    ? session.maxRetriesPerCycle
    : DEFAULT_MAX_RETRIES_PER_CYCLE;
  const maxRetries = session.maxRetriesPerCycle;

  if (session.completedCycles >= session.maxCycles) {
    session.status = 'completed';
    session.stopReason = `Đã hoàn thành tối đa ${session.maxCycles} vòng lặp.`;
    session.stoppedAt = new Date().toISOString();
    emitSession(session, 'session.completed', { reason: session.stopReason });
    return;
  }

  if (!Array.isArray(session.cycles)) session.cycles = [];
  const maxCycleNumber = session.cycles.reduce(
    (max, item) => (Number.isInteger(item?.cycleNumber) && item.cycleNumber > max ? item.cycleNumber : max),
    0
  );
  const cycleNumber = maxCycleNumber + 1;
  const cycle = {
    id: randomUUID(),
    cycleNumber,
    status: 'analyzing',
    improvement: null,
    plan: '',
    steps: [],
    retryCount: 0,
    testResult: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null
  };
  session.cycles.push(cycle);
  session.currentCycleId = cycle.id;
  session.phase = 'analyzing';
  emitSession(session, 'cycle.started', { cycle });

  try {
    // 1. ANALYZER
    const analyzerAgent = session.settings.agents.analyzer || session.settings.agents.planner;
    const analyzerStep = { id: randomUUID(), role: 'analyzer', agent: analyzerAgent, status: 'queued', output: '', logs: [] };
    cycle.steps.push(analyzerStep);
    emitSession(session, 'step.started', { cycleId: cycle.id, stepId: analyzerStep.id, role: 'analyzer' });

    const analyzerOutput = await agentRunner(session, analyzerStep, analyzerPrompt(session), 'read-only', emitSession);
    if (session.status !== 'running') return;

    let parsed = extractJsonBlock(analyzerOutput);
    if (!parsed) {
      cycle.status = 'blocked';
      session.status = 'blocked';
      session.stopReason = 'Analyzer không trả về đúng định dạng JSON yêu cầu.';
      session.stoppedAt = new Date().toISOString();
      emitSession(session, 'session.failed', { error: session.stopReason });
      return;
    }

    if (!parsed.hasImprovement) {
      session.emptyAnalysisCount = (session.emptyAnalysisCount || 0) + 1;
      cycle.status = 'completed';
      cycle.finishedAt = new Date().toISOString();
      emitSession(session, 'cycle.completed', { cycleId: cycle.id, empty: true });

      if (session.emptyAnalysisCount >= 2) {
        session.status = 'completed';
        session.stopReason = 'Không phát hiện thêm cải tiến có giá trị sau 2 lượt khảo sát liên tiếp.';
        session.stoppedAt = new Date().toISOString();
        emitSession(session, 'session.completed', { reason: session.stopReason });
        return;
      }
      setImmediate(() => runImprovementCycle(session, agentRunner));
      return;
    }

    session.emptyAnalysisCount = 0;
    cycle.improvement = parsed;
    emitSession(session, 'cycle.analysis_completed', { cycleId: cycle.id, improvement: parsed });

    // 2. PLANNER
    if (session.status !== 'running') return;
    cycle.status = 'planning';
    session.phase = 'planning';
    emitSession(session, 'cycle.phase_changed', { cycleId: cycle.id, phase: 'planning' });
    const plannerAgent = session.settings.agents.planner;
    const plannerStep = { id: randomUUID(), role: 'planner', agent: plannerAgent, status: 'queued', output: '', logs: [] };
    cycle.steps.push(plannerStep);

    const plannerPrompt = `You are the Planner in an automated continuous improvement workflow.
Workspace: ${session.workspace}
Selected Improvement: ${cycle.improvement.title}
Category: ${cycle.improvement.category}
Problem: ${cycle.improvement.problem}
Evidence: ${cycle.improvement.evidence}
Proposed Scope: ${cycle.improvement.proposedScope}
Acceptance Criteria: ${cycle.improvement.acceptanceCriteria}

TASK:
Inspect the workspace read-only.
Produce a concise, clear implementation plan and confirm exact files to modify.
Do NOT modify files.
Do NOT install or change dependencies or git state.`;

    const plannerOutput = await agentRunner(session, plannerStep, plannerPrompt, 'read-only', emitSession);
    if (session.status !== 'running') return;
    cycle.plan = plannerOutput;
    emitSession(session, 'cycle.plan_completed', { cycleId: cycle.id, plan: plannerOutput });

    // 3. CODER & TESTER (bounded retry loop capped at maxRetriesPerCycle)
    let isPass = false;
    let testerOutput = '';
    let verdict = null;

    while (true) {
      if (session.status !== 'running') return;
      const isRetry = cycle.retryCount > 0;
      cycle.status = 'coding';
      session.phase = 'coding';
      emitSession(session, 'cycle.phase_changed', {
        cycleId: cycle.id,
        phase: 'coding',
        attempt: cycle.retryCount
      });
      const coderAgent = session.settings.agents.coder;
      const coderStep = {
        id: randomUUID(),
        role: isRetry ? 'coder_retry' : 'coder',
        agent: coderAgent,
        status: 'queued',
        output: '',
        logs: []
      };
      cycle.steps.push(coderStep);

      const coderPrompt = !isRetry
        ? `EXECUTION WORKFLOW IS APPROVED.
You are the Coder for this improvement cycle.
Workspace: ${session.workspace}
Improvement: ${cycle.improvement.title}
Plan:
${cycle.plan}
Acceptance Criteria:
${cycle.improvement.acceptanceCriteria}

GUARDRAILS:
- Implement ONLY the changes needed for this improvement.
- Do NOT run git commit, checkout, clean, or reset.
- Do NOT add or remove dependencies in package.json.
- Do NOT edit secrets, .env files, or credentials.
- Run focused checks to verify your implementation.
Finish with a concise summary of changed files.`
        : `EXECUTION WORKFLOW IS APPROVED.
You are the Coder fixing issues reported by the Tester.
Workspace: ${session.workspace}
Improvement: ${cycle.improvement.title}
Acceptance Criteria:
${cycle.improvement.acceptanceCriteria}
Tester Feedback:
${testerOutput}

TASK:
Fix the reported defects to satisfy the acceptance criteria. Do not expand scope.`;

      const coderOutput = await agentRunner(session, coderStep, coderPrompt, 'workspace-write', emitSession);
      if (session.status !== 'running') return;

      // 4. TESTER
      cycle.status = 'testing';
      session.phase = 'testing';
      emitSession(session, 'cycle.phase_changed', {
        cycleId: cycle.id,
        phase: 'testing',
        attempt: cycle.retryCount
      });
      const testerAgent = session.settings.agents.tester;
      const testerStep = {
        id: randomUUID(),
        role: isRetry ? 'tester_retry' : 'tester',
        agent: testerAgent,
        status: 'queued',
        output: '',
        logs: []
      };
      cycle.steps.push(testerStep);

      const testerPrompt = `You are an independent Tester for this improvement cycle.
Workspace: ${session.workspace}
Improvement: ${cycle.improvement.title}
Acceptance Criteria:
${cycle.improvement.acceptanceCriteria}
Coder Output:
${coderOutput}

TASK:
Independently inspect the workspace and changes made by the Coder.
Run relevant verification checks or tests to confirm acceptance criteria.
Provide concrete evidence of your checks.
You MUST conclude your response with an explicit verdict line:
VERDICT: PASS
or
VERDICT: FAIL - <concise reason>
Do NOT modify source files.`;

      testerOutput = await agentRunner(session, testerStep, testerPrompt, 'read-only', emitSession);
      if (session.status !== 'running') return;

      // Parse verdict once
      verdict = extractFinalVerdict(testerOutput);
      isPass = verdict === 'PASS';

      if (isPass) {
        break;
      }

      // Check if retry capacity remains before scheduling the next coder step
      if (cycle.retryCount >= maxRetries) {
        const now = new Date().toISOString();
        cycle.status = 'blocked';
        cycle.finishedAt = now;
        cycle.testResult = {
          pass: false,
          verdict: verdict || null,
          evidence: (testerOutput || '').slice(0, 1500)
        };

        session.status = 'blocked';
        session.stoppedAt = now;
        const reasonDetail = verdict === 'FAIL'
          ? 'Tester đánh giá FAIL.'
          : 'Tester không đưa ra kết luận PASS/FAIL hợp lệ.';
        session.stopReason = `Đã đạt giới hạn tối đa ${maxRetries} lần thử lại coder. ${reasonDetail}`;
        cycle.stopReason = session.stopReason;
        emitSession(session, 'session.blocked', {
          reason: session.stopReason,
          error: session.stopReason,
          cycleId: cycle.id,
          verdict: verdict || null
        });
        return;
      }

      cycle.retryCount++;
      emitSession(session, 'cycle.retrying', {
        cycleId: cycle.id,
        attempt: cycle.retryCount,
        verdict,
        feedback: (testerOutput || '').slice(-1500)
      });
    }

    if (isPass) {
      cycle.testResult = { pass: true, verdict: 'PASS', evidence: (testerOutput || '').slice(0, 1500) };
      cycle.status = 'completed';
      cycle.finishedAt = new Date().toISOString();
      session.completedCycles++;
      emitSession(session, 'cycle.completed', { cycleId: cycle.id, cycle });

      if (session.completedCycles >= session.maxCycles) {
        session.status = 'completed';
        session.stopReason = `Đã hoàn thành tối đa ${session.maxCycles} vòng lặp.`;
        session.stoppedAt = new Date().toISOString();
        emitSession(session, 'session.completed', { reason: session.stopReason });
      } else {
        setImmediate(() => runImprovementCycle(session, agentRunner));
      }
    }
  } catch (err) {
    if (session.status !== 'cancelled' && session.status !== 'paused') {
      cycle.status = 'failed';
      cycle.error = err.message;
      session.status = 'failed';
      session.error = err.message;
      session.stoppedAt = new Date().toISOString();
      emitSession(session, 'session.failed', { error: err.message });
    }
  }
}

// ==========================================================================
// HTTP SERVER & API ROUTES
// ==========================================================================

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && url.pathname === '/api/health') {
      return sendJson(res, 200, { status: 'ok', uptime: process.uptime() });
    }

    if (req.method === 'GET' && url.pathname === '/api/bootstrap') {
      return sendJson(res, 200, { agents: publicAgents(), runs, improvementSessions, workflowProfiles: profiles, defaultWorkspace: ROOT });
    }

    if (req.method === 'POST' && url.pathname === '/api/select-directory') {
      const selected = await selectWindowsDirectory();
      return sendJson(res, 200, { path: selected || null, cancelled: !selected });
    }

    // --- WORKFLOW RUNS ENDPOINTS ---
    if (req.method === 'POST' && url.pathname === '/api/runs') {
      const body = await readBody(req, RUNS_BODY_LIMIT);
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message && !body.attachments?.length) return sendJson(res, 400, { error: 'Nhập yêu cầu hoặc đính kèm tài liệu.' });
      const workspace = safeWorkspace(body.workspace);
      const profile = body.profile == null ? null : selectProfile(body.profile, body.risk);
      const roles = profile ? [...profiles[profile]] : ['planner', 'coder', 'tester'];
      if (profile && body.browserQA === true && !roles.includes('auditor')) {
        roles.splice(roles.indexOf('tester'), 0, 'auditor');
      }
      for (const role of roles) if (!Object.hasOwn(config.agents, body.agents?.[role])) return sendJson(res, 400, { error: `Choose an agent for ${role}` });
      const initialMode = body.initialMode === 'plan' ? 'plan' : 'execute';
      const attachments = await convertAttachments(body.attachments);
      const request = message || 'Đọc tài liệu đính kèm và lập kế hoạch triển khai.';
      const now = new Date().toISOString(), run = { id: randomUUID(), title: (message || attachments[0].name).slice(0, 80), message: request, attachments, workspace, initialMode, status: 'queued', createdAt: now, updatedAt: now, events: [], chat: [], steps: roles.map(role => ({ id: randomUUID(), role, agent: body.agents[role], status: 'queued', output: '', logs: [], sessionId: null })) };
      const planner = run.steps[0];
      if (profile) {
        run.profile = profile;
        run.discipline = VALID_DISCIPLINES.includes(body.discipline) ? body.discipline : 'mixed';
        run.browserQA = body.browserQA === true;
        for (const step of run.steps) workflowRoleFiles(run, step);
      }
      validateAttachmentInvocation(run, buildInvocation(config.agents[planner.agent], planner, rolePrompt(run, 'planner'), workspace, 'read-only'));
      if (workspaceBusy(workspace)) return sendJson(res, 409, { error: workspaceBusyMessage });
      runs.unshift(run); saveRuns(); sendJson(res, 201, run); setImmediate(() => execute(run)); return;
    }

    const approval = url.pathname.match(/^\/api\/runs\/([^/]+)\/approve$/);
    if (req.method === 'POST' && approval) {
      const run = runs.find(item => item.id === approval[1]);
      if (!run) return sendJson(res, 404, { error: 'Run not found' });
      const body = await readBody(req);
      const pending = run.pendingApproval;
      if (run.status !== 'awaiting_approval' || !pending || body.stepId !== pending.stepId) {
        return sendJson(res, 409, { error: 'Bước này không còn chờ duyệt.' });
      }
      if (workspaceBusy(run.workspace, run.id)) return sendJson(res, 409, { error: workspaceBusyMessage });
      const index = run.steps.findIndex(step => step.id === pending.stepId);
      run.steps[index].approved = true;
      run.pendingApproval = null;
      run.status = 'queued';
      saveRuns();
      sendJson(res, 202, run);
      setImmediate(() => execute(run, index));
      return;
    }

    const chat = url.pathname.match(/^\/api\/runs\/([^/]+)\/chat$/);
    if (req.method === 'POST' && chat) {
      const run = runs.find(r => r.id === chat[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' });
      if (run.profile) return sendJson(res, 409, { error: 'Dùng nút duyệt bước để tiếp tục workflow theo profile.' });
      const body = await readBody(req); const step = run.steps.find(s => s.role === body.role);
      if (!step) return sendJson(res, 400, { error: 'Invalid role' }); if (!body.message?.trim()) return sendJson(res, 400, { error: 'Message is required' });
      const mode = body.mode === 'execute' ? 'execute' : 'discuss';
      if (!step.sessionId) return sendJson(res, 409, { error: 'Role này chưa có session để tiếp tục. Hãy chạy step đó trước.' });
      if (['queued', 'running'].includes(run.status) || processes.has(run.id)) return sendJson(res, 409, { error: 'Workflow is already running' });
      if (workspaceBusy(run.workspace, run.id)) return sendJson(res, 409, { error: workspaceBusyMessage });
      run.status = 'queued';
      sendJson(res, 202, run); setImmediate(() => continueChat(run, step, body.message.trim(), mode)); return;
    }

    const cancel = url.pathname.match(/^\/api\/runs\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && cancel) {
      const run = runs.find(r => r.id === cancel[1]);
      if (!run) return sendJson(res, 404, { error: 'Run not found' });
      if (!CANCELLABLE_RUN_STATES.has(run.status)) {
        return sendJson(res, 409, { error: 'Workflow cannot be cancelled from current status' });
      }
      run.status = 'cancelled';
      run.pendingApproval = null;
      processes.get(run.id)?.kill();
      emit(run, 'run.cancelled');
      return sendJson(res, 200, run);
    }

    const retry = url.pathname.match(/^\/api\/runs\/([^/]+)\/steps\/([^/]+)\/retry$/);
    if (req.method === 'POST' && retry) {
      const run = runs.find(r => r.id === retry[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' });
      if (processes.has(run.id)) return sendJson(res, 409, { error: 'Workflow is already running' });
      const startIndex = run.steps.findIndex(s => s.id === retry[2]);
      if (run.status !== 'failed' || startIndex < 0 || run.steps[startIndex].status !== 'failed') return sendJson(res, 409, { error: 'Only a failed step can be retried' });
      if (workspaceBusy(run.workspace, run.id)) return sendJson(res, 409, { error: workspaceBusyMessage });
      for (const [offset, step] of run.steps.slice(startIndex).entries()) {
        step.status = 'queued'; step.output = ''; step.logs = [];
        if (run.profile && offset > 0) { delete step.approved; step.sessionId = null; }
      }
      run.status = 'queued'; delete run.error; emit(run, 'run.retrying', { stepId: retry[2] }); sendJson(res, 202, run); setImmediate(() => execute(run, startIndex)); return;
    }

    const stream = url.pathname.match(/^\/api\/runs\/([^/]+)\/events$/);
    if (req.method === 'GET' && stream) {
      const run = runs.find(r => r.id === stream[1]); if (!run) return sendJson(res, 404, { error: 'Run not found' });
      subscribeSse(req, res, clients, run.id, { type: 'snapshot', run });
      return;
    }

    // --- CONTINUOUS IMPROVEMENT SESSIONS ENDPOINTS ---
    if (req.method === 'GET' && url.pathname === '/api/improvement-sessions') {
      return sendJson(res, 200, { sessions: improvementSessions });
    }

    if (req.method === 'POST' && url.pathname === '/api/improvement-sessions') {
      const body = await readBody(req);
      const workspace = safeWorkspace(body.workspace);

      if (workspaceBusy(workspace)) return sendJson(res, 409, { error: workspaceBusyMessage });

      const agents = body.agents || {};
      for (const role of ['planner', 'coder', 'tester']) {
        if (!config.agents[agents[role]]) return sendJson(res, 400, { error: `Cần chọn agent hợp lệ cho ${role}` });
      }

      const now = new Date().toISOString();
      const maxCycles = Math.min(Math.max(parseInt(body.maxCycles, 10) || 5, 1), 10);
      const maxRetriesPerCycle = Number.isInteger(body.maxRetriesPerCycle) && body.maxRetriesPerCycle >= 0
        ? body.maxRetriesPerCycle
        : (Number.isInteger(parseInt(body.maxRetriesPerCycle, 10)) && parseInt(body.maxRetriesPerCycle, 10) >= 0
            ? parseInt(body.maxRetriesPerCycle, 10)
            : DEFAULT_MAX_RETRIES_PER_CYCLE);
      const scope = Array.isArray(body.scope) && body.scope.length ? body.scope : [...DEFAULT_IMPROVEMENT_SCOPE];

      const session = {
        id: randomUUID(),
        workspace,
        status: 'running',
        phase: 'analyzing',
        scope,
        maxCycles,
        maxRetriesPerCycle,
        completedCycles: 0,
        emptyAnalysisCount: 0,
        createdAt: now,
        updatedAt: now,
        stoppedAt: null,
        stopReason: null,
        currentCycleId: null,
        cycles: [],
        settings: {
          agents: {
            analyzer: agents.analyzer || agents.planner,
            planner: agents.planner,
            coder: agents.coder,
            tester: agents.tester
          }
        },
        events: [],
        error: null
      };

      improvementSessions.unshift(session);
      saveSessions();
      sendJson(res, 201, session);
      setImmediate(() => runImprovementCycle(session));
      return;
    }

    const impSessionDetail = url.pathname.match(/^\/api\/improvement-sessions\/([^/]+)$/);
    if (req.method === 'GET' && impSessionDetail) {
      const session = improvementSessions.find(s => s.id === impSessionDetail[1]);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      return sendJson(res, 200, session);
    }

    const impSessionStream = url.pathname.match(/^\/api\/improvement-sessions\/([^/]+)\/events$/);
    if (req.method === 'GET' && impSessionStream) {
      const session = improvementSessions.find(s => s.id === impSessionStream[1]);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      subscribeSse(req, res, sessionClients, session.id, { type: 'snapshot', session });
      return;
    }

    const impSessionPause = url.pathname.match(/^\/api\/improvement-sessions\/([^/]+)\/pause$/);
    if (req.method === 'POST' && impSessionPause) {
      const session = improvementSessions.find(s => s.id === impSessionPause[1]);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      if (session.status !== 'running') {
        return sendJson(res, 409, { error: 'Session is not running' });
      }
      session.status = 'paused';
      session.stopReason = 'Người dùng tạm dừng phiên.';
      processes.get(session.id)?.kill();
      emitSession(session, 'session.paused');
      return sendJson(res, 200, session);
    }

    const impSessionResume = url.pathname.match(/^\/api\/improvement-sessions\/([^/]+)\/resume$/);
    if (req.method === 'POST' && impSessionResume) {
      const session = improvementSessions.find(s => s.id === impSessionResume[1]);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      if (session.status !== 'paused') return sendJson(res, 409, { error: 'Session is not paused' });
      const stopping = processes.get(session.id);
      if (stopping) await new Promise(resolve => stopping.once('close', resolve));
      if (session.status !== 'paused') return sendJson(res, 409, { error: 'Session is not paused' });

      if (workspaceBusy(session.workspace, session.id)) return sendJson(res, 409, { error: workspaceBusyMessage });

      session.status = 'running';
      session.stopReason = null;
      emitSession(session, 'session.resumed');
      setImmediate(() => runImprovementCycle(session));
      return sendJson(res, 200, session);
    }

    const impSessionCancel = url.pathname.match(/^\/api\/improvement-sessions\/([^/]+)\/cancel$/);
    if (req.method === 'POST' && impSessionCancel) {
      const session = improvementSessions.find(s => s.id === impSessionCancel[1]);
      if (!session) return sendJson(res, 404, { error: 'Session not found' });
      if (session.status !== 'running' && session.status !== 'paused') {
        return sendJson(res, 409, { error: 'Session cannot be cancelled from current status' });
      }
      session.status = 'cancelled';
      session.stopReason = 'Người dùng đã dừng phiên.';
      session.stoppedAt = new Date().toISOString();
      processes.get(session.id)?.kill();
      emitSession(session, 'session.cancelled');
      return sendJson(res, 200, session);
    }

    // Static Assets
    if (req.method === 'GET') {
      const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.resolve(PUBLIC, relative);
      const publicRoot = PUBLIC.endsWith(path.sep) ? PUBLIC : PUBLIC + path.sep;
      if (!file.startsWith(publicRoot) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return sendJson(res, 404, { error: 'Not found' });
      const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (error) {
    if (error instanceof AppError) return sendJson(res, error.status, { error: error.message });
    if (error instanceof TypeError || error instanceof SyntaxError || error instanceof ReferenceError) {
      console.error('[http] Unexpected error:', error);
      return sendJson(res, 500, { error: 'Internal server error' });
    }
    sendJson(res, 400, { error: error.message });
  }
});

const PORT = process.env.PORT || config.port || 4317;
if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => console.log(`Agent Workflow Studio: http://127.0.0.1:${PORT}`));
  const shutdown = () => {
    for (const child of processes.values()) child.kill();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = {
  server,
  runs,
  DEFAULT_MAX_RETRIES_PER_CYCLE,
  extractJsonBlock,
  extractFinalVerdict,
  runAgent,
  runImprovementCycle,
  emitSession,
  improvementSessions
};
