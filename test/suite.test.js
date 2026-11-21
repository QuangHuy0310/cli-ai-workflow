const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { spawn } = require('node:child_process');
const app = require('../public/app.js');

test('Status mappings: workflows and improvement sessions', () => {
  // Workflow status
  assert.equal(app.STATUS_LABELS.queued.label, 'Đang xếp hàng');
  assert.equal(app.STATUS_LABELS.running.label, 'Đang xử lý');
  assert.equal(app.STATUS_LABELS.awaiting_approval.label, 'Chờ duyệt kế hoạch');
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

  const child = spawn('node', ['server.js'], {
    cwd: process.cwd(),
    env: { ...process.env, PORT: String(TEST_PORT) },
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

    // 4. Verify Improvement Sessions API
    const listRes = await get('/api/improvement-sessions');
    assert.equal(listRes.status, 200);
    const listData = JSON.parse(listRes.body);
    assert.ok(Array.isArray(listData.sessions));

    // 5. Test validation on POST /api/improvement-sessions
    const invalidPost = await post('/api/improvement-sessions', { workspace: 'invalid_dir_12345' });
    assert.equal(invalidPost.status, 400);

    // 6. Test session creation with valid workspace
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

    // Should create successfully (201) or report conflict if another session is running (409)
    assert.ok([201, 409].includes(validPost.status));

    if (validPost.status === 201) {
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

      // Verify Pause
      const pauseRes = await post(`/api/improvement-sessions/${created.id}/pause`);
      assert.equal(pauseRes.status, 200);
      const paused = JSON.parse(pauseRes.body);
      assert.equal(paused.status, 'paused');

      // Verify Resume
      const resumeRes = await post(`/api/improvement-sessions/${created.id}/resume`);
      assert.equal(resumeRes.status, 200);
      const resumed = JSON.parse(resumeRes.body);
      assert.equal(resumed.status, 'running');

      // Verify Cancel
      const cancelRes = await post(`/api/improvement-sessions/${created.id}/cancel`);
      assert.equal(cancelRes.status, 200);
      const cancelled = JSON.parse(cancelRes.body);
      assert.equal(cancelled.status, 'cancelled');
    }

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

