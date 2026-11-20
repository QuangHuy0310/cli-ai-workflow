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
  awaiting_approval: { label: 'Chờ duyệt kế hoạch', class: 'status-waiting' },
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

const ROLE_LABELS = {
  planner: { name: 'Planner', action: 'Lập kế hoạch' },
  coder: { name: 'Coder', action: 'Thực thi mã nguồn' },
  tester: { name: 'Tester', action: 'Nghiệm thu độc lập' }
};

// ==========================================================================
// STATE MANAGEMENT
// ==========================================================================

const state = {
  agents: {},
  runs: [],
  selected: null,
  stream: null,
  isSubmittingRun: false,
  isSendingChat: false,
  isSelectingDirectory: false,
  retryingStepIds: new Set(),
  activeOutputStepId: null,
  logLineCount: 0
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
  const normalized = (text || '').trim();
  return /^(hãy\s+)?(thực\s*thi|triển\s*khai|bắt\s*đầu\s*làm|tiến\s*hành|execute|implement)(\s+(đi|ngay|kế\s*hoạch))?[.!]?$/i.test(normalized);
}

// ==========================================================================
// API & NETWORK CALLS
// ==========================================================================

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

  setTimeout(() => {
    toast.remove();
  }, 4000);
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

    const onClose = () => {
      cleanUp(dialog.returnValue === 'confirm');
    };

    dialog.addEventListener('close', onClose, { once: true });

    if (cancelBtn) {
      cancelBtn.onclick = () => {
        dialog.close('cancel');
      };
    }

    if (confirmBtn) {
      confirmBtn.onclick = () => {
        dialog.close('confirm');
      };
    }

    dialog.showModal();
    if (cancelBtn) {
      cancelBtn.focus();
    }
  });
}

// ==========================================================================
// RENDERERS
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

  if (badge) {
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

  const selectedAgents = [
    $('planner')?.value,
    $('coder')?.value,
    $('tester')?.value
  ].filter(Boolean);

  const unavailable = selectedAgents
    .map(id => state.agents[id])
    .filter(a => a && !a.available);

  if (unavailable.length > 0) {
    const names = unavailable.map(a => a.label || a.id).join(', ');
    banner.textContent = `Lưu ý: Agent [${names}] chưa được phát hiện trong hệ thống. Workflow có thể gặp lỗi nếu khởi chạy.`;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    banner.textContent = '';
  }
}

