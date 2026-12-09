const test = require('node:test');
const assert = require('node:assert/strict');
const { profiles, selectProfile, approvalBefore } = require('../workflow');

test('workflow profiles escalate based on risk and preserve separate review roles', () => {
  assert.equal(selectProfile('AUTO', 'low'), 'FAST');
  assert.equal(selectProfile('AUTO', 'normal'), 'STANDARD');
  assert.equal(selectProfile('FAST', 'high'), 'STRICT');
  assert.throws(() => selectProfile('constructor', 'high'));
  assert.deepEqual(profiles.STRICT.slice(2, 6), ['reviewer', 'impactReviewer', 'resolver', 'auditor']);
});

test('strict execute still requires plan, review and browser approval', () => {
  const run = {
    profile: 'STRICT', initialMode: 'execute', browserQA: true,
    steps: profiles.STRICT.map(role => ({ role }))
  };
  assert.deepEqual(run.steps.map((_, index) => approvalBefore(run, index)),
    [null, 'plan', null, null, 'review', null, 'browser']);
});
