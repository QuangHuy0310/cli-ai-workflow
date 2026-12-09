const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const app = require('../public/app.js');
const {
  runImprovementCycle,
  DEFAULT_MAX_RETRIES_PER_CYCLE,
  extractFinalVerdict
} = require('../server.js');

function createTestSession(overrides = {}) {
  const now = new Date().toISOString();
  return {
    id: randomUUID(),
    workspace: process.cwd(),
    status: 'running',
    phase: 'analyzing',
    scope: ['code_quality'],
    maxCycles: 1,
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
        analyzer: 'antigravity',
        planner: 'antigravity',
        coder: 'codex',
        tester: 'codex'
      }
    },
    events: [],
    error: null,
    ...overrides
  };
}

function createStubAgentRunner({ analyzerOutput, plannerOutput, coderHandler, testerHandler }) {
  const invocations = [];
  const counts = { analyzer: 0, planner: 0, coder: 0, tester: 0 };

  const runner = async (context, step, prompt, sandbox, emitter) => {
    invocations.push({ role: step.role, agent: step.agent, prompt, sandbox });
    if (step.role === 'analyzer') counts.analyzer++;
    else if (step.role === 'planner') counts.planner++;
    else if (step.role.startsWith('coder')) counts.coder++;
    else if (step.role.startsWith('tester')) counts.tester++;

    step.status = 'completed';
    step.startedAt = new Date().toISOString();
    step.finishedAt = new Date().toISOString();

    let output = '';
    if (step.role === 'analyzer') {
      output = typeof analyzerOutput === 'function' ? analyzerOutput() : (analyzerOutput || JSON.stringify({
        hasImprovement: true,
        title: 'Improve error boundaries',
        category: 'code_quality',
        problem: 'Unhandled promise rejections',
        evidence: 'server.js:100',
        impact: 8,
        confidence: 9,
        effort: 2,
        risk: 1,
        priority: 36,
        proposedScope: 'server.js',
        acceptanceCriteria: 'Handle all edge cases and reject invalid inputs'
      }));
    } else if (step.role === 'planner') {
      output = typeof plannerOutput === 'function' ? plannerOutput() : (plannerOutput || 'Implementation Plan:\n1. Wrap handlers in try/catch\n2. Add test coverage');
    } else if (step.role.startsWith('coder')) {
      output = typeof coderHandler === 'function' ? coderHandler({ step, prompt, invocationCount: counts.coder }) : (coderHandler || 'Summary: Implemented error boundaries in server.js');
    } else if (step.role.startsWith('tester')) {
      output = typeof testerHandler === 'function' ? testerHandler({ step, prompt, invocationCount: counts.tester }) : testerHandler;
    }

    step.output = output;
    if (emitter) {
      emitter(context, 'step.completed', { stepId: step.id, role: step.role, output });
    }
    return output;
  };

  return { runner, invocations, counts };
}

test('Improvement cycle sends failed verification back to Coder and completes on PASS', async () => {
  const session = createTestSession();
  const { runner, invocations } = createStubAgentRunner({
    testerHandler: ({ invocationCount }) => invocationCount === 1
      ? 'VERDICT: FAIL - Missing validation'
      : 'VERDICT: PASS'
  });

  await runImprovementCycle(session, runner);

  assert.deepEqual(invocations.map(({ role }) => role), [
    'analyzer', 'planner', 'coder', 'tester', 'coder_retry', 'tester_retry'
  ]);
  assert.match(invocations[4].prompt, /Missing validation/);
  assert.equal(session.cycles[0].retryCount, 1);
  assert.equal(session.status, 'completed');
});

test('Continuous Improvement status mappings are defined and complete', () => {
  assert.ok(app.SESSION_STATUS_LABELS.running);
  assert.ok(app.SESSION_STATUS_LABELS.paused);
  assert.ok(app.SESSION_STATUS_LABELS.completed);
  assert.ok(app.SESSION_STATUS_LABELS.failed);
  assert.ok(app.SESSION_STATUS_LABELS.blocked);
  assert.ok(app.SESSION_STATUS_LABELS.cancelled);

  assert.equal(app.SESSION_STATUS_LABELS.running.label, 'Đang xử lý');
  assert.equal(app.SESSION_STATUS_LABELS.paused.label, 'Tạm dừng');
  assert.equal(app.SESSION_STATUS_LABELS.completed.label, 'Hoàn thành');
  assert.equal(app.SESSION_STATUS_LABELS.failed.label, 'Thất bại');
  assert.equal(app.SESSION_STATUS_LABELS.blocked.label, 'Bị chặn');
  assert.equal(app.SESSION_STATUS_LABELS.cancelled.label, 'Đã dừng');
});

test('Cycle phase mappings cover all 4 stages and terminal states', () => {
  assert.ok(app.CYCLE_PHASE_LABELS.analyzing);
  assert.ok(app.CYCLE_PHASE_LABELS.planning);
  assert.ok(app.CYCLE_PHASE_LABELS.coding);
  assert.ok(app.CYCLE_PHASE_LABELS.testing);
  assert.ok(app.CYCLE_PHASE_LABELS.completed);
  assert.ok(app.CYCLE_PHASE_LABELS.failed);

  assert.equal(app.CYCLE_PHASE_LABELS.analyzing.label, 'Khảo sát');
  assert.equal(app.CYCLE_PHASE_LABELS.planning.label, 'Lập kế hoạch');
  assert.equal(app.CYCLE_PHASE_LABELS.coding.label, 'Sửa mã nguồn');
  assert.equal(app.CYCLE_PHASE_LABELS.testing.label, 'Nghiệm thu');
  assert.equal(app.CYCLE_PHASE_LABELS.completed.label, 'Hoàn tất vòng');
  assert.equal(app.CYCLE_PHASE_LABELS.failed.label, 'Thất bại');
  assert.equal(app.CYCLE_PHASE_LABELS.blocked.label, 'Bị chặn');
});