function renderDetailHeader(run) {
  if (!run) return;

  const statusMeta = STATUS_LABELS[run.status] || { label: run.status, class: 'status-queued' };
  const runStatus = $('runStatus');
  if (runStatus) {
    runStatus.className = `status-badge ${statusMeta.class}`;
    runStatus.textContent = statusMeta.label;
  }

  const runTitle = $('runTitle');
  if (runTitle) {
    runTitle.textContent = run.title || 'Workflow không tên';
  }

  const runMeta = $('runMeta');
  if (runMeta) {
    runMeta.textContent = `${run.workspace} · Khởi tạo lúc: ${formatDateVi(run.createdAt)}`;
  }

  // Cancel button is ONLY shown when run is active (queued or running)
  const cancelBtn = $('cancelRun');
  if (cancelBtn) {
    const isCancellable = ['queued', 'running'].includes(run.status);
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

/**
 * Render trực tiếp kết quả/kế hoạch từ step.output
 * Giúp người dùng đọc ngay kế hoạch của Planner hoặc kết quả của Coder mà không cần mở log.
 */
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

  // Mặc định chọn step hoàn thành mới nhất có output
  if (!state.activeOutputStepId || !stepsWithOutput.some(s => s.id === state.activeOutputStepId)) {
    state.activeOutputStepId = stepsWithOutput[stepsWithOutput.length - 1].id;
  }

  // Render tabs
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

  // Hiển thị nội dung output của step đang active
  const activeStep = stepsWithOutput.find(s => s.id === state.activeOutputStepId) || stepsWithOutput[0];
  contentContainer.textContent = activeStep.output;
}

function renderChat(run) {
  const chatMessages = $('chatMessages');
  const chatRole = $('chatRole');
  if (!chatMessages || !run) return;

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

function renderLogs() {
  const consoleEl = $('console');
  if (!consoleEl) return;

  if (consoleEl.textContent.trim() === '') {
    consoleEl.textContent = 'Đang đợi sự kiện phát từ server…\n';
  }
}

function appendLog(text, isError = false) {
  const consoleEl = $('console');
  if (!consoleEl) return;

  const prefix = isError ? '[stderr] ' : '';
  consoleEl.textContent += `${prefix}${text}\n`;
  consoleEl.scrollTop = consoleEl.scrollHeight;

  state.logLineCount++;
  const badge = $('logCountBadge');
  if (badge) {
    badge.textContent = `${state.logLineCount} dòng`;
  }
}

function renderDetail() {
  const run = state.selected;
  if (!run) return;

  $('composer')?.classList.add('hidden');
  $('detail')?.classList.remove('hidden');

  renderDetailHeader(run);
  renderPipeline(run);
  renderStepOutputs(run);
  renderChat(run);
  renderRuns();
}

function showComposer() {
  disconnectRunEvents();
  state.selected = null;
  state.activeOutputStepId = null;

  $('detail')?.classList.add('hidden');
  $('composer')?.classList.remove('hidden');

  const composerError = $('composerError');
  if (composerError) {
    composerError.classList.add('hidden');
    composerError.textContent = '';
  }

  renderRuns();
}

// ==========================================================================
// SSE STREAM LIFECYCLE
// ==========================================================================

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

  source.onopen = () => {
    renderConnection('online', 'Local server online');
  };

  source.onerror = () => {
    renderConnection('reconnecting', 'Đang kết nối lại stream…');
  };

  source.onmessage = event => {
    try {
      const data = JSON.parse(event.data);
      applyEvent(data);
    } catch {
      // Ignored malformed JSON
    }
  };
}

function applyEvent(e) {
  const run = state.selected;
  if (!run) return;

  if (e.type === 'snapshot') {
    state.selected = e.run;
    const idx = state.runs.findIndex(r => r.id === e.run.id);
    if (idx >= 0) {
      state.runs[idx] = e.run;
    }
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
    const statusMeta = STATUS_LABELS[run.status];
    if (statusMeta) {
      announceToScreenReader(`Workflow chuyển sang trạng thái: ${statusMeta.label}`);
    }
  }

  const step = run.steps?.find(s => s.id === e.stepId);
  if (step) {
    if (e.type === 'step.started') {
      step.status = 'running';
      announceToScreenReader(`Bắt đầu giai đoạn ${step.role}`);
    }
    if (e.type === 'step.completed') {
      step.status = 'completed';
      step.output = e.output;
      step.sessionId = e.sessionId || step.sessionId;
      state.activeOutputStepId = step.id;
      announceToScreenReader(`Giai đoạn ${step.role} hoàn thành`);
    }
    if (e.type === 'step.failed') {
      step.status = 'failed';
      announceToScreenReader(`Giai đoạn ${step.role} thất bại`);
    }
  }

  if (e.type === 'chat.message') {
    run.chat = run.chat || [];
    run.chat.push(e.message);
  }

  if (e.type === 'workflow.handoff') {
    appendLog(`[handoff] ${e.from} → ${e.to}`);
  }

  if (e.type === 'skill.selected') {
    appendLog(`[design skill] ${e.skill}`);
  }

  if (e.type === 'run.planned') {
    appendLog('[plan] Kế hoạch đã hoàn thành và đang chờ bạn xem xét duyệt.');
  }

  if (e.type === 'step.log') {
    appendLog(e.text, e.stream === 'stderr');
  }

  if (e.type === 'run.failed') {
    appendLog(e.error, true);
    showToast(`Workflow thất bại: ${e.error}`, 'error');
  }

  if (e.type === 'run.completed') {
    showToast('Workflow đã hoàn thành xuất sắc!', 'success');
  }

  renderDetail();
}

function selectRun(runId) {
  const found = state.runs.find(r => r.id === runId);
  if (!found) return;

  state.selected = found;
  state.logLineCount = 0;

  const consoleEl = $('console');
  if (consoleEl) {
    consoleEl.textContent = '';
  }

  const badge = $('logCountBadge');
  if (badge) {
    badge.textContent = '0 dòng';
  }

  renderDetail();
  connectRunEvents(runId);
}

// ==========================================================================
// ACTIONS (RETRY, CANCEL, DIRECTORY SELECTION, SUBMIT)
// ==========================================================================

async function retryStep(stepId) {
  if (!state.selected || state.retryingStepIds.has(stepId)) return;

  state.retryingStepIds.add(stepId);
  renderPipeline(state.selected);

  try {
    await api(`/api/runs/${state.selected.id}/steps/${stepId}/retry`, {
      method: 'POST',
      body: '{}'
    });
    appendLog('[workflow] Đang chạy lại bước thất bại và các bước tiếp theo…');
    showToast('Đang chạy lại bước thất bại…', 'info');
  } catch (error) {
    appendLog(error.message, true);
    showToast(error.message, 'error');
  } finally {
    state.retryingStepIds.delete(stepId);
    if (state.selected) {
      renderPipeline(state.selected);
    }
  }
}

async function cancelRun() {
  if (!state.selected) return;

  const cancelBtn = $('cancelRun');
  if (cancelBtn) {
    cancelBtn.disabled = true;
  }

  try {
    await api(`/api/runs/${state.selected.id}/cancel`, {
      method: 'POST',
      body: '{}'
    });
    showToast('Đã gửi yêu cầu dừng workflow.', 'info');
  } catch (error) {
    showToast(error.message, 'error');
  } finally {
    if (cancelBtn) {
      cancelBtn.disabled = false;
    }
  }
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
    const res = await api('/api/select-directory', {
      method: 'POST',
      body: '{}'
    });
    if (res.path) {
      input.value = res.path;
      showToast('Đã chọn thư mục workspace.', 'info');
    }
  } catch (err) {
    input.value = oldPath;
    showToast(err.message, 'error');
  } finally {
    state.isSelectingDirectory = false;
    input.classList.remove('is-loading');
    if (btn) btn.disabled = false;
  }
}

