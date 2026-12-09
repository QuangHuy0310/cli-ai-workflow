const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const app = require('../public/app.js');

test('Status mappings: workflows and improvement sessions', () => {
  // Workflow status
  assert.equal(app.STATUS_LABELS.queued.label, 'Đang xếp hàng');
  assert.equal(app.STATUS_LABELS.running.label, 'Đang xử lý');
  assert.equal(app.STATUS_LABELS.awaiting_approval.label, 'Chờ phê duyệt');
  assert.equal(app.STATUS_LABELS.completed.label, 'Hoàn thành');
  assert.equal(app.STATUS_LABELS.failed.label, 'Thất bại');
  assert.equal(app.STATUS_LABELS.cancelled.label, 'Đã dừng');

  // Step status
  assert.equal(app.STEP_STATUS_LABELS.queued.label, 'Chờ bước trước');
  assert.equal(app.STEP_STATUS_LABELS.running.label, 'Đang xử lý…');
  assert.equal(app.STEP_STATUS_LABELS.completed.label, 'Đã hoàn thành');
  assert.equal(app.STEP_STATUS_LABELS.failed.label, 'Thất bại');

  // Improvement session status
  assert.equal(app.SESSION_STATUS_LABELS.running.label, 'Đang xử lý');
  assert.equal(app.SESSION_STATUS_LABELS.paused.label, 'Tạm dừng');
  assert.equal(app.SESSION_STATUS_LABELS.completed.label, 'Hoàn thành');
  assert.equal(app.SESSION_STATUS_LABELS.failed.label, 'Thất bại');
  assert.equal(app.SESSION_STATUS_LABELS.blocked.label, 'Bị chặn');
  assert.equal(app.SESSION_STATUS_LABELS.cancelled.label, 'Đã dừng');

  // Cycle phase status
  assert.equal(app.CYCLE_PHASE_LABELS.analyzing.label, 'Khảo sát');
  assert.equal(app.CYCLE_PHASE_LABELS.planning.label, 'Lập kế hoạch');
  assert.equal(app.CYCLE_PHASE_LABELS.coding.label, 'Sửa mã nguồn');
  assert.equal(app.CYCLE_PHASE_LABELS.testing.label, 'Nghiệm thu');

  // Role labels
  assert.equal(app.ROLE_LABELS.planner.action, 'Lập kế hoạch');
  assert.equal(app.ROLE_LABELS.coder.action, 'Thực thi mã nguồn');
  assert.equal(app.ROLE_LABELS.tester.action, 'Nghiệm thu độc lập');
  assert.equal(app.ROLE_LABELS.analyzer.action, 'Khảo sát workspace');
});

test('Natural approval detection and sanitization', () => {
  assert.equal(app.isNaturalApproval('triển khai'), true);
  assert.equal(app.isNaturalApproval('thực thi'), true);
  assert.equal(app.isNaturalApproval('Thực thi'), true);
  assert.equal(app.isNaturalApproval('Triển khai'), true);
  assert.equal(app.isNaturalApproval('hãy triển khai'), true);
  assert.equal(app.isNaturalApproval('thực thi ngay'), true);
  assert.equal(app.isNaturalApproval('triển khai kế hoạch'), true);
  assert.equal(app.isNaturalApproval('hãy bắt đầu làm'), true);
  assert.equal(app.isNaturalApproval('tiến hành đi'), true);
  assert.equal(app.isNaturalApproval('execute'), true);
  assert.equal(app.isNaturalApproval('implement'), true);
  assert.equal(app.isNaturalApproval('giải thích thêm'), false);

  const escaped = app.escapeHtml('<script>alert("xss")</script>&');
  assert.ok(!escaped.includes('<script>'));
  assert.ok(!escaped.includes('"'));
  assert.equal(escaped, '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;');
});

