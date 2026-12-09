/**
 * AGENT WORKFLOW STUDIO - CLIENT APPLICATION
 * Local multi-agent workflow manager for Codex CLI & Antigravity CLI.
 */

// ==========================================================================
// CONSTANTS & CENTRALIZED STATUS MAPPINGS (VIETNAMESE)
// ==========================================================================

const STATUS_LABELS = {
  queued: { label: 'Đang xếp hàng', class: 'status-queued' },
  running: { label: 'Đang xử lý', class: 'status-running' },
  awaiting_approval: { label: 'Chờ phê duyệt', class: 'status-waiting' },
  completed: { label: 'Hoàn thành', class: 'status-completed' },
  failed: { label: 'Thất bại', class: 'status-failed' },
  cancelled: { label: 'Đã dừng', class: 'status-cancelled' }
};

const STEP_STATUS_LABELS = {
  queued: { label: 'Chờ bước trước', desc: 'Đang chờ bước trước hoàn thành.', class: 'queued' },
  running: { label: 'Đang xử lý…', desc: 'Agent đang phân tích và thực hiện vai trò…', class: 'running' },
  completed: { label: 'Đã hoàn thành', desc: 'Đã hoàn thành xuất sắc vai trò được giao.', class: 'completed' },
  failed: { label: 'Thất bại', desc: 'Bước này gặp lỗi trong quá trình thực thi.', class: 'failed' }
};

const SESSION_STATUS_LABELS = {
  running: { label: 'Đang xử lý', class: 'status-running' },
  paused: { label: 'Tạm dừng', class: 'status-waiting' },
  completed: { label: 'Hoàn thành', class: 'status-completed' },
  failed: { label: 'Thất bại', class: 'status-failed' },
  blocked: { label: 'Bị chặn', class: 'status-failed' },
  cancelled: { label: 'Đã dừng', class: 'status-cancelled' }
};

const CYCLE_PHASE_LABELS = {
  analyzing: { label: 'Khảo sát', class: 'status-waiting' },
  planning: { label: 'Lập kế hoạch', class: 'status-running' },
  coding: { label: 'Sửa mã nguồn', class: 'status-running' },
  testing: { label: 'Nghiệm thu', class: 'status-running' },
  completed: { label: 'Hoàn tất vòng', class: 'status-completed' },
  failed: { label: 'Thất bại', class: 'status-failed' },
  blocked: { label: 'Bị chặn', class: 'status-failed' }
};

const ROLE_LABELS = {
  planner: { name: 'Planner', action: 'Lập kế hoạch' },
  coder: { name: 'Coder', action: 'Thực thi mã nguồn' },
  tester: { name: 'Tester', action: 'Nghiệm thu độc lập' },
  reviewer: { name: 'Review code' },
  impactReviewer: { name: 'Review ảnh hưởng' },
  resolver: { name: 'Xử lý finding' },
  auditor: { name: 'Audit cuối' },
  analyzer: { name: 'Analyzer', action: 'Khảo sát workspace' }
};

// ==========================================================================
// STATE MANAGEMENT
// ==========================================================================

const state = {
  agents: {},
  runs: [],
  selected: null,
  stream: null,
  improvementSessions: [],
  selectedImprovementSession: null,
  improvementStream: null,
  activeHistoryTab: 'runs',
  isSubmittingRun: false,
  isSubmittingImprovement: false,
  isSendingChat: false,
  isSelectingDirectory: false,
  retryingStepIds: new Set(),
  activeOutputStepId: null,
  logLineCount: 0,
  impLogLineCount: 0
};

// DOM Helper
const $ = id => document.getElementById(id);

// Safe HTML Escaping
function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

// Vietnamese Date Formatter
function formatDateVi(isoString) {
  if (!isoString) return '';
  try {
    const d = new Date(isoString);
    return d.toLocaleString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric'
    });
  } catch {
    return isoString;
  }
}

// Natural Approval Detection
function isNaturalApproval(text) {
  const normalized = (text || '').trim().toLowerCase();
  return /^(hãy\s+)?(thực\s*thi|triển\s*khai|bắt\s*đầu(\s*làm)?|tiến\s*hành|execute|implement)(\s+(đi|ngay|kế\s*hoạch))?[.!]?$/i.test(normalized);
}

// ==========================================================================
// API & NETWORK CALLS
// ==========================================================================

function readRunAttachment(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: reader.result.split(',')[1] });
    reader.onerror = () => reject(new Error('Không thể mở tệp ' + file.name));
    reader.onabort = reader.onerror;
    reader.readAsDataURL(file);
  });
}

async function api(url, options = {}) {
  const headers = { 'content-type': 'application/json', ...(options.headers || {}) };
  const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
  let data;
  try {
    data = await res.json();
  } catch {
    throw new Error(`Máy chủ phản hồi trạng thái ${res.status}`);
  }
  if (!res.ok) {
    throw new Error(data.error || `Yêu cầu thất bại (${res.status})`);
  }
  return data;
}

// ==========================================================================
// NOTIFICATIONS & ACCESSIBILITY ANNOUNCER
// ==========================================================================

function showToast(message, type = 'info') {
  const region = $('toastRegion');
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'status');
  toast.textContent = message;

  region.appendChild(toast);
  setTimeout(() => { toast.remove(); }, 4000);
}

function announceToScreenReader(message) {
  const announcer = $('screenAnnouncer');
  if (announcer) {
    announcer.textContent = message;
  }
}

// ==========================================================================
// DIALOG & CONFIRMATION
// ==========================================================================

let lastFocusedElement = null;

function confirmExecution(customTitle, customMessage) {
  return new Promise(resolve => {
    const dialog = $('executeDialog');
    if (!dialog) return resolve(false);

    lastFocusedElement = document.activeElement;

    if (customTitle && $('dialogTitle')) {
      $('dialogTitle').textContent = customTitle;
    }
    if (customMessage && $('dialogDesc')) {
      $('dialogDesc').innerHTML = customMessage;
    }

    const cancelBtn = $('dialogCancelBtn');
    const confirmBtn = $('dialogConfirmBtn');

    const cleanUp = result => {
      dialog.removeEventListener('close', onClose);
      if (cancelBtn) cancelBtn.onclick = null;
      if (confirmBtn) confirmBtn.onclick = null;
      if (lastFocusedElement && typeof lastFocusedElement.focus === 'function') {
        lastFocusedElement.focus();
      }
      resolve(result);
    };

    const onClose = () => { cleanUp(dialog.returnValue === 'confirm'); };
    dialog.addEventListener('close', onClose, { once: true });

    if (cancelBtn) { cancelBtn.onclick = () => { dialog.close('cancel'); }; }
    if (confirmBtn) { confirmBtn.onclick = () => { dialog.close('confirm'); }; }

    dialog.showModal();
    if (cancelBtn) { cancelBtn.focus(); }
  });
}

// ==========================================================================
// VIEW SWITCHER
// ==========================================================================