// ==========================================================================
// MOBILE DRAWER
// ==========================================================================

function openDrawer() {
  const sidebar = $('sidebar');
  const backdrop = $('drawerBackdrop');
  const toggle = $('drawerToggle');

  if (sidebar) sidebar.classList.add('is-open');
  if (backdrop) backdrop.classList.add('is-visible');
  if (toggle) toggle.setAttribute('aria-expanded', 'true');
}

function closeDrawer() {
  const sidebar = $('sidebar');
  const backdrop = $('drawerBackdrop');
  const toggle = $('drawerToggle');

  if (sidebar) sidebar.classList.remove('is-open');
  if (backdrop) backdrop.classList.remove('is-visible');
  if (toggle) toggle.setAttribute('aria-expanded', 'false');
}

// ==========================================================================
// ACTIVITY LOG COLLAPSIBLE TOGGLE
// ==========================================================================

function toggleActivityLogs() {
  const accordion = document.querySelector('.activity-accordion');
  const wrap = $('consoleWrap');
  const btn = $('toggleLogsBtn');
  if (!wrap || !btn) return;

  const isCollapsed = wrap.classList.contains('is-collapsed');

  if (isCollapsed) {
    wrap.classList.remove('is-collapsed');
    if (accordion) accordion.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
  } else {
    wrap.classList.add('is-collapsed');
    if (accordion) accordion.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
  }
}