test('JSON extraction handles markdown-wrapped and raw JSON', () => {
  const jsonExtraction = (text) => {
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
  };

  const mdWrapped = `Here is my analysis:
\`\`\`json
{
  "hasImprovement": true,
  "title": "Tối ưu tương phản WCAG AA",
  "category": "ui",
  "problem": "Text màu xám trên nền tối khó đọc",
  "impact": 8,
  "confidence": 9,
  "effort": 2,
  "risk": 1,
  "priority": 36,
  "proposedScope": "public/styles.css",
  "acceptanceCriteria": "Tỷ lệ tương phản đạt >= 4.5:1"
}
\`\`\``;

  const parsed1 = jsonExtraction(mdWrapped);
  assert.ok(parsed1);
  assert.equal(parsed1.hasImprovement, true);
  assert.equal(parsed1.title, 'Tối ưu tương phản WCAG AA');

  const rawJson = `{"hasImprovement": false, "reason": "No issues found"}`;
  const parsed2 = jsonExtraction(rawJson);
  assert.ok(parsed2);
  assert.equal(parsed2.hasImprovement, false);

  const invalid = `Not a json at all`;
  assert.equal(jsonExtraction(invalid), null);
});

test('Tester verdict evaluator correctly detects PASS and FAIL', () => {
  const evalVerdict = (output) => {
    const verdicts = [...output.matchAll(/^\s*(?:[-*>]\s*)?(?:\*\*)?VERDICT:\s*(PASS|FAIL)\b[^\r\n]*(?:\*\*)?\s*$/gim)];
    return verdicts.length ? verdicts[verdicts.length - 1][1].toUpperCase() : null;
  };

  assert.equal(evalVerdict('Inspection completed.\nAll tests passed.\nVERDICT: PASS'), 'PASS');
  assert.equal(evalVerdict('Inspection completed.\nCheck failed on line 12.\nVERDICT: FAIL - Syntax error'), 'FAIL');
  assert.equal(evalVerdict('Earlier result:\nVERDICT: FAIL\nFixed and retested.\nVERDICT: PASS'), 'PASS');
  assert.equal(evalVerdict('Earlier result:\nVERDICT: PASS\nRegression found.\n**VERDICT: FAIL - Regression**'), 'FAIL');
  assert.equal(evalVerdict('No verdict included in response'), null);
});

<<<<<<< HEAD
test('Improvement workflow publishes every live phase transition', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const appSource = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');

  for (const phase of ['planning', 'coding', 'testing']) {
    assert.match(serverSource, new RegExp(`cycle\\.phase_changed[\\s\\S]{0,160}phase: '${phase}'`));
  }
  for (const phase of ['coding', 'testing']) {
    assert.match(serverSource, new RegExp(`phase: '${phase}',\\s*attempt: cycle\\.retryCount`));
  }
  assert.match(appSource, /e\.type === 'cycle\.phase_changed'/);
  assert.match(appSource, /activeCycle\.status = e\.phase/);
=======
test('Vietnamese execution command detection recognizes documented phrases', () => {
  const positiveCommands = [
    'hãy thực thi',
    'thực thi',
    'triển khai',
    'bắt đầu',
    'bắt đầu làm',
    'tiến hành',
    'thực thi kế hoạch',
    'triển khai kế hoạch',
    'hãy triển khai ngay',
    'tiến hành đi!',
    'Bắt đầu kế hoạch.'
  ];

  for (const command of positiveCommands) {
    assert.equal(app.isNaturalApproval(command), true, `Expected "${command}" to be recognized as execution approval`);
  }

  const nonApprovalCommands = [
    '',
    'giải thích kế hoạch',
    'hãy phân tích thêm',
    'tạm dừng triển khai'
  ];

  for (const command of nonApprovalCommands) {
    assert.equal(app.isNaturalApproval(command), false, `Expected "${command}" not to be recognized as execution approval`);
  }
});

test('User-facing files are valid UTF-8 without U+FFFD or known mojibake sequences', () => {
  const rootDir = path.resolve(__dirname, '..');
  const targetFiles = ['public/app.js', 'server.js', 'README.md'];
  const decoder = new TextDecoder('utf-8', { fatal: true });
  // Matches U+FFFD, Windows-1252/Latin-1 re-encoded UTF-8 sequences for Vietnamese/punctuation, and ï¿½
  const mojibakePattern = /\uFFFD|ï¿½|áº|á»|â€|â†|[ÃÂÄÆ][\u0080-\u00BF\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178]/;

  for (const relPath of targetFiles) {
    const absPath = path.join(rootDir, relPath);
    const bytes = fs.readFileSync(absPath);
    const content = decoder.decode(bytes);

    assert.equal(content.includes('\uFFFD'), false, `${relPath} must not contain Unicode replacement character U+FFFD`);
    const match = content.match(mojibakePattern);
    assert.equal(match, null, `${relPath} contains suspected mojibake sequence: ${match ? JSON.stringify(match[0]) : ''}`);
  }
>>>>>>> 713809c (test: add test suite for continuous improvement cycles and validation logic)
});