function showView(viewId) {
  if (viewId !== 'detail') disconnectRunEvents();
  if (viewId !== 'improvementDetail') disconnectImprovementEvents();

  ['composer', 'detail', 'improvementComposer', 'improvementDetail'].forEach(id => {
    $(id)?.classList.toggle('hidden', id !== viewId);
  });
}

// ==========================================================================
// WORKFLOW RUNS RENDERERS & ACTIONS
// ==========================================================================

function renderConnection(status, label) {
  const conn = $('connection');
  const text = $('connectionText');
  if (!conn || !text) return;

  conn.classList.remove('online', 'reconnecting', 'offline');
  conn.classList.add(status);
  text.textContent = label;
}

function renderRuns() {
  const list = $('runList');
  const badge = $('runCountBadge');
  if (!list) return;

  if (state.activeHistoryTab === 'runs' && badge) {
    badge.textContent = String(state.runs.length);
  }

  if (state.runs.length === 0) {
    list.innerHTML = `
      <div class="run-empty-placeholder">
        <p>Chưa có workflow nào</p>
        <small>Tạo workflow mới để bắt đầu phối hợp các agent.</small>
      </div>
    `;
    return;
  }

  list.innerHTML = state.runs.map(r => {
    const isActive = state.selected?.id === r.id;
    const statusMeta = STATUS_LABELS[r.status] || { label: r.status, class: 'status-queued' };
    const dateFormatted = formatDateVi(r.createdAt);

    return `
      <button class="run-item ${isActive ? 'active' : ''}" data-id="${escapeHtml(r.id)}" type="button" aria-current="${isActive ? 'true' : 'false'}">
        <div class="run-item-header">
          <span class="run-item-title">${escapeHtml(r.title || 'Workflow không tiêu đề')}</span>
          <span class="status-badge ${statusMeta.class}">${escapeHtml(statusMeta.label)}</span>
        </div>
        <div class="run-item-meta">
          <span>${escapeHtml(dateFormatted)}</span>
        </div>
      </button>
    `;
  }).join('');

  list.querySelectorAll('.run-item').forEach(button => {
    button.onclick = () => {
      selectRun(button.dataset.id);
      closeDrawer();
    };
  });
}

function agentOptions(selectedAgentId) {
  const agentList = Object.values(state.agents);
  if (agentList.length === 0) {
    return '<option value="">Không tìm thấy agent</option>';
  }

  return agentList.map(a => {
    const isSelected = a.id === selectedAgentId;
    const availLabel = a.available ? '' : ' (chưa cài đặt / không tìm thấy)';
    return `<option value="${escapeHtml(a.id)}" ${isSelected ? 'selected' : ''}>${escapeHtml(a.label || a.id)}${availLabel}</option>`;
  }).join('');
}

function checkAgentAvailability() {
  const banner = $('agentWarningBanner');
  if (!banner) return;

  const selectedAgents = new Set(Array.from(document.querySelectorAll('#workflowAgents select'), item => item.value));
  const unavailable = [...selectedAgents].map(id => state.agents[id]).filter(a => a && !a.available);

  if (unavailable.length > 0) {
    const names = unavailable.map(a => a.label || a.id).join(', ');
    banner.textContent = `Lưu ý: Agent [${names}] chưa được phát hiện trong hệ thống. Workflow có thể gặp lỗi nếu khởi chạy.`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    banner.textContent = '';
  }
}

const workflowAgentChoices = new Map();

function renderWorkflowAgentFields() {
  const container = $('workflowAgents');
  if (!container) return;
  const risk = $('workflowRisk').value;
  const profile = { low: 'FAST', normal: 'STANDARD', high: 'STRICT' }[risk];
  const roles = [...(state.workflowProfiles?.[profile] || [])];
  if (!roles.length) return;
  if ($('workflowBrowserQA').checked && !roles.includes('auditor')) roles.splice(roles.indexOf('tester'), 0, 'auditor');
  for (const select of container.querySelectorAll('select')) workflowAgentChoices.set(select.id, select.value);
  $('workflowPlanOption').hidden = profile === 'STRICT';
  $('workflowRoute').textContent = roles.map(role => ROLE_LABELS[role].name).join(' → ');
  const agents = Object.values(state.agents);
  const defaultAgent = agents.find(agent => agent.available)?.id || agents[0]?.id;
  container.innerHTML = roles.map(role => `
    <div class="role-card">
      <label class="role-title" for="${role}">${ROLE_LABELS[role].name}</label>
      <div class="select-wrapper">
        <select id="${role}" required>${agentOptions(workflowAgentChoices.get(role) || defaultAgent)}</select>
        <span class="select-arrow" aria-hidden="true"></span>
      </div>
    </div>`).join('');
  checkAgentAvailability();
}

function renderDetailHeader(run) {
  const approval = $('approveWorkflowStep');
  if (approval) {
    const labels = { plan: 'Duyệt kế hoạch', review: 'Duyệt hai báo cáo review', browser: 'Cho phép Browser QA' };
    const label = run.status === 'awaiting_approval' && labels[run.pendingApproval?.gate];
    approval.classList.toggle('hidden', !label);
    approval.textContent = label || '';
  }
  if (!run) return;
  const statusMeta = STATUS_LABELS[run.status] || { label: run.status, class: 'status-queued' };
  const runStatus = $('runStatus');
  if (runStatus) {
    runStatus.className = `status-badge ${statusMeta.class}`;
    runStatus.textContent = statusMeta.label;
  }
  const runTitle = $('runTitle');
  if (runTitle) runTitle.textContent = run.title || 'Workflow không tên';
  const runMeta = $('runMeta');
  if (runMeta) runMeta.textContent = `${run.profile ? run.profile + ' · ' : ''}${run.workspace} · Khởi tạo lúc: ${formatDateVi(run.createdAt)}`;

  const cancelBtn = $('cancelRun');
  if (cancelBtn) {
    const isCancellable = ['queued', 'running', 'awaiting_approval'].includes(run.status);
    cancelBtn.classList.toggle('hidden', !isCancellable);
  }
}