// ==========================================================================
// EVENT LISTENERS & BOOTSTRAP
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
      if (dialog?.open) {
        dialog.close('cancel');
      }
    }
  });

  // Navigation
  $('newRun')?.addEventListener('click', showComposer);
  $('backToComposer')?.addEventListener('click', showComposer);

  // Activity logs toggle & clear
  $('toggleLogsBtn')?.addEventListener('click', toggleActivityLogs);
  $('clearLogs')?.addEventListener('click', () => {
    const c = $('console');
    if (c) c.textContent = '';
    state.logLineCount = 0;
    const badge = $('logCountBadge');
    if (badge) badge.textContent = '0 dòng';
  });

  $('cancelRun')?.addEventListener('click', cancelRun);

  // Directory selection
  $('workspace')?.addEventListener('click', selectDirectory);
  $('selectDirBtn')?.addEventListener('click', selectDirectory);

  // Agent role changes -> warn if unavailable
  ['planner', 'coder', 'tester'].forEach(role => {
    $(role)?.addEventListener('change', checkAgentAvailability);
  });

  // Segmented mode selector change synchronization
  document.querySelectorAll('input[name="modeChoice"]').forEach(radio => {
    radio.addEventListener('change', () => {
      const select = $('initialMode');
      if (select) select.value = radio.value;
    });
  });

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
    if (errorBanner) {
      errorBanner.classList.add('hidden');
      errorBanner.textContent = '';
    }

    const message = $('message')?.value.trim();
    const workspace = $('workspace')?.value.trim();
    const initialMode = $('initialMode')?.value || 'plan';
    const agents = {
      planner: $('planner')?.value,
      coder: $('coder')?.value,
      tester: $('tester')?.value
    };

    if (!message) {
      if (errorBanner) {
        errorBanner.textContent = 'Vui lòng nhập yêu cầu dự án.';
        errorBanner.classList.remove('hidden');
      }
      return;
    }

    // Safety check: Execute mode requires confirmation
    if (initialMode === 'execute') {
      const confirmed = await confirmExecution(
        'Bắt đầu chế độ Plan & Execute?',
        'Bạn đã chọn chế độ <strong>Plan & Execute</strong>. Sau khi Planner lên kế hoạch xong, workflow sẽ tự động chuyển sang Coder để sửa workspace.'
      );
      if (!confirmed) return;
    }

    const submitBtn = $('submitRun');
    state.isSubmittingRun = true;
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('is-loading');
    }

    try {
      const run = await api('/api/runs', {
        method: 'POST',
        body: JSON.stringify({ workspace, message, initialMode, agents })
      });
      state.runs.unshift(run);
      $('message').value = '';
      selectRun(run.id);
      showToast('Đã khởi tạo workflow thành công!', 'success');
    } catch (err) {
      if (errorBanner) {
        errorBanner.textContent = err.message;
        errorBanner.classList.remove('hidden');
      }
      showToast(err.message, 'error');
    } finally {
      state.isSubmittingRun = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove('is-loading');
      }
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

    // Safety check: if user naturally approved or chose execute mode, confirm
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
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.classList.add('is-loading');
    }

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
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.classList.remove('is-loading');
      }
    }
  });
}

// Bootstrap Application
async function boot() {
  setupEventListeners();

  try {
    renderConnection('reconnecting', 'Đang tải dữ liệu…');
    const data = await api('/api/bootstrap');
    state.agents = data.agents || {};
    state.runs = data.runs || [];

    // Populate role selectors with default selections
    ['planner', 'coder', 'tester'].forEach(role => {
      const select = $(role);
      if (select) {
        const defaultChoice = role === 'coder' ? 'codex' : role === 'planner' ? 'antigravity' : 'codex';
        select.innerHTML = agentOptions(defaultChoice);
      }
    });

    checkAgentAvailability();
    renderRuns();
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
    ROLE_LABELS,
    escapeHtml,
    formatDateVi,
    isNaturalApproval
  };
}
