/* Separate staff origin. Never persist the console, tickets or event rows. */
(() => {
  'use strict';
  const root = document.getElementById('console');
  const find = selector => root.querySelector(selector);
  const roles = {
    security: ['安全管理', '核对校方工单，审批权限或处理账号变化。'],
    audit: ['授权审计', '查询授权事件，导出前须由安全管理员另行批准。'],
    ops: ['服务运维', '查看服务状态，维护对外显示的服务公告。']
  };
  const actions = {
    approve_role: ['审批角色申请', '在独立渠道核对原申请的受益人、角色和到期日。不能审批自己申请或受益的工单。'],
    request_role: ['申请后台角色', '仅限获授权的部门负责人提交。另一位安全管理员审批后生效。'],
    approve_export: ['审批审计导出', '核对导出用途和范围。批准后仅原申请人可凭工单导出一次。'],
    recover: ['恢复多因素认证', '请先经校方独立渠道核实本人并撤销旧因素。目标账号须重新绑定后完成多因素认证。'],
    block: ['封禁账号', '立即终止指定范围内的会话。只有明确批准全域封禁的工单才能选择两个账号域。'],
    unblock: ['解除人工封禁', '不解除校方停用或已注销状态。重新登录时仍须核验资格。'],
    revoke: ['撤销后台权限', '立即撤销后台权限、会话和待处理工单，不影响学生身份。'],
    offboard: ['注销离职人员后台账号', '后台账号将关闭，全部后台会话失效。学生身份不受影响。']
  };
  const cancel = '已停止显示后台内容。';
  const ticket = '<label>工单编号<input name="ticket" required maxlength="96" pattern="[a-zA-Z0-9_\\-]{1,96}" placeholder="填写核准的工单编号"></label>';
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('jwx-campus') : null;
  let session = null, controller = new AbortController(), busy = false, checking = false;
  let clockStart = 0, nextPoll = 0;
  const now = () => session.now + Math.floor((performance.now() - clockStart) / 1000);

  function clear(message, retry = false) {
    controller.abort();
    controller = new AbortController();
    busy = checking = false;
    session = null;
    root.innerHTML = '<section class="gate"><h1>交我心 · 管理后台</h1><p role="alert"></p><a href="/">返回登录入口</a></section>';
    find('p').textContent = message;
    if (retry) {
      const button = document.createElement('button');
      button.textContent = '重新核验';
      button.onclick = refresh;
      find('section').append(button);
    }
  }

  const request = async (path, body) => {
    const signal = controller.signal;
    const options = {signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error'};
    if (body !== undefined) {
      options.method = 'POST';
      options.headers = {'Content-Type': 'application/json', 'X-CSRF-Token': session.csrf};
      options.body = JSON.stringify(body);
    }
    const response = await fetch(path, options);
    const result = await response.json().catch(() => null);
    signal.throwIfAborted();
    if (!response.ok || !result) throw Object.assign(new Error(), {status: response.status});
    return result;
  };

  function tick() {
    if (!session) return;
    const left = Math.min(session.idle, session.absolute, session.expires) - now();
    if (left <= 0) {
      clear('后台会话已到期，请重新登录。');
      return;
    }
    const final = session.absolute <= session.idle || session.expires < session.idle;
    const seconds = Math.ceil(left);
    const countdown = Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
    const warning = find('#deadline');
    warning.hidden = left > 300 && !session.warning;
    const text = left <= 300
      ? (final ? '本次会话不可续期，请及时完成操作。' : '即将因空闲退出。') + '剩余 ' + countdown
      : '校方资格同步暂时中断，会话最早可能在 ' + formatTime(session.warning) + ' 结束。';
    if (warning.textContent !== text && !warning.hidden) find('#remaining').textContent = text;
    find('#renew').hidden = final || left > 300;
    if (performance.now() >= nextPoll && !busy && !checking) void refresh();
  }

  async function refresh() {
    if (checking || document.hidden) return false;
    const signal = controller.signal;
    checking = true;
    try {
      const value = await request('/api/session');
      if (signal.aborted) return false;
      if (value.domain !== 'admin' || !value.authenticated || !value.actor || !value.csrf ||
          !Object.hasOwn(roles, value.role) ||
          ![value.now, value.idle, value.absolute, value.expires].every(Number.isFinite) ||
          (session && (value.actor !== session.actor || value.role !== session.role || value.csrf !== session.csrf))) {
        clear('后台身份未核实或已变更，请重新进入。');
        return false;
      }
      const first = !session;
      session = value;
      clockStart = performance.now();
      nextPoll = clockStart + 15000;
      if (first) mount();
      tick();
      return !signal.aborted;
    } catch (error) {
      if (!signal.aborted) clear('无法核验后台会话。请检查网络后重试。', true);
      return false;
    } finally {
      if (!signal.aborted) checking = false;
    }
  }

  function setMessage(text, error = false) {
    const box = find('#feedback');
    if (!box) return;
    box.classList.toggle('bad', error);
    box.textContent = text;
    if (text) box.scrollIntoView({block: 'nearest'});
  }

  const formatTime = seconds => new Date(Number(seconds) * 1000).toLocaleString('zh-CN', {hour12: false});
  function mount() {
    const [name, caption] = roles[session.role];
    root.innerHTML = `<header><div class="bar">
      <div class="brand"><svg viewBox="0 0 44 44" aria-hidden="true"><rect width="44" height="44" rx="14" fill="#165e58"/>
        <path fill="#fff" d="M22 35C16 30 6 23 7 15C8 8 17 7 22 14C27 7 36 8 37 15C38 23 28 30 22 35Z"/>
        <path d="M8 21h8l3-5 5 10 3-5h9" fill="none" stroke="#165e58" stroke-width="2"/></svg>交我心
        <span>管理后台</span></div>
      <button id="logout" class="plain">退出后台</button>
    </div></header>
    <div class="workspace">
      <p id="preview" hidden>本机联调 · 仅使用虚构身份和测试工单</p>
      <div id="deadline" hidden><span id="remaining" role="status"></span><button id="renew">继续使用</button></div>
      <section class="heading"><div><h1></h1><p></p></div>
        <details><summary>我的后台编号</summary><code></code></details>
      </section>
      <div id="surface"></div>
      <p id="feedback" role="status" tabindex="-1"></p>
      <footer>本区域只处理后台管理事务，无法查看学生心理档案。操作将留痕。</footer>
    </div>
    <dialog aria-labelledby="confirm-title"><form method="dialog">
      <h2 id="confirm-title">确认操作</h2><p></p>
      <div class="buttons"><button class="plain" value="cancel" autofocus>取消</button>
        <button value="accept" id="approve">确认提交</button></div>
    </form></dialog>`;
    find('h1').textContent = name;
    find('.heading p').textContent = caption;
    find('code').textContent = session.actor;
    find('#preview').hidden = !session.preview;
    find('#logout').onclick = signOut;
    find('#renew').onclick = () => void run('/api/renew', {}, () => setMessage('空闲期限已更新。'));
    if (session.role === 'security') security();
    else if (session.role === 'audit') audit();
    else operations();
  }

  function review(text, approve) {
    const dialog = find('dialog');
    find('dialog p').textContent = text;
    dialog.returnValue = '';
    dialog.onclose = () => {
      if (dialog.isConnected && dialog.returnValue === 'accept' && session) approve();
    };
    dialog.showModal();
  }

  async function run(path, body, apply) {
    if (!session || busy || checking) {
      if (checking) setMessage('正在核实会话，请稍后再试。');
      return;
    }
    const signal = controller.signal;
    busy = true;
    setMessage('');
    find('#surface').inert = true;
    find('#renew').disabled = true;
    try {
      const result = await request(path, body);
      if (signal.aborted || !await refresh() || signal.aborted) return;
      apply(result);
    } catch (error) {
      if (signal.aborted) return;
      if (error.status === 401) clear('后台会话失效，请重新登录。');
      else if (!error.status) clear('网络中断，无法确认操作结果。请重新核实后再操作。', true);
      else if (await refresh() && !signal.aborted) {
        const messages = {403: '操作未获授权。请核对工单、角色、范围及有效期。', 429: '操作频繁，请稍后再试。'};
        setMessage(messages[error.status] || '操作未完成，请查看工单状态并核实输入。', true);
      }
    } finally {
      if (!signal.aborted) {
        busy = false;
        find('#surface').inert = false;
        find('#renew').disabled = false;
      }
    }
  }

  async function signOut() {
    if (!session) return;
    const {preview,loginOrigin}=session;
    controller.abort();
    controller = new AbortController();
    const signal = controller.signal;
    root.innerHTML = '<p class="gate" role="status">正在退出管理后台…</p>';
    const logout = request('/auth/logout', {});
    busy = true;
    session = null;
    channel?.postMessage('reset');
    try {
      const {redirect} = await logout;
      if (signal.aborted) return;
      const target = new URL(redirect, location.origin);
      const local=preview && target.origin==='http://127.0.0.1:'+location.port;
      if (!redirect || target.username || target.password ||
          (target.origin !== location.origin && (target.origin !== loginOrigin ||
            (!local && target.protocol !== 'https:')))) throw new Error();
      location.replace(target.href);
    } catch {
      if (!signal.aborted) clear('未能确认退出，请重新核实。共用设备上请关闭所有浏览器窗口。', true);
    }
  }

  function security() {
    find('#surface').innerHTML = `<section class="panel">
      <h2>处理工单</h2>
      <form id="staff" autocomplete="off">
        <div class="pair"><label>操作类型<select id="operation"></select></label>${ticket}</div>
        <p class="hint"></p>
        <div id="extra"></div>
        <button type="submit">核对并提交</button>
      </form></section>`;
    const form = find('#staff'), select = find('#operation');
    for (const [value, [label]] of Object.entries(actions)) select.add(new Option(label, value));
    const fields = () => {
      const action = select.value;
      find('.hint').textContent = actions[action][1];
      let controls = action.startsWith('approve_') ? '' :
        '<label>目标账号的匿名编号<input name="subject" required pattern="[a-f0-9]{64}" minlength="64" maxlength="64" placeholder="只填写身份映射后的 64 位编号"></label>';
      if (action === 'request_role') controls += `<div class="pair">
        <label>角色范围<select name="role"><option value="ops">运维 · 服务配置</option>
        <option value="audit">审计 · 授权事件</option><option value="security">安全 · 账号权限</option></select></label>
        <label>授权截止时间（设备本地时间）<input name="until" type="datetime-local" required></label></div>`;
      if (['block', 'unblock'].includes(action)) controls += `<label>影响范围<select name="domain" required>
        <option value="">请选择范围</option><option value="admin">仅后台域</option>
        <option value="student">仅学生域</option><option value="all">学生及后台两个域</option></select></label>`;
      if (action === 'recover') controls += '<label class="verify"><input name="verified" type="checkbox" required>已独立核验本人并确认旧认证因素已撤销</label>';
      find('#extra').innerHTML = controls;
    };
    select.onchange = () => {form.elements.ticket.value = ''; fields(); setMessage('');};
    fields();
    form.onsubmit = event => {
      event.preventDefault();
      const action = select.value, data = Object.fromEntries(new FormData(form));
      if (data.verified) data.verified = true;
      if (data.until) {
        data.until = new Date(data.until).getTime() / 1000;
        if (!(data.until > now())) return setMessage('请选择将来的截止时间。', true);
      }
      const lines = [actions[action][0], '工单 ' + data.ticket];
      if (data.subject) lines.push('目标编号 ' + data.subject);
      if (data.role) lines.push(form.elements.role.selectedOptions[0].text, formatTime(data.until));
      if (data.domain) lines.push(form.elements.domain.selectedOptions[0].text);
      lines.push(actions[action][1]);
      review(lines.join('\n'), () => void run('/api/admin/action', {action, data}, result => {
        form.reset();
        fields();
        setMessage(result.pending ? '申请已提交，等待其他安全管理员核准。' : '操作已完成。');
      }));
    };
  }

  const eventFields = ['time', 'actor', 'event', 'result', 'trace', 'ticket'];
  function audit() {
    find('#surface').innerHTML = `<section class="panel">
      <div class="toolbar"><h2>审计事件</h2><button id="load">查询记录</button></div>
      <div id="events"><p>点「查询记录」查看已授权的事件。</p></div>
    </section>
    <section class="panel">
      <h2>申请与导出</h2><p>先申请，其他安全管理员批准后，凭原工单在有效期内导出一次。</p>
      <form id="export" autocomplete="off">${ticket}<div class="buttons">
        <button value="request">申请导出</button>
        <button value="download" class="plain">导出已批准记录</button></div>
      </form></section>`;
    find('#load').onclick = () => void run('/api/admin/audit', {}, ({events}) => {
      const area = find('#events');
      if (!events.length) {
        area.textContent = '没有可显示的授权事件。';
        return;
      }
      area.innerHTML = '<div class="table-scroll" role="region" aria-label="授权事件" tabindex="0"><table><thead><tr>' +
        '<th>时间</th><th>操作者编号</th><th>事件</th><th>结果</th><th>追踪号</th><th>工单</th></tr></thead><tbody></tbody></table></div>';
      const tbody = find('tbody');
      for (const item of events) {
        const row = tbody.insertRow();
        for (const key of eventFields) {
          const cell = row.insertCell();
          cell.textContent = key === 'time' ? formatTime(item.time) : String(item[key] || '—');
        }
      }
    });
    const form = find('#export');
    form.onsubmit = event => {
      event.preventDefault();
      const data = {ticket: form.elements.ticket.value};
      if (event.submitter?.value !== 'download') {
        void run('/api/admin/action', {action: 'request_export', data}, () => {
          setMessage('申请已提交，等待安全管理员批准。');
        });
        return;
      }
      review('即将使用工单 ' + data.ticket + ' 的一次性授权。导出文件含审计信息，请妥善保管并按规定清理。', () => {
        void run('/api/admin/audit', data, ({events}) => {
          const bytes = JSON.stringify(events, eventFields, 2);
          const link = document.createElement('a');
          link.href = URL.createObjectURL(new Blob([bytes], {type: 'application/json'}));
          link.download = '交我心-授权事件.json';
          document.body.append(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(link.href), 1500);
          form.reset();
          setMessage('已请求下载。请核对浏览器的下载记录。');
        });
      });
    };
  }

  function operations() {
    find('#surface').innerHTML = `<section class="panel">
      <div class="toolbar"><h2>运行状态</h2><button id="reload" class="plain">刷新状态</button></div>
      <dl><div><dt>远程模型</dt><dd id="model">—</dd></div>
      <div><dt>咨询目录</dt><dd id="directory">—</dd></div>
      <div><dt>资格同步</dt><dd id="sync">—</dd></div></dl>
    </section>
    <section class="panel"><h2>公开入口公告</h2><p>公告对访客可见。请勿包含个人信息、内部地址或凭据。</p>
      <form id="settings" autocomplete="off">
        <label>公告内容（最多 120 字）<textarea name="notice" maxlength="120" rows="3" disabled></textarea></label>
        <button disabled>保存公告</button>
      </form>
    </section>`;
    const form = find('#settings');
    let previous;
    const load = () => void run('/api/admin/status', undefined, data => {
      find('#model').textContent = data.model ? '已启用' : '已关闭';
      find('#directory').textContent = data.directory || '未配置';
      find('#sync').textContent = data.sync || '未配置';
      if (previous === undefined || form.elements.notice.value === previous) {
        previous = data.notice || '';
        form.elements.notice.value = previous;
      }
      form.elements.notice.disabled = false;
      form.querySelector('button').disabled = false;
    });
    find('#reload').onclick = load;
    queueMicrotask(() => { if (form.isConnected) load(); });
    form.onsubmit = event => {
      event.preventDefault();
      const notice = form.elements.notice.value.trim();
      review(notice ? '确认发布以下公告？\n' + notice : '确认撤下公开入口的公告？', () => {
        void run('/api/admin/settings', {notice}, () => {
          previous = form.elements.notice.value = notice;
          setMessage(notice ? '已保存公告。' : '公告已撤下。');
        });
      });
    };
  }

  // Blank before the browser can cache a historical frame. Resume only after
  // a new server check, without retrying a write or replaying the old draft.
  if (channel) channel.onmessage = event => {
    if (event.data === 'reset' || event.data?.type === 'reset') clear('后台登录状态已变更。');
  };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clear(cancel);
    else void refresh();
  });
  window.addEventListener('pagehide', () => clear(cancel));
  window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });
  window.addEventListener('offline', () => clear('网络已断开，后台内容已隐藏。', true));
  setInterval(tick, 1000);
  clear('正在核验后台权限…');
  void refresh();
})();