function renderPipeline(run) {
  const pipeline = $('pipeline');
  if (!pipeline || !run) return;

  pipeline.innerHTML = (run.steps || []).map(step => {
    const roleInfo = ROLE_LABELS[step.role] || { name: step.role, action: step.role };
    const stepMeta = STEP_STATUS_LABELS[step.status] || { label: step.status, desc: '', class: step.status };
    const agentObj = state.agents[step.agent];
    const agentLabel = agentObj?.label || step.agent;
    const isRetrying = state.retryingStepIds.has(step.id);

    return `
      <article class="step-card ${escapeHtml(stepMeta.class)}" id="step-${escapeHtml(step.id)}">
        <div class="step-card-header">
          <span class="step-role-badge">${escapeHtml(roleInfo.name)}</span>
          <span class="status-badge ${escapeHtml(STATUS_LABELS[step.status]?.class || 'status-queued')}">
            ${escapeHtml(stepMeta.label)}
          </span>
        </div>
        <h4 class="step-agent-name">${escapeHtml(agentLabel)}</h4>
        <p class="step-status-desc">${escapeHtml(stepMeta.desc)}</p>
        ${step.sessionId ? `<span class="step-session-pill">Session đã lưu</span>` : ''}
        ${step.status === 'failed' ? `
          <button class="danger-button retry-step-btn" data-step-id="${escapeHtml(step.id)}" type="button" ${isRetrying ? 'disabled' : ''}>
            <span class="btn-spinner" aria-hidden="true"></span>
            <span class="btn-text">${isRetrying ? 'Đang chạy lại…' : 'Chạy lại bước này'}</span>
          </button>
        ` : ''}
      </article>
    `;
  }).join('');

  pipeline.querySelectorAll('.retry-step-btn').forEach(btn => {
    btn.onclick = () => {
      const stepId = btn.dataset.stepId;
      if (stepId) retryStep(stepId);
    };
  });
}

function renderStepOutputs(run) {
  const section = $('stepOutputSection');
  const tabsContainer = $('outputRoleTabs');
  const contentContainer = $('stepOutputContent');
  if (!section || !tabsContainer || !contentContainer || !run) return;

  const stepsWithOutput = (run.steps || []).filter(s => s.output && s.output.trim().length > 0);
  if (stepsWithOutput.length === 0) {
    section.classList.add('hidden');
    return;
  }

  section.classList.remove('hidden');
  if (!state.activeOutputStepId || !stepsWithOutput.some(s => s.id === state.activeOutputStepId)) {
    state.activeOutputStepId = stepsWithOutput[stepsWithOutput.length - 1].id;
  }

  tabsContainer.innerHTML = stepsWithOutput.map(s => {
    const roleInfo = ROLE_LABELS[s.role] || { name: s.role };
    const isActive = s.id === state.activeOutputStepId;
    return `
      <button class="output-tab-btn ${isActive ? 'active' : ''}" data-step-id="${escapeHtml(s.id)}" type="button">
        ${escapeHtml(roleInfo.name)}
      </button>
    `;
  }).join('');

  tabsContainer.querySelectorAll('.output-tab-btn').forEach(btn => {
    btn.onclick = () => {
      state.activeOutputStepId = btn.dataset.stepId;
      renderStepOutputs(run);
    };
  });

  const activeStep = stepsWithOutput.find(s => s.id === state.activeOutputStepId) || stepsWithOutput[0];
  contentContainer.textContent = activeStep.output;
}

