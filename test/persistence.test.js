const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { loadJson, saveJsonAtomic } = require('../persistence');

function createMockLogger() {
  const errors = [];
  const warns = [];
  const logs = [];
  return {
    errors,
    warns,
    logs,
    error: (msg, err) => errors.push({ msg, err }),
    warn: (msg, err) => warns.push({ msg, err }),
    log: (msg) => logs.push(msg)
  };
}

test('Successful atomic saving and valid JSON output', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'test-runs.json');
    const data = [{ id: 'run-1', status: 'completed', steps: [1, 2, 3] }];

    const success = saveJsonAtomic(target, data);
    assert.equal(success, true);

    const raw = fs.readFileSync(target, 'utf8');
    assert.deepEqual(JSON.parse(raw), data);
    // Formatted with indent
    assert.ok(raw.includes('  "id": "run-1"'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Temporary file is created in destination directory', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'nested', 'target.json');
    let capturedTempPath = null;

    const proxyFs = {
      ...fs,
      writeFileSync(p, content, enc) {
        capturedTempPath = p;
        return fs.writeFileSync(p, content, enc);
      }
    };

    const success = saveJsonAtomic(target, { a: 1 }, { fs: proxyFs });
    assert.equal(success, true);
    assert.ok(capturedTempPath, 'temporary file path must be captured');
    assert.equal(path.dirname(capturedTempPath), path.dirname(target));
    assert.notEqual(path.basename(capturedTempPath), path.basename(target));
    assert.ok(path.basename(capturedTempPath).startsWith('.target.json.tmp-'));
    assert.equal(fs.existsSync(capturedTempPath), false, 'temporary file should be renamed away');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Simulate write failure: prior destination remains valid, error logged, temp cleaned', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'data.json');
    const initialData = { original: 'value', count: 10 };
    fs.writeFileSync(target, JSON.stringify(initialData, null, 2), 'utf8');

    const logger = createMockLogger();
    let writtenTempPath = null;

    const mockFs = {
      ...fs,
      writeFileSync(p, content, enc) {
        writtenTempPath = p;
        // Partially write then throw
        fs.writeFileSync(p, 'partial garbage', enc);
        throw new Error('Simulated disk full (ENOSPC)');
      }
    };

    const success = saveJsonAtomic(target, { updated: 'new' }, { fs: mockFs, logger });
    assert.equal(success, false);
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].msg.includes('Failed to write temporary file'));
    assert.ok(logger.errors[0].msg.includes('ENOSPC'));

    // Original destination file remains completely valid and untouched
    const current = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.deepEqual(current, initialData);

    // Temp file cleaned up
    assert.ok(writtenTempPath);
    assert.equal(fs.existsSync(writtenTempPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Simulate rename failure: prior destination remains valid, error logged, temp cleaned', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'data.json');
    const initialData = { stable: true };
    fs.writeFileSync(target, JSON.stringify(initialData, null, 2), 'utf8');

    const logger = createMockLogger();
    let tempPathUsed = null;

    const mockFs = {
      ...fs,
      writeFileSync(p, content, enc) {
        tempPathUsed = p;
        return fs.writeFileSync(p, content, enc);
      },
      renameSync(from, to) {
        throw new Error('Simulated rename permission denied (EPERM)');
      }
    };

    const success = saveJsonAtomic(target, { stable: false }, { fs: mockFs, logger });
    assert.equal(success, false);
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].msg.includes('Failed to atomically rename'));
    assert.ok(logger.errors[0].msg.includes('EPERM'));

    // Prior destination remains untouched
    const current = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.deepEqual(current, initialData);

    // Temporary file was cleaned up
    assert.ok(tempPathUsed);
    assert.equal(fs.existsSync(tempPathUsed), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Simulate rename and cleanup failure: both errors are observable through logger', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'data.json');
    const logger = createMockLogger();

    const mockFs = {
      ...fs,
      renameSync() {
        throw new Error('Simulated rename error');
      },
      unlinkSync() {
        throw new Error('Simulated cleanup lock error');
      }
    };

    const success = saveJsonAtomic(target, { foo: 'bar' }, { fs: mockFs, logger });
    assert.equal(success, false);
    assert.equal(logger.errors.length, 2);
    assert.ok(logger.errors[0].msg.includes('Failed to atomically rename'));
    assert.ok(logger.errors[1].msg.includes('Failed to clean up temporary file'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Leftover temporary files from prior crashes do not interfere with subsequent atomic saves', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'runs.json');
    const initialData = [{ id: 'run-existing', status: 'completed' }];
    fs.writeFileSync(target, JSON.stringify(initialData), 'utf8');

    // Simulate an abandoned leftover temp file from a previous aborted crash
    const leftoverTemp = path.join(tmpDir, '.runs.json.tmp-old-crashed-pid');
    fs.writeFileSync(leftoverTemp, 'broken partial write', 'utf8');

    const newData = [{ id: 'run-new', status: 'running' }];
    const success = saveJsonAtomic(target, newData);
    assert.equal(success, true);

    const saved = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.deepEqual(saved, newData);
    // Prior destination replaced cleanly
    assert.equal(fs.existsSync(target), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Missing file returns fallback without corruption diagnostic or quarantine', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const nonExistent = path.join(tmpDir, 'does-not-exist.json');
    const logger = createMockLogger();
    const fallback = [{ defaultRun: true }];

    const result = loadJson(nonExistent, fallback, { logger });
    assert.deepEqual(result, fallback);
    assert.equal(logger.errors.length, 0);
    assert.equal(logger.warns.length, 0);

    const dirContents = fs.readdirSync(tmpDir);
    assert.equal(dirContents.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Malformed startup JSON is quarantined unchanged, fallback returned, and diagnostic emitted', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'corrupt-runs.json');
    const malformedContent = '{"invalid": true, "truncated": ';
    fs.writeFileSync(target, malformedContent, 'utf8');

    const logger = createMockLogger();
    const fallback = [];

    const result = loadJson(target, fallback, { logger });
    assert.deepEqual(result, fallback);

    // Diagnostic emitted
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].msg.includes('Failed to parse JSON'));
    assert.equal(logger.warns.length, 1);
    assert.ok(logger.warns[0].msg.includes('Quarantined corrupted file'));

    // Target file was quarantined (no longer at original path)
    assert.equal(fs.existsSync(target), false);

    // Quarantined file exists in destination directory with timestamped pattern
    const files = fs.readdirSync(tmpDir);
    const quarantinedFile = files.find(f => f.includes('.corrupt-'));
    assert.ok(quarantinedFile, 'Must have a quarantined file matching .corrupt-*');
    assert.ok(quarantinedFile.startsWith('corrupt-runs.json.corrupt-'));

    // Corrupted content is preserved unchanged
    const quarantinedPath = path.join(tmpDir, quarantinedFile);
    const preservedContent = fs.readFileSync(quarantinedPath, 'utf8');
    assert.equal(preservedContent, malformedContent);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Non-array payload triggers quarantine and diagnostic when validate option is specified', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'not-array.json');
    fs.writeFileSync(target, '{"not": "an array"}', 'utf8');

    const logger = createMockLogger();
    const fallback = [];

    const result = loadJson(target, fallback, { logger, validate: Array.isArray });
    assert.deepEqual(result, fallback);
    assert.equal(logger.errors.length, 1);
    assert.ok(logger.errors[0].msg.includes('validation check'));
    assert.equal(logger.warns.length, 1);
    assert.ok(logger.warns[0].msg.includes('Quarantined corrupted file'));

    assert.equal(fs.existsSync(target), false);
    const files = fs.readdirSync(tmpDir);
    assert.ok(files.some(f => f.startsWith('not-array.json.corrupt-')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Quarantine failure when malformed file cannot be renamed is logged through logger', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-test-'));
  try {
    const target = path.join(tmpDir, 'corrupt.json');
    fs.writeFileSync(target, '{ not valid json', 'utf8');

    const logger = createMockLogger();
    const mockFs = {
      ...fs,
      renameSync() {
        throw new Error('EPERM: cannot rename to quarantine');
      },
      copyFileSync() {
        throw new Error('EPERM: cannot copy to quarantine');
      }
    };

    const result = loadJson(target, ['fallback'], { fs: mockFs, logger });
    assert.deepEqual(result, ['fallback']);
    assert.equal(logger.errors.length, 2);
    assert.ok(logger.errors[0].msg.includes('Failed to parse JSON'));
    assert.ok(logger.errors[1].msg.includes('Failed to quarantine corrupted file'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Read error other than ENOENT logs error and returns fallback', () => {
  const logger = createMockLogger();
  const mockFs = {
    readFileSync() {
      const err = new Error('EACCES: permission denied');
      err.code = 'EACCES';
      throw err;
    }
  };

  const result = loadJson('/path/to/forbidden.json', { fallback: true }, { fs: mockFs, logger });
  assert.deepEqual(result, { fallback: true });
  assert.equal(logger.errors.length, 1);
  assert.ok(logger.errors[0].msg.includes('Failed to read file'));
});

test('End-to-end server startup with malformed persisted files quarantines files and starts cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-server-test-'));
  const TEST_PORT = 5059;
  let child = null;
  try {
    const corruptRuns = path.join(tmpDir, 'runs.json');
    const corruptSessions = path.join(tmpDir, 'improvement-sessions.json');
    fs.writeFileSync(corruptRuns, '{ truncated runs json', 'utf8');
    fs.writeFileSync(corruptSessions, '[ { truncated sessions', 'utf8');

    let stderrOutput = '';

    child = spawn('node', ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    child.stderr.on('data', d => { stderrOutput += d.toString(); });

    await new Promise((resolve, reject) => {
      let errData = '';
      const timer = setTimeout(() => reject(new Error('Server start timed out: ' + stderrOutput)), 5000);
      child.stdout.on('data', data => {
        if (data.toString().includes('Agent Workflow Studio:')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', d => { errData += d.toString(); });
      child.on('error', err => { clearTimeout(timer); reject(err); });
      child.on('exit', code => { clearTimeout(timer); reject(new Error(`Server exited with code ${code}: ${errData}`)); });
    });

    // Verify diagnostics emitted on stderr
    assert.ok(stderrOutput.includes('Failed to parse JSON'));
    assert.ok(stderrOutput.includes('Quarantined corrupted file'));

    // Verify both malformed files quarantined
    const files = fs.readdirSync(tmpDir);
    assert.ok(files.some(f => f.startsWith('runs.json.corrupt-')));
    assert.ok(files.some(f => f.startsWith('improvement-sessions.json.corrupt-')));
    assert.equal(fs.existsSync(corruptRuns), false);
    assert.equal(fs.existsSync(corruptSessions), false);

    // Verify server endpoint responds with fallback empty arrays
    const bootRes = await new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${TEST_PORT}/api/bootstrap`, res => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      });
      req.on('error', reject);
    });

    assert.equal(bootRes.status, 200);
    assert.deepEqual(bootRes.body.runs, []);
    assert.deepEqual(bootRes.body.improvementSessions, []);
  } finally {
    if (child) {
      try { child.kill('SIGTERM'); } catch {}
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Startup recovery persists interrupted runs, leaves awaiting/terminal runs untouched, and is idempotent across restarts', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-recovery-test-'));
  const TEST_PORT = 5060;
  const RESTART_ERROR = 'Server đã khởi động lại giữa workflow.';
  const runsFile = path.join(tmpDir, 'runs.json');

  const seededRuns = [
    {
      id: 'run-queued',
      title: 'Queued workflow',
      status: 'queued',
      workspace: tmpDir,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      steps: [
        { id: 'q-step-1', role: 'planner', agent: 'codex', status: 'queued', output: '', logs: [] },
        { id: 'q-step-2', role: 'coder', agent: 'codex', status: 'queued', output: '', logs: [] }
      ]
    },
    {
      id: 'run-running',
      title: 'Running workflow',
      status: 'running',
      workspace: tmpDir,
      createdAt: '2026-01-01T00:01:00.000Z',
      updatedAt: '2026-01-01T00:01:00.000Z',
      events: [{ at: '2026-01-01T00:01:00.000Z', type: 'run.started' }],
      steps: [
        { id: 'r-step-1', role: 'planner', agent: 'codex', status: 'completed', output: 'Plan ready', logs: [] },
        { id: 'r-step-2', role: 'coder', agent: 'codex', status: 'running', output: '', logs: [] },
        { id: 'r-step-3', role: 'tester', agent: 'codex', status: 'queued', output: '', logs: [] }
      ]
    },
    {
      id: 'run-awaiting',
      title: 'Awaiting approval workflow',
      status: 'awaiting_approval',
      workspace: tmpDir,
      pendingApproval: { gate: 'before_coder', stepId: 'a-step-2' },
      createdAt: '2026-01-01T00:02:00.000Z',
      updatedAt: '2026-01-01T00:02:30.000Z',
      events: [{ at: '2026-01-01T00:02:30.000Z', type: 'run.planned' }],
      steps: [
        { id: 'a-step-1', role: 'planner', agent: 'codex', status: 'completed', output: 'Plan', logs: [] },
        { id: 'a-step-2', role: 'coder', agent: 'codex', status: 'queued', output: '', logs: [] }
      ]
    },
    {
      id: 'run-completed',
      title: 'Completed workflow',
      status: 'completed',
      workspace: tmpDir,
      createdAt: '2026-01-01T00:03:00.000Z',
      updatedAt: '2026-01-01T00:03:45.000Z',
      events: [{ at: '2026-01-01T00:03:45.000Z', type: 'run.completed' }],
      steps: [
        { id: 'c-step-1', role: 'planner', agent: 'codex', status: 'completed', output: 'Done', logs: [] }
      ]
    },
    {
      id: 'run-failed',
      title: 'Previously failed workflow',
      status: 'failed',
      error: 'Previous error',
      workspace: tmpDir,
      createdAt: '2026-01-01T00:04:00.000Z',
      updatedAt: '2026-01-01T00:04:10.000Z',
      events: [{ at: '2026-01-01T00:04:10.000Z', type: 'run.failed', error: 'Previous error' }],
      steps: [
        { id: 'f-step-1', role: 'planner', agent: 'codex', status: 'failed', output: '', logs: [] }
      ]
    },
    {
      id: 'run-cancelled',
      title: 'Cancelled workflow',
      status: 'cancelled',
      workspace: tmpDir,
      createdAt: '2026-01-01T00:05:00.000Z',
      updatedAt: '2026-01-01T00:05:05.000Z',
      events: [{ at: '2026-01-01T00:05:05.000Z', type: 'run.cancelled' }],
      steps: [
        { id: 'x-step-1', role: 'planner', agent: 'codex', status: 'queued', output: '', logs: [] }
      ]
    }
  ];

  const expectedUntouched = {
    'run-awaiting': structuredClone(seededRuns[2]),
    'run-completed': structuredClone(seededRuns[3]),
    'run-failed': structuredClone(seededRuns[4]),
    'run-cancelled': structuredClone(seededRuns[5])
  };

  async function startServer() {
    const proc = spawn('node', ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: tmpDir },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    await new Promise((resolve, reject) => {
      let errData = '';
      const timer = setTimeout(() => reject(new Error('Server start timed out: ' + errData)), 5000);
      proc.stdout.on('data', data => {
        if (data.toString().includes('Agent Workflow Studio:')) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.stderr.on('data', d => { errData += d.toString(); });
      proc.on('error', err => { clearTimeout(timer); reject(err); });
      proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Server exited with code ${code}: ${errData}`)); });
    });
    return proc;
  }

  async function stopServer(proc) {
    if (!proc || proc.exitCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
      try { proc.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
    });
  }

  async function fetchBootstrap() {
    return new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${TEST_PORT}/api/bootstrap`, res => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      });
      req.on('error', reject);
    });
  }

  let child = null;
  try {
    fs.writeFileSync(runsFile, JSON.stringify(seededRuns, null, 2), 'utf8');

    // First startup: recovers queued and running runs and persists to runs.json
    child = await startServer();
    const boot1 = await fetchBootstrap();
    assert.equal(boot1.status, 200);

    const persisted1 = JSON.parse(fs.readFileSync(runsFile, 'utf8'));
    assert.deepEqual(boot1.body.runs, persisted1);

    const byId1 = Object.fromEntries(persisted1.map(r => [r.id, r]));

    // Queued run recovered with initialized events array and first active step failed
    const recoveredQueued = byId1['run-queued'];
    assert.equal(recoveredQueued.status, 'failed');
    assert.equal(recoveredQueued.error, RESTART_ERROR);
    assert.notEqual(recoveredQueued.updatedAt, '2026-01-01T00:00:00.000Z');
    assert.ok(!Number.isNaN(Date.parse(recoveredQueued.updatedAt)));
    assert.deepEqual(recoveredQueued.steps.map(s => s.status), ['failed', 'queued']);
    assert.deepEqual(recoveredQueued.events, [
      { at: recoveredQueued.updatedAt, type: 'run.failed', error: RESTART_ERROR }
    ]);

    // Running run recovered with one appended run.failed event and only active step failed
    const recoveredRunning = byId1['run-running'];
    assert.equal(recoveredRunning.status, 'failed');
    assert.equal(recoveredRunning.error, RESTART_ERROR);
    assert.notEqual(recoveredRunning.updatedAt, '2026-01-01T00:01:00.000Z');
    assert.ok(!Number.isNaN(Date.parse(recoveredRunning.updatedAt)));
    assert.deepEqual(recoveredRunning.steps.map(s => s.status), ['completed', 'failed', 'queued']);
    assert.deepEqual(recoveredRunning.events, [
      { at: '2026-01-01T00:01:00.000Z', type: 'run.started' },
      { at: recoveredRunning.updatedAt, type: 'run.failed', error: RESTART_ERROR }
    ]);

    // Protected and terminal runs remain deeply unchanged
    for (const [id, expected] of Object.entries(expectedUntouched)) {
      assert.deepEqual(byId1[id], expected);
    }

    // Stop and restart against the same DATA_DIR to verify idempotency
    await stopServer(child);
    child = null;

    child = await startServer();
    const boot2 = await fetchBootstrap();
    assert.equal(boot2.status, 200);

    const persisted2 = JSON.parse(fs.readFileSync(runsFile, 'utf8'));
    assert.deepEqual(persisted2, persisted1);
    assert.deepEqual(boot2.body.runs, persisted1);
  } finally {
    await stopServer(child);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Startup recovery finalizes interrupted improvement sessions across all active phases, is idempotent, and resumes with next unique cycle number', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'persistence-imp-recovery-test-'));
  const TEST_PORT = 5061;
  const RESTART_REASON = 'Server đã khởi động lại (Tạm dừng phiên)';
  const ACTIVE_PHASES = new Set(['running', 'analyzing', 'planning', 'coding', 'testing']);
  const sessionsFile = path.join(tmpDir, 'improvement-sessions.json');
  const configFile = path.join(tmpDir, 'config.json');

  // Stub agent that stays alive briefly so the resumed cycle remains observable without auto-looping
  const stubAgent = {
    command: process.execPath,
    input: 'stdin',
    args: ['-e', "process.stdin.resume(); setTimeout(() => process.exit(0), 10000);"]
  };
  fs.writeFileSync(configFile, JSON.stringify({
    agents: { antigravity: stubAgent, codex: stubAgent }
  }), 'utf8');

  const baseAgents = {
    analyzer: 'antigravity',
    planner: 'antigravity',
    coder: 'codex',
    tester: 'codex'
  };

  const makeSession = (overrides) => ({
    workspace: tmpDir,
    scope: ['code_quality'],
    maxCycles: 5,
    maxRetriesPerCycle: 2,
    completedCycles: 0,
    emptyAnalysisCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    stoppedAt: null,
    stopReason: null,
    settings: { agents: baseAgents },
    error: null,
    ...overrides
  });

  const seededSessions = [
    // 1. Interrupted in analyzing (running step, missing events array)
    makeSession({
      id: 'imp-analyzing',
      status: 'running',
      phase: 'analyzing',
      currentCycleId: 'cyc-analyzing-1',
      cycles: [
        {
          id: 'cyc-analyzing-1',
          cycleNumber: 1,
          status: 'analyzing',
          improvement: null,
          plan: '',
          steps: [
            { id: 'step-an-1', role: 'analyzer', agent: 'antigravity', status: 'running', output: '', logs: [], startedAt: '2026-01-01T00:00:05.000Z' }
          ],
          retryCount: 0,
          testResult: null,
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: null,
          error: null
        }
      ]
    }),
    // 2. Interrupted in planning (queued step, missing currentCycleId -> fallback to latest active cycle)
    makeSession({
      id: 'imp-planning',
      status: 'planning',
      phase: 'planning',
      completedCycles: 1,
      currentCycleId: null,
      events: [{ at: '2026-01-01T00:01:00.000Z', type: 'cycle.started' }],
      cycles: [
        {
          id: 'cyc-planning-done-1',
          cycleNumber: 1,
          status: 'completed',
          improvement: { title: 'Done 1', problem: 'Fixed' },
          plan: 'Plan 1',
          steps: [
            { id: 'step-pl-done-1', role: 'analyzer', agent: 'antigravity', status: 'completed', output: '{}', logs: [], finishedAt: '2026-01-01T00:00:30.000Z' }
          ],
          retryCount: 0,
          testResult: { pass: true, verdict: 'PASS', evidence: 'ok' },
          startedAt: '2026-01-01T00:00:00.000Z',
          finishedAt: '2026-01-01T00:00:50.000Z',
          error: null
        },
        {
          id: 'cyc-planning-2',
          cycleNumber: 2,
          status: 'planning',
          improvement: { title: 'Imp 2', problem: 'Issue 2' },
          plan: '',
          steps: [
            { id: 'step-pl-an-2', role: 'analyzer', agent: 'antigravity', status: 'completed', output: '{}', logs: [], finishedAt: '2026-01-01T00:01:10.000Z' },
            { id: 'step-pl-2', role: 'planner', agent: 'antigravity', status: 'queued', output: '', logs: [] }
          ],
          retryCount: 0,
          testResult: null,
          startedAt: '2026-01-01T00:01:00.000Z',
          finishedAt: null,
          error: null
        }
      ]
    }),
    // 3. Interrupted in coding (non-contiguous cycleNumber 5 to verify max(cycleNumber) + 1 = 6 on resume)
    makeSession({
      id: 'imp-coding',
      status: 'running',
      phase: 'coding',
      completedCycles: 1,
      currentCycleId: 'cyc-coding-5',
      events: [{ at: '2026-01-01T00:02:00.000Z', type: 'cycle.phase_changed', cycleId: 'cyc-coding-5', phase: 'coding' }],
      cycles: [
        {
          id: 'cyc-coding-done-1',
          cycleNumber: 1,
          status: 'completed',
          improvement: { title: 'Prior done', problem: 'Fixed' },
          plan: 'Done plan',
          steps: [
            { id: 'step-co-done-1', role: 'tester', agent: 'codex', status: 'completed', output: 'VERDICT: PASS', logs: [], finishedAt: '2026-01-01T00:01:50.000Z' }
          ],
          retryCount: 0,
          testResult: { pass: true, verdict: 'PASS', evidence: 'ok' },
          startedAt: '2026-01-01T00:01:00.000Z',
          finishedAt: '2026-01-01T00:01:55.000Z',
          error: null
        },
        {
          id: 'cyc-coding-5',
          cycleNumber: 5,
          status: 'coding',
          improvement: { title: 'Fix restart recovery', problem: 'Abandoned cycle stayed active' },
          plan: 'Implement recovery',
          steps: [
            { id: 'step-co-an-5', role: 'analyzer', agent: 'antigravity', status: 'completed', output: '{}', logs: [], finishedAt: '2026-01-01T00:02:10.000Z' },
            { id: 'step-co-pl-5', role: 'planner', agent: 'antigravity', status: 'completed', output: 'plan', logs: [], finishedAt: '2026-01-01T00:02:20.000Z' },
            { id: 'step-co-5', role: 'coder', agent: 'codex', status: 'running', output: '', logs: [], startedAt: '2026-01-01T00:02:25.000Z' }
          ],
          retryCount: 0,
          testResult: null,
          startedAt: '2026-01-01T00:02:00.000Z',
          finishedAt: null,
          error: null
        }
      ]
    }),
    // 4. Interrupted in testing (with an older stale-active cycle too, verifying no active cycles remain)
    makeSession({
      id: 'imp-testing',
      status: 'testing',
      phase: 'testing',
      completedCycles: 0,
      currentCycleId: 'cyc-testing-2',
      events: [{ at: '2026-01-01T00:03:00.000Z', type: 'cycle.phase_changed', cycleId: 'cyc-testing-2', phase: 'testing' }],
      cycles: [
        {
          id: 'cyc-testing-stale-1',
          cycleNumber: 1,
          status: 'coding',
          improvement: { title: 'Stale cycle', problem: 'Left active' },
          plan: 'Old plan',
          steps: [
            { id: 'step-te-stale-1', role: 'coder', agent: 'codex', status: 'queued', output: '', logs: [] }
          ],
          retryCount: 0,
          testResult: null,
          startedAt: '2026-01-01T00:02:00.000Z',
          finishedAt: null,
          error: null
        },
        {
          id: 'cyc-testing-2',
          cycleNumber: 2,
          status: 'testing',
          improvement: { title: 'Verify tests', problem: 'Interrupted in testing' },
          plan: 'Test plan',
          steps: [
            { id: 'step-te-an-2', role: 'analyzer', agent: 'antigravity', status: 'completed', output: '{}', logs: [], finishedAt: '2026-01-01T00:03:05.000Z' },
            { id: 'step-te-pl-2', role: 'planner', agent: 'antigravity', status: 'completed', output: 'plan', logs: [], finishedAt: '2026-01-01T00:03:10.000Z' },
            { id: 'step-te-co-2', role: 'coder', agent: 'codex', status: 'completed', output: 'done', logs: [], finishedAt: '2026-01-01T00:03:15.000Z' },
            { id: 'step-te-2', role: 'tester', agent: 'codex', status: 'running', output: '', logs: [], startedAt: '2026-01-01T00:03:20.000Z' }
          ],
          retryCount: 0,
          testResult: null,
          startedAt: '2026-01-01T00:03:00.000Z',
          finishedAt: null,
          error: null
        }
      ]
    }),
    // 5. Already terminal session -> must stay completely untouched
    makeSession({
      id: 'imp-completed',
      status: 'completed',
      phase: 'testing',
      completedCycles: 1,
      maxCycles: 1,
      updatedAt: '2026-01-01T00:04:00.000Z',
      stoppedAt: '2026-01-01T00:04:00.000Z',
      stopReason: 'Đã hoàn thành tối đa 1 vòng lặp.',
      currentCycleId: 'cyc-done-1',
      events: [{ at: '2026-01-01T00:04:00.000Z', type: 'session.completed' }],
      cycles: [
        {
          id: 'cyc-done-1',
          cycleNumber: 1,
          status: 'completed',
          improvement: { title: 'Done', problem: 'Solved' },
          plan: 'Done',
          steps: [{ id: 'step-done-1', role: 'tester', agent: 'codex', status: 'completed', output: 'VERDICT: PASS', logs: [], finishedAt: '2026-01-01T00:04:00.000Z' }],
          retryCount: 0,
          testResult: { pass: true, verdict: 'PASS', evidence: 'ok' },
          startedAt: '2026-01-01T00:03:30.000Z',
          finishedAt: '2026-01-01T00:04:00.000Z',
          error: null
        }
      ]
    })
  ];

  const expectedCompletedSession = structuredClone(seededSessions[4]);

  async function startServer() {
    const proc = spawn('node', ['server.js'], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: tmpDir, WORKFLOW_CONFIG_FILE: configFile },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });
    await new Promise((resolve, reject) => {
      let errData = '';
      const timer = setTimeout(() => reject(new Error('Server start timed out: ' + errData)), 5000);
      proc.stdout.on('data', data => {
        if (data.toString().includes('Agent Workflow Studio:')) {
          clearTimeout(timer);
          resolve();
        }
      });
      proc.stderr.on('data', d => { errData += d.toString(); });
      proc.on('error', err => { clearTimeout(timer); reject(err); });
      proc.on('exit', code => { clearTimeout(timer); reject(new Error(`Server exited with code ${code}: ${errData}`)); });
    });
    return proc;
  }

  async function stopServer(proc) {
    if (!proc || proc.exitCode !== null) return;
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 3000);
      proc.once('exit', () => { clearTimeout(timer); resolve(); });
      try { proc.kill('SIGTERM'); } catch { clearTimeout(timer); resolve(); }
    });
  }

  async function requestJson(method, urlPath, payload = null) {
    return new Promise((resolve, reject) => {
      const bodyStr = payload ? JSON.stringify(payload) : '';
      const req = http.request({
        hostname: '127.0.0.1',
        port: TEST_PORT,
        path: urlPath,
        method,
        headers: payload
          ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bodyStr) }
          : {}
      }, res => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
      });
      req.on('error', reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }

  let child = null;
  try {
    fs.writeFileSync(sessionsFile, JSON.stringify(seededSessions, null, 2), 'utf8');

    // 1. First startup recovers all 4 interrupted phases and persists atomically
    child = await startServer();
    const boot1 = await requestJson('GET', '/api/bootstrap');
    assert.equal(boot1.status, 200);

    const raw1 = fs.readFileSync(sessionsFile, 'utf8');
    const persisted1 = JSON.parse(raw1);
    assert.deepEqual(boot1.body.improvementSessions, persisted1);

    const byId1 = Object.fromEntries(persisted1.map(s => [s.id, s]));

    const phaseCases = [
      { id: 'imp-analyzing', phase: 'analyzing', cycleId: 'cyc-analyzing-1', cycleNumber: 1, stepId: 'step-an-1', stepRole: 'analyzer', completedCycles: 0 },
      { id: 'imp-planning', phase: 'planning', cycleId: 'cyc-planning-2', cycleNumber: 2, stepId: 'step-pl-2', stepRole: 'planner', completedCycles: 1 },
      { id: 'imp-coding', phase: 'coding', cycleId: 'cyc-coding-5', cycleNumber: 5, stepId: 'step-co-5', stepRole: 'coder', completedCycles: 1 },
      { id: 'imp-testing', phase: 'testing', cycleId: 'cyc-testing-2', cycleNumber: 2, stepId: 'step-te-2', stepRole: 'tester', completedCycles: 0 }
    ];

    for (const tc of phaseCases) {
      const recovered = byId1[tc.id];
      assert.equal(recovered.status, 'paused', `${tc.id} must be paused and resumable`);
      assert.equal(recovered.stopReason, RESTART_REASON);
      assert.equal(recovered.completedCycles, tc.completedCycles);
      assert.notEqual(recovered.updatedAt, '2026-01-01T00:00:00.000Z');
      assert.ok(!Number.isNaN(Date.parse(recovered.updatedAt)));

      // No cycle may remain in an active phase
      for (const cycle of recovered.cycles) {
        assert.equal(ACTIVE_PHASES.has(cycle.status), false, `${tc.id} cycle ${cycle.id} must not remain active`);
      }

      const targetCycle = recovered.cycles.find(c => c.id === tc.cycleId);
      assert.ok(targetCycle);
      assert.equal(targetCycle.status, 'failed');
      assert.equal(targetCycle.finishedAt, recovered.updatedAt);
      assert.equal(targetCycle.error, RESTART_REASON);
      assert.equal(targetCycle.stopReason, RESTART_REASON);

      const targetStep = targetCycle.steps.find(st => st.id === tc.stepId);
      assert.ok(targetStep);
      assert.equal(targetStep.status, 'failed');
      assert.equal(targetStep.finishedAt, recovered.updatedAt);
      assert.equal(targetStep.error, RESTART_REASON);
      assert.equal(targetStep.stopReason, RESTART_REASON);

      // Completed prior steps remain completed
      for (const step of targetCycle.steps) {
        if (step.id !== tc.stepId) {
          assert.equal(step.status, 'completed');
        }
      }

      // Exactly one recovery audit event with full metadata
      const recoveryEvents = recovered.events.filter(e => e.type === 'session.recovered');
      assert.equal(recoveryEvents.length, 1, `${tc.id} must have exactly one recovery event`);
      assert.deepEqual(recoveryEvents[0], {
        at: recovered.updatedAt,
        type: 'session.recovered',
        sessionId: tc.id,
        cycleId: tc.cycleId,
        cycleNumber: tc.cycleNumber,
        stepId: tc.stepId,
        stepRole: tc.stepRole,
        priorPhase: tc.phase,
        reason: RESTART_REASON
      });
    }

    // Verify stale active cycle in imp-testing was also finalized with its queued step
    const staleCycle = byId1['imp-testing'].cycles.find(c => c.id === 'cyc-testing-stale-1');
    assert.equal(staleCycle.status, 'failed');
    assert.equal(staleCycle.finishedAt, byId1['imp-testing'].updatedAt);
    assert.equal(staleCycle.steps[0].status, 'failed');
    assert.equal(staleCycle.steps[0].finishedAt, byId1['imp-testing'].updatedAt);

    // Completed prior cycles and already-terminal sessions remain untouched
    assert.equal(byId1['imp-planning'].cycles.find(c => c.id === 'cyc-planning-done-1').status, 'completed');
    assert.deepEqual(byId1['imp-completed'], expectedCompletedSession);

    // 2. Restart against the same DATA_DIR: recovery must be idempotent and byte-equivalent
    await stopServer(child);
    child = null;

    child = await startServer();
    const boot2 = await requestJson('GET', '/api/bootstrap');
    assert.equal(boot2.status, 200);

    const raw2 = fs.readFileSync(sessionsFile, 'utf8');
    assert.equal(raw2, raw1, 'improvement-sessions.json must remain byte-equivalent across restarts');
    assert.deepEqual(JSON.parse(raw2), persisted1);
    assert.deepEqual(boot2.body.improvementSessions, persisted1);

    // 3. Resume a recovered session via HTTP endpoint
    const abandonedCycleSnapshot = structuredClone(
      byId1['imp-coding'].cycles.find(c => c.id === 'cyc-coding-5')
    );

    const resumeRes = await requestJson('POST', '/api/improvement-sessions/imp-coding/resume');
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.body.status, 'running');
    assert.equal(resumeRes.body.stopReason, null);

    // Duplicate resume while running must be rejected
    const duplicateResumeRes = await requestJson('POST', '/api/improvement-sessions/imp-coding/resume');
    assert.equal(duplicateResumeRes.status, 409);

    // Poll until the newly started cycle is persisted
    let resumedSession = null;
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const detailRes = await requestJson('GET', '/api/improvement-sessions/imp-coding');
      if (detailRes.status === 200 && detailRes.body.cycles.length >= 3) {
        resumedSession = detailRes.body;
        break;
      }
      await new Promise(r => setTimeout(r, 30));
    }

    assert.ok(resumedSession, 'Resumed session should create a new cycle');
    assert.equal(resumedSession.cycles.length, 3, 'Exactly one new cycle must be created on resume');
    assert.equal(resumedSession.completedCycles, 1, 'completedCycles must remain unchanged');

    // Abandoned cycle must remain terminal and untouched (never re-entered)
    const abandonedAfterResume = resumedSession.cycles.find(c => c.id === 'cyc-coding-5');
    assert.deepEqual(abandonedAfterResume, abandonedCycleSnapshot);

    // New cycle must have the next unique cycle number: max(1, 5) + 1 = 6
    const newCycle = resumedSession.cycles[2];
    assert.notEqual(newCycle.id, abandonedCycleSnapshot.id);
    assert.equal(newCycle.cycleNumber, 6);
    assert.equal(resumedSession.currentCycleId, newCycle.id);
    assert.equal(newCycle.status, 'analyzing');

    // Recovery audit event count remains 1
    assert.equal(resumedSession.events.filter(e => e.type === 'session.recovered').length, 1);

    // Persisted file matches the resumed session state
    const persistedAfterResume = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    const persistedCoding = persistedAfterResume.find(s => s.id === 'imp-coding');
    assert.equal(persistedCoding.cycles.length, 3);
    assert.equal(persistedCoding.cycles[2].cycleNumber, 6);
    assert.equal(persistedCoding.completedCycles, 1);
    assert.deepEqual(persistedCoding.cycles.find(c => c.id === 'cyc-coding-5'), abandonedCycleSnapshot);

    // Cancel running session cleanly so its stub child process exits before teardown
    const cancelRes = await requestJson('POST', '/api/improvement-sessions/imp-coding/cancel');
    assert.equal(cancelRes.status, 200);
  } finally {
    await stopServer(child);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