test('Server endpoints and UI integration', async () => {
  const TEST_PORT = 5058;
  const get = (urlPath) => new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${TEST_PORT}${urlPath}`, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
  });

  const post = (urlPath, data = {}) => new Promise((resolve, reject) => {
    const payload = JSON.stringify(data);
    const req = http.request(`http://127.0.0.1:${TEST_PORT}${urlPath}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload)
      }
    }, res => {
      let body = '';
      res.on('data', chunk => body += chunk);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });

  const terminalStates = ['completed', 'failed', 'blocked', 'cancelled'];
  const seededSessions = terminalStates.map((status, index) => ({
    id: `seeded-${status}-${index}`,
    workspace: process.cwd(),
    status,
    phase: 'testing',
    scope: ['code_quality'],
    maxCycles: 3,
    completedCycles: status === 'completed' ? 3 : 1,
    maxRetriesPerCycle: 1,
    emptyAnalysisCount: 0,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:05:00.000Z',
    stoppedAt: '2026-11-20T10:05:00.000Z',
    stopReason: `Stop reason for ${status}`,
    currentCycleId: `cycle-${status}-1`,
    cycles: [
      {
        id: `cycle-${status}-1`,
        cycleNumber: 1,
        status: status === 'completed' ? 'completed' : 'failed',
        improvement: { title: `Improvement ${status}`, problem: 'Test problem' },
        plan: 'Test plan',
        steps: [],
        retryCount: 0,
        testResult: null,
        startedAt: '2026-11-20T10:00:00.000Z',
        finishedAt: '2026-11-20T10:05:00.000Z',
        error: null
      }
    ],
    settings: {
      agents: {
        analyzer: 'antigravity',
        planner: 'antigravity',
        coder: 'codex',
        tester: 'codex'
      }
    },
    events: [
      { at: '2026-11-20T10:00:00.000Z', type: 'cycle.started' },
      { at: '2026-11-20T10:05:00.000Z', type: `session.${status}` }
    ],
    error: null
  }));

  const fs = require('node:fs');
  const path = require('node:path');
  const dataDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'workflow-suite-'));
  const configFile = path.join(dataDir, 'config.json');
  const stub = {
    command: process.execPath,
    input: 'stdin',
    args: ['-e', [
      "let prompt = '';",
      "process.stdin.on('data', chunk => prompt += chunk);",
      "process.stdin.on('end', () => {",
      "  if (!prompt.includes('Profile: STRICT.')) return setTimeout(() => console.log('{}'), 1500);",
      "  if (prompt.includes('Browser QA was approved')) {",
      "    const fs = require('fs');",
      "    const marker = require('path').join(process.env.DATA_DIR, 'browser-attempt');",
      "    if (fs.existsSync(marker)) console.log('BROWSER_QA: PASS\\nBROWSER_EVIDENCE: Fixture browser checked the requested flow');",
      "    else { fs.writeFileSync(marker, '1'); console.log('BROWSER_QA: BLOCKED'); }",
      "  }",
      "  console.log('Fixture\\nVERDICT: PASS');",
      "});"
    ].join('\n')]
  };
  fs.writeFileSync(configFile, JSON.stringify({ agents: { antigravity: stub, codex: stub }}));
  const child = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(TEST_PORT), DATA_DIR: dataDir, WORKFLOW_CONFIG_FILE: configFile, TEST_SESSIONS: JSON.stringify(seededSessions) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  await new Promise((resolve, reject) => {
    let errData = '';
    const timer = setTimeout(() => reject(new Error('Server start timed out: ' + errData)), 5000);
    child.stdout.on('data', data => {
      if (data.toString().includes('Agent Workflow Studio:')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.stderr.on('data', data => { errData += data.toString(); });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`Server exited with code ${code}: ${errData}`)); });
  });

  try {
    // 1. Verify HTML assets & elements
    const htmlRes = await get('/');
    assert.equal(htmlRes.status, 200);
    assert.ok(htmlRes.body.includes('id="drawerToggle"'));
    assert.ok(htmlRes.body.includes('id="sidebar"'));
    assert.ok(htmlRes.body.includes('id="pipeline"'));
    assert.ok(htmlRes.body.includes('id="openImprovementComposerBtn"'));
    assert.ok(htmlRes.body.includes('id="improvementForm"'));
    assert.ok(htmlRes.body.includes('id="improvementDetail"'));
    assert.ok(htmlRes.body.includes('id="impWorkspace"'));
    assert.ok(htmlRes.body.includes('id="impPauseBtn"'));

    // 2. Verify CSS & JS
    const cssRes = await get('/styles.css');
    assert.equal(cssRes.status, 200);
    assert.ok(cssRes.body.includes('.scope-checkbox-grid'));
    assert.ok(cssRes.body.includes('.cycle-stepper-4'));

    const jsRes = await get('/app.js');
    assert.equal(jsRes.status, 200);
    assert.ok(jsRes.body.includes('renderImprovementDetail'));
    assert.ok(jsRes.body.includes('SESSION_STATUS_LABELS'));

    // 3. Verify Bootstrap includes improvementSessions
    const bootRes = await get('/api/bootstrap');
    assert.equal(bootRes.status, 200);
    const bootData = JSON.parse(bootRes.body);
    assert.ok(bootData.agents);
    assert.ok(Array.isArray(bootData.runs));
    assert.ok(Array.isArray(bootData.improvementSessions));
    assert.equal(bootData.defaultWorkspace, process.cwd());
    assert.deepEqual(bootData.workflowProfiles.FAST, ['planner', 'coder', 'tester']);

    const roles = bootData.workflowProfiles.STRICT;
    const createdProfileRun = await post('/api/runs', {
      workspace: process.cwd(), message: 'Verify workflow routing', profile: 'AUTO',
      risk: 'high', initialMode: 'execute', browserQA: true,
      agents: Object.fromEntries(roles.map(role => [role, 'codex']))
    });
    assert.equal(createdProfileRun.status, 201, createdProfileRun.body);
    const profileRunId = JSON.parse(createdProfileRun.body).id;
    const waitForRun = async predicate => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const snapshot = JSON.parse((await get('/api/bootstrap')).body);
        const run = snapshot.runs.find(item => item.id === profileRunId);
        if (predicate(run)) return run;
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      assert.fail('Workflow did not reach the expected state');
    };
    for (const gate of ['plan', 'review', 'browser']) {
      const waiting = await waitForRun(run => run.pendingApproval?.gate === gate);
      if (gate === 'plan') {
        const agents = { planner: 'codex', coder: 'codex', tester: 'codex' };
        const competingRun = await post('/api/runs', { workspace: waiting.workspace, message: 'Competing workflow', agents });
        assert.equal(competingRun.status, 409);
        const competingSession = await post('/api/improvement-sessions', { workspace: waiting.workspace, agents });
        assert.equal(competingSession.status, 409);
      }
      const url = `/api/runs/${profileRunId}/approve`;
      assert.equal((await post(url, { stepId: 'stale' })).status, 409);
      assert.equal((await post(url, { stepId: waiting.pendingApproval.stepId })).status, 202);
    }
    const blockedBrowser = await waitForRun(run => run.status === 'failed');
    assert.match(blockedBrowser.error, /Browser QA/);
    const failedTester = blockedBrowser.steps.at(-1);
    assert.equal(failedTester.status, 'failed');
    assert.equal((await post(`/api/runs/${profileRunId}/steps/${failedTester.id}/retry`)).status, 202);
    const finished = await waitForRun(run => run.status === 'completed');
    assert.ok(finished.steps.every(step => step.status === 'completed'));

    // 4. Verify Improvement Sessions API
    const listRes = await get('/api/improvement-sessions');
    assert.equal(listRes.status, 200);
    const listData = JSON.parse(listRes.body);
    assert.ok(Array.isArray(listData.sessions));

    // 5. Test validation on POST /api/improvement-sessions
    const invalidPost = await post('/api/improvement-sessions', { workspace: 'invalid_dir_12345' });
    assert.equal(invalidPost.status, 400);

    // 6. Test terminal-state sessions reject invalid transitions
    for (const seeded of seededSessions) {
      const beforeRes = await get(`/api/improvement-sessions/${seeded.id}`);
      assert.equal(beforeRes.status, 200);
      const snapshotBefore = JSON.parse(beforeRes.body);

      // Verify pause on terminal state returns 409
      const pauseRes = await post(`/api/improvement-sessions/${seeded.id}/pause`);
      assert.equal(pauseRes.status, 409);

      // Verify rejected pause followed by resume also returns 409
      const resumeRes = await post(`/api/improvement-sessions/${seeded.id}/resume`);
      assert.equal(resumeRes.status, 409);

      // Verify cancel on terminal state returns 409
      const cancelRes = await post(`/api/improvement-sessions/${seeded.id}/cancel`);
      assert.equal(cancelRes.status, 409);

      // Verify session snapshot before and after rejection confirms no mutation or new activity
      const afterRes = await get(`/api/improvement-sessions/${seeded.id}`);
      assert.equal(afterRes.status, 200);
      const snapshotAfter = JSON.parse(afterRes.body);

      assert.equal(snapshotAfter.status, snapshotBefore.status);
      assert.equal(snapshotAfter.updatedAt, snapshotBefore.updatedAt);
      assert.equal(snapshotAfter.stoppedAt, snapshotBefore.stoppedAt);
      assert.equal(snapshotAfter.stopReason, snapshotBefore.stopReason);
      assert.deepEqual(snapshotAfter.events, snapshotBefore.events);
      assert.deepEqual(snapshotAfter.cycles, snapshotBefore.cycles);
      assert.deepEqual(snapshotAfter, snapshotBefore);
    }

    // 7. Test valid lifecycle transitions: running -> paused -> running -> cancelled
    const validPost = await post('/api/improvement-sessions', {
      workspace: process.cwd(),
      maxCycles: 3,
      scope: ['ui', 'code_quality'],
      agents: {
        planner: 'antigravity',
        coder: 'codex',
        tester: 'codex'
      }
    });

    assert.equal(validPost.status, 201);
    const created = JSON.parse(validPost.body);
    assert.ok(created.id);
    assert.equal(created.status, 'running');
    assert.equal(created.maxCycles, 3);

    // Verify duplicate session on same workspace rejected (409)
    const duplicatePost = await post('/api/improvement-sessions', {
      workspace: process.cwd(),
      agents: { planner: 'antigravity', coder: 'codex', tester: 'codex' }
    });
    assert.equal(duplicatePost.status, 409);
    const runDuringImprovement = await post('/api/runs', {
      workspace: process.cwd(), message: 'Competing workflow',
      agents: { planner: 'codex', coder: 'codex', tester: 'codex' }
    });
    assert.equal(runDuringImprovement.status, 409);

    // Verify Pause (running -> paused)
    const pauseRes = await post(`/api/improvement-sessions/${created.id}/pause`);
    assert.equal(pauseRes.status, 200);
    const paused = JSON.parse(pauseRes.body);
    assert.equal(paused.status, 'paused');

    // Verify Resume (paused -> running)
    const resumeRes = await post(`/api/improvement-sessions/${created.id}/resume`);
    assert.equal(resumeRes.status, 200);
    const resumed = JSON.parse(resumeRes.body);
    assert.equal(resumed.status, 'running');

    // Verify Cancel (running -> cancelled)
    const cancelRes = await post(`/api/improvement-sessions/${created.id}/cancel`);
    assert.equal(cancelRes.status, 200);
    const cancelled = JSON.parse(cancelRes.body);
    assert.equal(cancelled.status, 'cancelled');

    // Verify pause and cancel rejected on newly cancelled session (409)
    const pauseOnCancelledRes = await post(`/api/improvement-sessions/${created.id}/pause`);
    assert.equal(pauseOnCancelledRes.status, 409);
    const cancelOnCancelledRes = await post(`/api/improvement-sessions/${created.id}/cancel`);
    assert.equal(cancelOnCancelledRes.status, 409);

    // 8. Test cancellation directly from paused: running -> paused -> cancelled
    const validPost2 = await post('/api/improvement-sessions', {
      workspace: dataDir,
      maxCycles: 2,
      scope: ['code_quality'],
      agents: {
        planner: 'antigravity',
        coder: 'codex',
        tester: 'codex'
      }
    });
    assert.equal(validPost2.status, 201);
    const created2 = JSON.parse(validPost2.body);
    assert.equal(created2.status, 'running');

    // Pause the running session (running -> paused)
    const pauseRes2 = await post(`/api/improvement-sessions/${created2.id}/pause`);
    assert.equal(pauseRes2.status, 200);
    const paused2 = JSON.parse(pauseRes2.body);
    assert.equal(paused2.status, 'paused');

    // Verify pause rejected when already paused (409)
    const pauseOnPausedRes = await post(`/api/improvement-sessions/${created2.id}/pause`);
    assert.equal(pauseOnPausedRes.status, 409);

    // Cancel directly from paused (paused -> cancelled)
    const cancelDirectFromPausedRes = await post(`/api/improvement-sessions/${created2.id}/cancel`);
    assert.equal(cancelDirectFromPausedRes.status, 200);
    const cancelled2 = JSON.parse(cancelDirectFromPausedRes.body);
    assert.equal(cancelled2.status, 'cancelled');
    assert.equal(cancelled2.stopReason, 'Người dùng đã dừng phiên.');
    assert.ok(cancelled2.stoppedAt);

    // Verify cancel rejected when already cancelled (409)
    const cancelOnCancelledRes2 = await post(`/api/improvement-sessions/${created2.id}/cancel`);
    assert.equal(cancelOnCancelledRes2.status, 409);

  } finally {
    if (child) {
      try { child.kill('SIGTERM'); } catch {}
    }
  }
});

test('Automated scan of tracked text files confirms valid UTF-8 and no corruption markers', () => {
  const fs = require('node:fs');
  const { execSync } = require('node:child_process');
  const textDecoder = new TextDecoder('utf-8', { fatal: true });

  const files = execSync('git ls-files', { encoding: 'utf8' }).trim().split(/\r?\n/).filter(Boolean);
  assert.ok(files.length > 0, 'Tracked files must exist');

  const corruptionMarkers = ['\uFFFD', '\u001A', '\uFFFD\uFFFD\uFFFD', '\uFFFD\uFFFD', '\uFFFD?'];

  for (const file of files) {
    const buf = fs.readFileSync(file);
    assert.doesNotThrow(() => {
      textDecoder.decode(buf);
    }, `File ${file} contains invalid UTF-8 byte sequences`);

    const text = buf.toString('utf8');
    for (const marker of corruptionMarkers) {
      assert.equal(
        text.includes(marker),
        false,
        `File ${file} contains corruption marker ${JSON.stringify(marker)}`
      );
    }
  }
});