function renderChat(run) {
  const chatMessages = $('chatMessages');
  const chatRole = $('chatRole');
  if (!chatMessages || !run) return;
  $('legacyRunChat')?.classList.toggle('hidden', Boolean(run.profile));
  if (run.profile) return;

  if (chatRole) {
    chatRole.innerHTML = (run.steps || []).map(step => {
      const roleInfo = ROLE_LABELS[step.role] || { name: step.role };
      const agentLabel = state.agents[step.agent]?.label || step.agent;
      const hasSession = Boolean(step.sessionId);
      return `<option value="${escapeHtml(step.role)}" ${hasSession ? '' : 'disabled'}>
        ${escapeHtml(roleInfo.name)} · ${escapeHtml(agentLabel)}${hasSession ? '' : ' (chưa có session)'}
      </option>`;
    }).join('');
  }

  const messages = run.chat || [];
  if (messages.length === 0) {
    chatMessages.innerHTML = `
      <div class="chat-empty-card">
        <span class="chat-empty-title">Chưa có tin nhắn hội thoại</span>
        <span class="chat-empty-desc">
          Sau khi bước của agent hoàn thành và có session lưu lại, bạn có thể trao đổi thêm phương án (Thảo luận) hoặc cho phép sửa file (Thực thi).
        </span>
      </div>
    `;
    return;
  }

  chatMessages.innerHTML = messages.map(msg => {
    const isUser = msg.role === 'user';
    const senderRole = isUser ? 'Bạn' : (state.agents[msg.agent]?.label || msg.agent || 'Agent');
    const targetRole = ROLE_LABELS[msg.target]?.name || msg.target || '';
    const isExecute = msg.mode === 'execute';

    return `
      <div class="chat-bubble ${isUser ? 'user' : 'assistant'}">
        <div class="chat-bubble-header">
          <span>${escapeHtml(senderRole)}</span>
          ${targetRole ? `<span>→ ${escapeHtml(targetRole)}</span>` : ''}
          <span class="chat-mode-chip ${isExecute ? 'execute' : 'discuss'}">
            ${isExecute ? 'THỰC THI' : 'THẢO LUẬN'}
          </span>
        </div>
        <div class="chat-bubble-body">${escapeHtml(msg.text)}</div>
      </div>
    `;
  }).join('');

  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function appendLog(text, isError = false) {
  const consoleEl = $('console');
  if (!consoleEl) return;
  const prefix = isError ? '[stderr] ' : '';
  consoleEl.textContent += `${prefix}${text}\n`;
  consoleEl.scrollTop = consoleEl.scrollHeight;

  state.logLineCount++;
  const badge = $('logCountBadge');
  if (badge) badge.textContent = `${state.logLineCount} dòng`;
}

function renderDetail() {
  const run = state.selected;
  if (!run) return;
  showView('detail');
  renderDetailHeader(run);
  renderPipeline(run);
  renderStepOutputs(run);
  renderChat(run);
  renderRuns();
}

function showComposer() {
  state.selected = null;
  state.activeOutputStepId = null;
  switchHistoryTab('runs');
  showView('composer');

  const composerError = $('composerError');
  if (composerError) {
    composerError.classList.add('hidden');
    composerError.textContent = '';
  }
  renderRuns();
}

function disconnectRunEvents() {
  if (state.stream) {
    state.stream.onmessage = null;
    state.stream.onerror = null;
    state.stream.onopen = null;
    state.stream.close();
    state.stream = null;
  }
}

function connectRunEvents(runId) {
  disconnectRunEvents();
  const source = new EventSource(`/api/runs/${runId}/events`);
  state.stream = source;

  source.onopen = () => renderConnection('online', 'Local server online');
  source.onerror = () => renderConnection('reconnecting', 'Đang kết nối lại stream…');
  source.onmessage = event => {
    try {
      applyEvent(JSON.parse(event.data));
    } catch {}
  };
}

function applyEvent(e) {
  const run = state.selected;
  if (!run) return;
  if (e.type === 'step.log') {
    appendLog(e.text, e.stream === 'stderr');
    return;
  }

  if (e.type === 'snapshot') {
    state.selected = e.run;
    const idx = state.runs.findIndex(r => r.id === e.run.id);
    if (idx >= 0) state.runs[idx] = e.run;
    renderDetail();
    return;
  }

  const runStateMap = {
    'run.started': 'running',
    'run.planned': 'awaiting_approval',
    'run.completed': 'completed',
    'run.failed': 'failed',
    'run.cancelled': 'cancelled',
    'run.retrying': 'queued'
  };

  if (runStateMap[e.type]) {
    run.status = runStateMap[e.type];
    if (run.profile) run.pendingApproval = e.pendingApproval || null;
    const statusMeta = STATUS_LABELS[run.status];
    if (statusMeta) announceToScreenReader(`Workflow chuyển sang trạng thái: ${statusMeta.label}`);
  }

  const step = run.steps?.find(s => s.id === e.stepId);
  if (step) {
    if (e.type === 'step.started') step.status = 'running';
    if (e.type === 'step.completed') {
      step.status = 'completed';
      step.output = e.output;
      step.sessionId = e.sessionId || step.sessionId;
      state.activeOutputStepId = step.id;
    }
    if (e.type === 'step.failed') step.status = 'failed';
  }

  if (e.type === 'chat.message') {
    run.chat = run.chat || [];
    run.chat.push(e.message);
  }

  if (e.type === 'workflow.handoff') appendLog(`[handoff] ${e.from} → ${e.to}`);
  if (e.type === 'skill.selected') appendLog(`[skill] ${e.skill}`);
  if (e.type === 'run.planned') {
    const waiting = {
      plan: 'Chờ duyệt kế hoạch.',
      review: 'Chờ duyệt hai báo cáo review.',
      browser: 'Chờ cho phép kiểm thử trình duyệt.'
    };
    appendLog(waiting[e.pendingApproval?.gate || 'plan']);
  }
  if (e.type === 'run.failed') { appendLog(e.error, true); showToast(`Workflow thất bại: ${e.error}`, 'error'); }
  if (e.type === 'run.completed') showToast('Workflow đã hoàn thành xuất sắc!', 'success');

  renderDetail();
}

function selectRun(runId) {
  const found = state.runs.find(r => r.id === runId);
  if (!found) return;

  state.selected = found;
  state.logLineCount = 0;
  const consoleEl = $('console');
  if (consoleEl) consoleEl.textContent = '';
  const badge = $('logCountBadge');
  if (badge) badge.textContent = '0 dòng';

  renderDetail();
  connectRunEvents(runId);
}

async function retryStep(stepId) {
  if (!state.selected || state.retryingStepIds.has(stepId)) return;
  state.retryingStepIds.add(stepId);
  renderPipeline(state.selected);

  try {
    await api(`/api/runs/${state.selected.id}/steps/${stepId}/retry`, { method: 'POST', body: '{}' });
    appendLog('[workflow] Đang chạy lại bước thất bại và các bước tiếp theo…');
    showToast('Đang chạy lại bước thất bại…', 'info');
  } catch (error) {
    appendLog(error.message, true);
    showToast(error.message, 'error');
  } finally {
    state.retryingStepIds.delete(stepId);
    if (state.selected) renderPipeline(state.selected);
  }
}

async function cancelRun() {
  if (!state.selected) return;
  const cancelBtn = $('cancelRun');
  if (cancelBtn) cancelBtn.disabled = true;

  try {
    await api(`/api/runs/${state.selected.id}/cancel`, { method: 'POST', body: '{}' });
    showToast('Đã gửi yêu cầu dừng workflow.', 'info');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (cancelBtn) cancelBtn.disabled = false;
  }
}

// ==========================================================================
// CONTINUOUS IMPROVEMENT SESSIONS RENDERERS & ACTIONS
// ==========================================================================

function switchHistoryTab(tabName) {
  state.activeHistoryTab = tabName;
  $('historyTabRuns')?.classList.toggle('active', tabName === 'runs');
  $('historyTabRuns')?.setAttribute('aria-selected', tabName === 'runs' ? 'true' : 'false');
  $('historyTabSessions')?.classList.toggle('active', tabName === 'sessions');
  $('historyTabSessions')?.setAttribute('aria-selected', tabName === 'sessions' ? 'true' : 'false');

  $('runList')?.classList.toggle('hidden', tabName !== 'runs');
  $('improvementSessionList')?.classList.toggle('hidden', tabName !== 'sessions');

  const countBadge = $('runCountBadge');
  if (countBadge) {
    countBadge.textContent = tabName === 'runs' ? String(state.runs.length) : String(state.improvementSessions.length);
  }
}

function showImprovementComposer() {
  state.selectedImprovementSession = null;
  switchHistoryTab('sessions');
  showView('improvementComposer');

  const errorBanner = $('impComposerError');
  if (errorBanner) {
    errorBanner.classList.add('hidden');
    errorBanner.textContent = '';
  }
  renderImprovementHistory();
}

function renderImprovementHistory() {
  const list = $('improvementSessionList');
  const badge = $('runCountBadge');
  if (!list) return;

  if (state.activeHistoryTab === 'sessions' && badge) {
    badge.textContent = String(state.improvementSessions.length);
  }

  if (state.improvementSessions.length === 0) {
    list.innerHTML = `
      <div class="run-empty-placeholder">
        <p>Chưa có phiên tự động cải tiến nào</p>
        <small>Khởi chạy phiên để hệ thống tự động phân tích & hoàn thiện workspace.</small>
      </div>
    `;
    return;
  }

  list.innerHTML = state.improvementSessions.map(s => {
    const isActive = state.selectedImprovementSession?.id === s.id;
    const statusMeta = SESSION_STATUS_LABELS[s.status] || { label: s.status, class: 'status-queued' };
    const dateFormatted = formatDateVi(s.createdAt);

    return `
      <button class="run-item ${isActive ? 'active' : ''}" data-id="${escapeHtml(s.id)}" type="button" aria-current="${isActive ? 'true' : 'false'}">
        <div class="run-item-header">
          <span class="run-item-title">Phiên: ${escapeHtml(s.workspace.split(/[\\/]/).pop() || s.workspace)}</span>
          <span class="status-badge ${statusMeta.class}">${escapeHtml(statusMeta.label)}</span>
        </div>
        <div class="run-item-meta">
          <span>Vòng ${s.completedCycles}/${s.maxCycles} · ${escapeHtml(dateFormatted)}</span>
        </div>
      </button>
    `;
  }).join('');

  list.querySelectorAll('.run-item').forEach(btn => {
    btn.onclick = () => {
      selectImprovementSession(btn.dataset.id);
      closeDrawer();
    };
  });
}

function renderImprovementDetail(session) {
  if (!session) return;
  showView('improvementDetail');

  // Header meta & badges
  const statusMeta = SESSION_STATUS_LABELS[session.status] || { label: session.status, class: 'status-queued' };
  const statusBadge = $('impStatusBadge');
  if (statusBadge) {
    statusBadge.className = `status-badge ${statusMeta.class}`;
    statusBadge.textContent = statusMeta.label;
  }

  const progressBadge = $('impCycleProgressBadge');
  if (progressBadge) {
    const curNum = session.cycles.length > 0 ? session.cycles[session.cycles.length - 1].cycleNumber : 0;
    progressBadge.textContent = `Vòng ${curNum} / ${session.maxCycles} (Đã xong ${session.completedCycles})`;
  }

  const metaEl = $('impSessionMeta');
  if (metaEl) {
    metaEl.textContent = `${session.workspace} · Bắt đầu lúc: ${formatDateVi(session.createdAt)}`;
  }

  // Stop reason banner
  const reasonAlert = $('impStopReasonAlert');
  if (reasonAlert) {
    if (session.stopReason) {
      reasonAlert.textContent = session.stopReason;
      reasonAlert.classList.remove('hidden');
    } else {
      reasonAlert.classList.add('hidden');
      reasonAlert.textContent = '';
    }
  }

  // Action buttons
  const pauseBtn = $('impPauseBtn');
  const resumeBtn = $('impResumeBtn');
  const cancelBtn = $('impCancelBtn');

  if (session.status === 'running') {
    pauseBtn?.classList.remove('hidden');
    resumeBtn?.classList.add('hidden');
    cancelBtn?.classList.remove('hidden');
  } else if (session.status === 'paused') {
    pauseBtn?.classList.add('hidden');
    resumeBtn?.classList.remove('hidden');
    cancelBtn?.classList.remove('hidden');
  } else {
    pauseBtn?.classList.add('hidden');
    resumeBtn?.classList.add('hidden');
    cancelBtn?.classList.add('hidden');
  }

  // Render Active Cycle
  renderActiveCycleCard(session);

  // Render Past Cycles
  renderPastCycles(session);

  renderImprovementHistory();
}

function renderActiveCycleCard(session) {
  const container = $('impActiveCycleBody');
  const titleEl = $('activeCycleTitle');
  const phaseBadge = $('activeCyclePhaseBadge');
  if (!container) return;

  const activeCycle = session.cycles[session.cycles.length - 1];
  if (!activeCycle) {
    if (titleEl) titleEl.textContent = 'Đang khởi tạo chu kỳ đầu tiên…';
    if (phaseBadge) { phaseBadge.className = 'status-badge status-queued'; phaseBadge.textContent = 'Khởi tạo'; }
    container.innerHTML = `<div class="chat-empty-card"><p>Đang chuẩn bị tiến hành khảo sát workspace…</p></div>`;
    return;
  }

  const phaseMeta = CYCLE_PHASE_LABELS[activeCycle.status] || { label: activeCycle.status, class: 'status-queued' };
  if (phaseBadge) {
    phaseBadge.className = `status-badge ${phaseMeta.class}`;
    phaseBadge.textContent = `Vòng ${activeCycle.cycleNumber} · ${phaseMeta.label}`;
  }

  if (titleEl) {
    titleEl.textContent = activeCycle.improvement?.title
      ? `[Vòng ${activeCycle.cycleNumber}] ${activeCycle.improvement.title}`
      : `[Vòng ${activeCycle.cycleNumber}] Đang phân tích workspace…`;
  }

  const imp = activeCycle.improvement;
  const testRes = activeCycle.testResult;

  container.innerHTML = `
    ${imp ? `
      <div class="cycle-overview-card">
        <div class="cycle-title-row">
          <span class="cycle-title-text">${escapeHtml(imp.title)}</span>
          <span class="cycle-meta-pill">${escapeHtml(imp.category || 'cải tiến')} · Ưu tiên: ${escapeHtml(imp.priority || 'Cao')}</span>
        </div>
        <div class="cycle-problem-box">
          <span class="cycle-label">Vấn đề & Bằng chứng:</span>
          <p>${escapeHtml(imp.problem)}</p>
          <small class="caption-text">${escapeHtml(imp.evidence || '')}</small>
        </div>
        <div class="cycle-criteria-box">
          <span class="cycle-label">Tiêu chí nghiệm thu (Acceptance Criteria):</span>
          <p>${escapeHtml(imp.acceptanceCriteria || '')}</p>
        </div>
      </div>
    ` : `
      <div class="cycle-overview-card">
        <p class="caption-text">Analyzer đang đọc mã nguồn để xác định cải tiến có giá trị cao nhất trong phạm vi cho phép…</p>
      </div>
    `}

    <!-- 4-step Stepper -->
    <div class="cycle-stepper-4">
      <div class="cycle-step-item ${activeCycle.status === 'analyzing' ? 'running' : imp ? 'completed' : ''}">
        <div class="cycle-step-header">
          <span class="cycle-step-role">1. Khảo sát</span>
          <span class="status-badge ${activeCycle.status === 'analyzing' ? 'status-running' : imp ? 'status-completed' : 'status-queued'}">
            ${activeCycle.status === 'analyzing' ? 'Đang chạy' : imp ? 'Hoàn tất' : 'Chờ'}
          </span>
        </div>
        <small class="caption-text">Analyzer</small>
      </div>

      <div class="cycle-step-item ${activeCycle.status === 'planning' ? 'running' : activeCycle.plan ? 'completed' : ''}">
        <div class="cycle-step-header">
          <span class="cycle-step-role">2. Kế hoạch</span>
          <span class="status-badge ${activeCycle.status === 'planning' ? 'status-running' : activeCycle.plan ? 'status-completed' : 'status-queued'}">
            ${activeCycle.status === 'planning' ? 'Đang lập' : activeCycle.plan ? 'Hoàn tất' : 'Chờ'}
          </span>
        </div>
        <small class="caption-text">Planner</small>
      </div>

      <div class="cycle-step-item ${activeCycle.status === 'coding' ? 'running' : ['testing', 'completed', 'failed'].includes(activeCycle.status) ? 'completed' : ''}">
        <div class="cycle-step-header">
          <span class="cycle-step-role">3. Sửa mã</span>
          <span class="status-badge ${activeCycle.status === 'coding' ? 'status-running' : ['testing', 'completed', 'failed'].includes(activeCycle.status) ? 'status-completed' : 'status-queued'}">
            ${activeCycle.status === 'coding' ? 'Đang sửa' : ['testing', 'completed', 'failed'].includes(activeCycle.status) ? 'Hoàn tất' : 'Chờ'}
          </span>
        </div>
        <small class="caption-text">Coder</small>
      </div>

      <div class="cycle-step-item ${activeCycle.status === 'testing' ? 'running' : testRes?.pass ? 'completed' : activeCycle.status === 'failed' ? 'failed' : ''}">
        <div class="cycle-step-header">
          <span class="cycle-step-role">4. Nghiệm thu</span>
          <span class="status-badge ${activeCycle.status === 'testing' ? 'status-running' : testRes?.pass ? 'status-completed' : activeCycle.status === 'failed' ? 'status-failed' : 'status-queued'}">
            ${activeCycle.status === 'testing' ? 'Đang test' : testRes?.pass ? 'PASS' : activeCycle.status === 'failed' ? 'FAIL' : 'Chờ'}
          </span>
        </div>
        <small class="caption-text">Tester</small>
      </div>
    </div>

    <!-- Test Verdict Callout -->
    ${testRes ? `
      <div class="cycle-test-verdict ${testRes.pass ? 'pass' : 'fail'}">
        <strong>Kết luận nghiệm thu: ${testRes.pass ? 'VERDICT: PASS' : 'VERDICT: FAIL'}</strong>
        <p>${escapeHtml(testRes.evidence || '')}</p>
      </div>
    ` : ''}
  `;
}

function renderPastCycles(session) {
  const container = $('impPastCyclesContainer');
  const countBadge = $('completedCyclesCountBadge');
  if (!container) return;

  const pastCycles = session.cycles.filter(c => ['completed', 'failed', 'blocked'].includes(c.status));
  if (countBadge) countBadge.textContent = `${pastCycles.length} vòng`;

  if (pastCycles.length === 0) {
    container.innerHTML = `<div class="chat-empty-card"><small>Chưa có vòng nào hoàn tất.</small></div>`;
    return;
  }

  container.innerHTML = pastCycles.map(c => {
    const isPass = c.testResult?.pass;
    return `
      <div class="past-cycle-item">
        <div class="past-cycle-header">
          <span class="past-cycle-title">Vòng ${c.cycleNumber}: ${escapeHtml(c.improvement?.title || 'Khảo sát')}</span>
          <span class="status-badge ${isPass ? 'status-completed' : 'status-failed'}">
            ${isPass ? 'PASS' : 'FAIL'}
          </span>
        </div>
        <p class="caption-text">${escapeHtml(c.improvement?.problem || 'Không có đề xuất')}</p>
        <small class="caption-text">Thời gian: ${formatDateVi(c.startedAt)} - ${formatDateVi(c.finishedAt)}</small>
      </div>
    `;
  }).join('');
}

function appendImpLog(text, isError = false) {
  const consoleEl = $('impConsole');
  if (!consoleEl) return;
  const prefix = isError ? '[stderr] ' : '';
  consoleEl.textContent += `${prefix}${text}\n`;
  consoleEl.scrollTop = consoleEl.scrollHeight;

  state.impLogLineCount++;
  const badge = $('impLogCountBadge');
  if (badge) badge.textContent = `${state.impLogLineCount} dòng`;
}

function selectImprovementSession(sessionId) {
  const found = state.improvementSessions.find(s => s.id === sessionId);
  if (!found) return;

  state.selectedImprovementSession = found;
  state.impLogLineCount = 0;
  const consoleEl = $('impConsole');
  if (consoleEl) consoleEl.textContent = '';
  const badge = $('impLogCountBadge');
  if (badge) badge.textContent = '0 dòng';

  renderImprovementDetail(found);
  connectImprovementEvents(sessionId);
}

function disconnectImprovementEvents() {
  if (state.improvementStream) {
    state.improvementStream.onmessage = null;
    state.improvementStream.onerror = null;
    state.improvementStream.onopen = null;
    state.improvementStream.close();
    state.improvementStream = null;
  }
}

function connectImprovementEvents(sessionId) {
  disconnectImprovementEvents();
  const source = new EventSource(`/api/improvement-sessions/${sessionId}/events`);
  state.improvementStream = source;

  source.onopen = () => renderConnection('online', 'Local server online');
  source.onerror = () => renderConnection('reconnecting', 'Đang kết nối lại stream phiên…');
  source.onmessage = event => {
    try {
      applyImprovementEvent(JSON.parse(event.data));
    } catch {}
  };
}

function applyImprovementEvent(e) {
  const session = state.selectedImprovementSession;
  if (!session) return;
  if (e.type === 'step.log') {
    appendImpLog(e.text, e.stream === 'stderr');
    return;
  }

  if (e.type === 'snapshot') {
    state.selectedImprovementSession = e.session;
    const idx = state.improvementSessions.findIndex(s => s.id === e.session.id);
    if (idx >= 0) state.improvementSessions[idx] = e.session;
    renderImprovementDetail(e.session);
    return;
  }

  if (e.type === 'session.started') session.status = 'running';
  if (e.type === 'session.paused') session.status = 'paused';
  if (e.type === 'session.resumed') session.status = 'running';
  if (e.type === 'session.completed') {
    session.status = 'completed';
    session.stopReason = e.reason || session.stopReason;
    showToast('Phiên tự động cải tiến đã hoàn thành!', 'success');
  }
  if (e.type === 'session.failed') {
    session.status = 'failed';
    session.stopReason = e.error || session.stopReason;
    showToast(`Phiên tự động cải tiến kết thúc: ${e.error}`, 'error');
  }
  if (e.type === 'session.cancelled') {
    session.status = 'cancelled';
    showToast('Đã dừng phiên tự động cải tiến.', 'info');
  }

  if (e.type === 'cycle.started') {
    if (!session.cycles.some(c => c.id === e.cycle.id)) {
      session.cycles.push(e.cycle);
    }
    session.currentCycleId = e.cycle.id;
  }

  const activeCycle = session.cycles.find(c => c.id === e.cycleId) || session.cycles[session.cycles.length - 1];
  if (activeCycle) {
    if (e.type === 'cycle.phase_changed') {
      activeCycle.status = e.phase;
      session.phase = e.phase;
      if (Number.isInteger(e.attempt)) activeCycle.retryCount = e.attempt;
    }
    if (e.type === 'cycle.analysis_completed') activeCycle.improvement = e.improvement;
    if (e.type === 'cycle.plan_completed') activeCycle.plan = e.plan;
    if (e.type === 'cycle.completed') {
      activeCycle.status = 'completed';
      if (e.cycle) Object.assign(activeCycle, e.cycle);
    }
    if (e.type === 'cycle.failed') {
      activeCycle.status = 'failed';
      if (e.cycle) Object.assign(activeCycle, e.cycle);
    }
  }

  renderImprovementDetail(session);
}

// ==========================================================================
// DRAWER & ACCORDION TOGGLES
// ==========================================================================

function openDrawer() {
  $('sidebar')?.classList.add('is-open');
  $('drawerBackdrop')?.classList.add('is-visible');
  $('drawerToggle')?.setAttribute('aria-expanded', 'true');
}

function closeDrawer() {
  $('sidebar')?.classList.remove('is-open');
  $('drawerBackdrop')?.classList.remove('is-visible');
  $('drawerToggle')?.setAttribute('aria-expanded', 'false');
}

function toggleActivityLogs() {
  const accordion = document.querySelector('.activity-accordion');
  const wrap = $('consoleWrap');
  const btn = $('toggleLogsBtn');
  if (!wrap || !btn) return;

  const isCollapsed = wrap.classList.contains('is-collapsed');
  wrap.classList.toggle('is-collapsed', !isCollapsed);
  accordion?.classList.toggle('is-open', isCollapsed);
  btn.setAttribute('aria-expanded', isCollapsed ? 'true' : 'false');
}

function toggleImpActivityLogs() {
  const accordion = $('impActivityAccordion');
  const wrap = $('impConsoleWrap');
  const btn = $('toggleImpLogsBtn');
  if (!wrap || !btn) return;

  const isCollapsed = wrap.classList.contains('is-collapsed');
  wrap.classList.toggle('is-collapsed', !isCollapsed);
  accordion?.classList.toggle('is-open', isCollapsed);
  btn.setAttribute('aria-expanded', isCollapsed ? 'true' : 'false');
}

// ==========================================================================
// EVENT LISTENERS SETUP
// ==========================================================================

function setupEventListeners() {
  // Mobile drawer controls
  $('drawerToggle')?.addEventListener('click', openDrawer);
  $('drawerClose')?.addEventListener('click', closeDrawer);
  $('drawerBackdrop')?.addEventListener('click', closeDrawer);

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      closeDrawer();
      const dialog = $('executeDialog');
      if (dialog?.open) dialog.close('cancel');
    }
  });

  // Sidebar navigation
  $('newRun')?.addEventListener('click', showComposer);
  $('openImprovementComposerBtn')?.addEventListener('click', showImprovementComposer);
  $('backToComposer')?.addEventListener('click', showComposer);
  $('backToImpComposer')?.addEventListener('click', showImprovementComposer);

  $('historyTabRuns')?.addEventListener('click', () => switchHistoryTab('runs'));
  $('historyTabSessions')?.addEventListener('click', () => switchHistoryTab('sessions'));

  // Activity logs toggles & clears
  $('toggleLogsBtn')?.addEventListener('click', toggleActivityLogs);
  $('clearLogs')?.addEventListener('click', () => {
    const c = $('console');
    if (c) c.textContent = '';
    state.logLineCount = 0;
    const badge = $('logCountBadge');
    if (badge) badge.textContent = '0 dòng';
  });

  $('toggleImpLogsBtn')?.addEventListener('click', toggleImpActivityLogs);
  $('clearImpLogs')?.addEventListener('click', () => {
    const c = $('impConsole');
    if (c) c.textContent = '';
    state.impLogLineCount = 0;
    const badge = $('impLogCountBadge');
    if (badge) badge.textContent = '0 dòng';
  });

  $('cancelRun')?.addEventListener('click', cancelRun);
  $('workflowRisk')?.addEventListener('change', renderWorkflowAgentFields);
  $('workflowBrowserQA')?.addEventListener('change', renderWorkflowAgentFields);
  $('workflowAgents')?.addEventListener('change', checkAgentAvailability);
  $('approveWorkflowStep')?.addEventListener('click', async () => {
    const run = state.selected;
    if (!run?.pendingApproval) return;
    const button = $('approveWorkflowStep');
    button.disabled = true;
    try {
      await api(`/api/runs/${run.id}/approve`, {
        method: 'POST', body: JSON.stringify({ stepId: run.pendingApproval.stepId })
      });
    } catch (error) {
      showToast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  // Directory selection
  $('workspace')?.addEventListener('click', selectDirectory);
  $('selectDirBtn')?.addEventListener('click', selectDirectory);
  $('impWorkspace')?.addEventListener('click', selectImpDirectory);
  $('impSelectDirBtn')?.addEventListener('click', selectImpDirectory);

  // Chat mode change placeholder update
  $('chatMode')?.addEventListener('change', () => {
    const input = $('chatInput');
    const mode = $('chatMode')?.value;
    if (input) {
      input.placeholder = mode === 'execute'
        ? 'Mô tả cụ thể thay đổi bạn muốn agent thực hiện và ghi vào file…'
        : 'Thảo luận yêu cầu, phương án và rủi ro…';
    }
  });

  // Workflow Form Submit
  $('runForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSubmittingRun) return;

    const errorBanner = $('composerError');
    if (errorBanner) { errorBanner.classList.add('hidden'); errorBanner.textContent = ''; }

    const message = $('message')?.value.trim();
    const fileInput = $('runAttachments');
    const files = Array.from(fileInput?.files || []);
    const workspace = $('workspace')?.value.trim();
    const risk = $('workflowRisk')?.value;
    const initialMode = risk === 'high' || $('workflowPlanApproval')?.checked ? 'plan' : 'execute';
    const discipline = $('workflowDiscipline')?.value;
    const browserQA = $('workflowBrowserQA')?.checked;
    const agents = Object.fromEntries(Array.from(document.querySelectorAll('#workflowAgents select'), select => [select.id, select.value]));

    const validationError = !message && !files.length ? 'Nhập yêu cầu hoặc đính kèm tài liệu.'
      : files.length > 3 || files.reduce((total, file) => total + file.size, 0) > 5 * 1024 * 1024
        ? 'Chọn tối đa 3 tệp với tổng dung lượng 5 MB.' : '';
    if (validationError) {
      if (errorBanner) { errorBanner.textContent = validationError; errorBanner.classList.remove('hidden'); }
      return;
    }

    if (initialMode === 'execute') {
      const confirmed = await confirmExecution(
        'Cho phép sửa workspace?',
        'Coder sẽ bắt đầu sửa workspace sau khi Planner hoàn thành kế hoạch.'
      );
      if (!confirmed) return;
    }

    const submitBtn = $('submitRun');
    state.isSubmittingRun = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.classList.add('is-loading'); }

    try {
      const attachments = await Promise.all(files.map(readRunAttachment));
      const run = await api('/api/runs', {
        method: 'POST',
        body: JSON.stringify({ workspace, message, initialMode, agents, attachments, profile: 'AUTO', risk, discipline, browserQA })
      });
      state.runs.unshift(run);
      $('message').value = '';
      if (fileInput) fileInput.value = '';
      selectRun(run.id);
      showToast('Đã khởi tạo workflow thành công!', 'success');
    } catch (err) {
      if (errorBanner) { errorBanner.textContent = err.message; errorBanner.classList.remove('hidden'); }
      showToast(err.message, 'error');
    } finally {
      state.isSubmittingRun = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.classList.remove('is-loading'); }
    }
  });

  // Chat Form Submit
  $('chatForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSendingChat || !state.selected) return;

    const input = $('chatInput');
    const modeSelect = $('chatMode');
    const roleSelect = $('chatRole');
    const submitBtn = $('chatSubmit');

    const message = input?.value.trim();
    let mode = modeSelect?.value || 'discuss';
    const role = roleSelect?.value;
    if (!message || !role) return;

    const naturalApproval = isNaturalApproval(message);
    if ((mode === 'discuss' && naturalApproval) || mode === 'execute') {
      const confirmed = await confirmExecution(
        'Cho phép agent sửa workspace?',
        'Bạn chuẩn bị gửi lệnh ở chế độ <strong>Thực thi (Execute)</strong>. Agent được phép sửa file và chạy lệnh trong workspace.'
      );
      if (!confirmed) return;
      mode = 'execute';
    }

    state.isSendingChat = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.classList.add('is-loading'); }

    try {
      await api(`/api/runs/${state.selected.id}/chat`, {
        method: 'POST',
        body: JSON.stringify({ role, mode, message })
      });
      if (input) input.value = '';
      if (modeSelect) modeSelect.value = 'discuss';
    } catch (error) {
      appendLog(error.message, true);
      showToast(error.message, 'error');
    } finally {
      state.isSendingChat = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.classList.remove('is-loading'); }
    }
  });

  // Continuous Improvement Session Form Submit
  $('improvementForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    if (state.isSubmittingImprovement) return;

    const errorBanner = $('impComposerError');
    if (errorBanner) { errorBanner.classList.add('hidden'); errorBanner.textContent = ''; }

    const workspace = $('impWorkspace')?.value.trim();
    const maxCyclesRadio = document.querySelector('input[name="maxCyclesChoice"]:checked');
    const maxCycles = parseInt(maxCyclesRadio?.value || '5', 10);

    const checkedScopes = Array.from(document.querySelectorAll('input[name="impScope"]:checked')).map(cb => cb.value);
    const scope = checkedScopes.length > 0 ? checkedScopes : ['ui', 'functionality', 'workflow', 'code_quality'];

    const agents = {
      planner: $('impPlanner')?.value,
      coder: $('impCoder')?.value,
      tester: $('impTester')?.value
    };

    const confirmed = await confirmExecution(
      'Bật phiên tự động cải tiến?',
      `Hệ thống sẽ chạy lặp lại tối đa <strong>${maxCycles} vòng</strong>. Trong mỗi vòng, Coder có quyền sửa mã nguồn để hiện thực hóa cải tiến đã được Analyzer & Planner xác nhận.`
    );
    if (!confirmed) return;

    const submitBtn = $('startImprovementBtn');
    state.isSubmittingImprovement = true;
    if (submitBtn) { submitBtn.disabled = true; submitBtn.classList.add('is-loading'); }

    try {
      const session = await api('/api/improvement-sessions', {
        method: 'POST',
        body: JSON.stringify({ workspace, maxCycles, scope, agents })
      });
      state.improvementSessions.unshift(session);
      selectImprovementSession(session.id);
      showToast('Đã kích hoạt phiên tự động cải tiến!', 'success');
    } catch (err) {
      if (errorBanner) { errorBanner.textContent = err.message; errorBanner.classList.remove('hidden'); }
      showToast(err.message, 'error');
    } finally {
      state.isSubmittingImprovement = false;
      if (submitBtn) { submitBtn.disabled = false; submitBtn.classList.remove('is-loading'); }
    }
  });

  // Improvement Session Controls (Pause, Resume, Cancel)
  $('impPauseBtn')?.addEventListener('click', async () => {
    const session = state.selectedImprovementSession;
    if (!session) return;
    try {
      await api(`/api/improvement-sessions/${session.id}/pause`, { method: 'POST', body: '{}' });
      showToast('Đã gửi yêu cầu tạm dừng phiên.', 'info');
    } catch (err) { showToast(err.message, 'error'); }
  });

  $('impResumeBtn')?.addEventListener('click', async () => {
    const session = state.selectedImprovementSession;
    if (!session) return;
    const confirmed = await confirmExecution('Tiếp tục phiên?', 'Phiên tự động cải tiến sẽ tiếp tục chu kỳ hiện tại.');
    if (!confirmed) return;
    try {
      await api(`/api/improvement-sessions/${session.id}/resume`, { method: 'POST', body: '{}' });
      showToast('Đã tiếp tục phiên.', 'info');
    } catch (err) { showToast(err.message, 'error'); }
  });

  $('impCancelBtn')?.addEventListener('click', async () => {
    const session = state.selectedImprovementSession;
    if (!session) return;
    const confirmed = await confirmExecution('Dừng hẳn phiên cải tiến?', 'Hành động này sẽ ngắt toàn bộ các agent đang chạy trong phiên này.');
    if (!confirmed) return;
    try {
      await api(`/api/improvement-sessions/${session.id}/cancel`, { method: 'POST', body: '{}' });
      showToast('Đã dừng phiên.', 'info');
    } catch (err) { showToast(err.message, 'error'); }
  });
}

