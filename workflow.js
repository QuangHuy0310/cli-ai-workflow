const fs = require('node:fs');
const path = require('node:path');

const profiles = {
  FAST: ['planner', 'coder', 'tester'],
  STANDARD: ['planner', 'coder', 'reviewer', 'resolver', 'tester'],
  STRICT: ['planner', 'coder', 'reviewer', 'impactReviewer', 'resolver', 'auditor', 'tester']
};

const instructions = {
  planner: 'Identify scope, risks and acceptance criteria. Write a concrete plan and identify which checks are needed.',
  coder: 'Implement the plan within scope and report changed files and checks.',
  reviewer: 'Independently review the implementation and report concrete findings with file locations and impact.',
  impactReviewer: 'Independently review consumer, UI and regression impact. Report concrete findings with evidence.',
  resolver: 'Validate and deduplicate available review findings. Fix actionable in-scope findings and rerun affected checks. If there are no actionable findings, make no changes.',
  auditor: 'Audit the final changes against the plan, findings and verification evidence. Report unresolved blockers.',
  tester: 'Verify the acceptance criteria. Report observed results and finish with a single line VERDICT: PASS or VERDICT: FAIL.'
};

function selectProfile(value, risk) {
  if (value !== 'AUTO' && !Object.hasOwn(profiles, value)) throw new Error('Profile không hợp lệ.');
  if (!['low', 'normal', 'high'].includes(risk)) throw new Error('Mức rủi ro không hợp lệ.');
  if (risk === 'high' || value === 'STRICT') return 'STRICT';
  if (value === 'STANDARD' || risk === 'normal') return 'STANDARD';
  return 'FAST';
}

function approvalBefore(run, index) {
  const role = run.steps[index]?.role;
  if (role === 'coder' && (run.initialMode === 'plan' || run.profile === 'STRICT')) return 'plan';
  if (role === 'resolver' && run.profile === 'STRICT') return 'review';
  if (role === 'tester' && run.browserQA) return 'browser';
  return null;
}

function workflowRoleFiles(run, step) {
  const root = path.resolve(process.env.WORKFLOW_SKILLS_HOME || path.join(__dirname, '.ai', 'roles'));
  const discipline = run.discipline;
  const folders = ['planner', 'analyzer'].includes(step.role) ? ['ba']
    : step.role === 'tester' ? ['test']
    : discipline === 'mixed' ? ['fe', 'be'] : [discipline];
  return folders.flatMap(folder => {
    const base = path.join(root, folder);
    const available = ['AGENTS.md'];
    if (folder === 'ba') available.push('.agents/skills/requirements-analysis/SKILL.md');
    if (folder === 'test' && run.browserQA) available.push('.agents/skills/playwright/SKILL.md');
    if (['fe', 'be'].includes(folder)) {
      available.push('.agents/skills/ponytail/SKILL.md', '.agents/skills/verification-before-completion/SKILL.md', '.agents/skills/systematic-debugging/SKILL.md');
    }
    if (folder === 'fe') available.push('.agents/skills/frontend-design/SKILL.md', '.agents/skills/web-design-guidelines/SKILL.md');
    return available.map(file => {
      const absolute = path.join(base, file);
      if (!fs.existsSync(absolute)) throw new Error(`Thiếu hướng dẫn workflow: ${absolute}`);
      return absolute;
    });
  });
}

function workflowSkillInstruction(run, step) {
  return 'Read these role instructions and skills before doing the work:\n'
    + workflowRoleFiles(run, step).map(file => '- ' + file).join('\n');
}

function hasBrowserEvidence(output) {
  const results = [...output.matchAll(/^BROWSER_QA:[ \t]*(PASS|FAIL|BLOCKED)[ \t]*$/gim)];
  const evidence = /^BROWSER_EVIDENCE:[ \t]*[^\s\r\n][^\r\n]*$/im;
  return results.at(-1)?.[1].toUpperCase() === 'PASS' && evidence.test(output);
}

function workflowPrompt(run, step, prior) {
  const browser = step.role === 'tester' && run.browserQA
    ? 'Browser QA was approved. Run the relevant flow in a browser. Report BROWSER_QA: PASS only after observing success, BROWSER_QA: FAIL on failure, or BROWSER_QA: BLOCKED when browser execution is unavailable. On PASS include a separate BROWSER_EVIDENCE: line with the browser, tested flow and observed result. Write both on standalone plain-text lines.'
    : 'Do not launch a browser.';
  return [
    `Profile: ${run.profile}. Role: ${step.role}. Workspace: ${run.workspace}.`,
    `Read the local workflow policy: ${path.join(__dirname, '.ai', 'README.md')}`,
    workflowSkillInstruction(run, step),
    instructions[step.role],
    ['coder', 'resolver'].includes(step.role) ? '' : 'Work read-only. Do not edit workspace files or run commands that change project state.',
    browser,
    `User request:\n${run.message}`,
    prior
  ].filter(Boolean).join('\n\n');
}

module.exports = { profiles, selectProfile, approvalBefore, workflowPrompt, workflowRoleFiles, workflowSkillInstruction, hasBrowserEvidence };
