const test = require('node:test');
const assert = require('node:assert/strict');
const app = require('../public/app.js');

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