async function selectDirectory() {
  const input = $('workspace');
  const btn = $('selectDirBtn');
  if (!input || state.isSelectingDirectory) return;

  const oldPath = input.value;
  state.isSelectingDirectory = true;
  input.classList.add('is-loading');
  if (btn) btn.disabled = true;

  try {
    const res = await api('/api/select-directory', { method: 'POST', body: '{}' });
    if (res.path) { input.value = res.path; showToast('Đã chọn thư mục workspace.', 'info'); }
  } catch (err) {
    input.value = oldPath; showToast(err.message, 'error');
  } finally {
    state.isSelectingDirectory = false;
    input.classList.remove('is-loading');
    if (btn) btn.disabled = false;
  }
}

async function selectImpDirectory() {
  const input = $('impWorkspace');
  const btn = $('impSelectDirBtn');
  if (!input || state.isSelectingDirectory) return;

  const oldPath = input.value;
  state.isSelectingDirectory = true;
  input.classList.add('is-loading');
  if (btn) btn.disabled = true;

  try {
    const res = await api('/api/select-directory', { method: 'POST', body: '{}' });
    if (res.path) { input.value = res.path; showToast('Đã chọn thư mục workspace.', 'info'); }
  } catch (err) {
    input.value = oldPath; showToast(err.message, 'error');
  } finally {
    state.isSelectingDirectory = false;
    input.classList.remove('is-loading');
    if (btn) btn.disabled = false;
  }
}

