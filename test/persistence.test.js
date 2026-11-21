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