// Bootstrap Application
async function boot() {
  setupEventListeners();

  try {
    renderConnection('reconnecting', 'Đang tải dữ liệu…');
    const data = await api('/api/bootstrap');
    state.agents = data.agents || {};
    state.workflowProfiles = data.workflowProfiles || {};
    for (const id of ['workspace', 'impWorkspace']) {
      const field = $(id);
      if (field && !field.value) field.value = data.defaultWorkspace || '';
    }
    state.runs = data.runs || [];
    state.improvementSessions = data.improvementSessions || [];

    ['impPlanner', 'impCoder', 'impTester'].forEach(id => {
      const select = $(id);
      if (select) {
        const role = id.replace('imp', '').toLowerCase();
        const defaultChoice = role === 'coder' ? 'codex' : role === 'planner' ? 'antigravity' : 'codex';
        select.innerHTML = agentOptions(defaultChoice);
      }
    });

    renderWorkflowAgentFields();
    renderRuns();
    renderImprovementHistory();
    renderConnection('online', 'Local server online');
  } catch (err) {
    renderConnection('offline', 'Mất kết nối máy chủ');
    showToast(`Không thể kết nối đến máy chủ: ${err.message}`, 'error');
  }
}

// Start application if in browser
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', boot);
}

// Module export for Node testing environments
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    STATUS_LABELS,
    STEP_STATUS_LABELS,
    SESSION_STATUS_LABELS,
    CYCLE_PHASE_LABELS,
    ROLE_LABELS,
    escapeHtml,
    formatDateVi,
    isNaturalApproval
  };
}
