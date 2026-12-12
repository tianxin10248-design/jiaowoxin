// The login shell never loads personal records or browser storage.
(() => {
  'use strict';
  const gate = document.querySelector('#gate');
  const dialog = document.querySelector('#confirm');
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel('jwx-campus') : null;
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[c]);
  const paths = {
    phone:'M5 3h4l2 5-2 2c1 2 3 4 5 5l2-2 5 2v3a3 3 0 0 1-3 3C10 20 4 14 3 6a3 3 0 0 1 2-3Z',
    lock:'M5 10h14v11H5ZM8 10V7a4 4 0 0 1 8 0v3',
    arrow:'M4 12h16m-7-7 7 7-7 7',
    guide:'M14 4h6v6m0-6L9 15M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4'
  };
  const icon = id => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[id]}"/></svg>`;
  const button = (action,label,cls='') => `<button type="button" class="${cls}" data-action="${action}">${label}</button>`;
  const notice = '请勿填写本人或他人的真实姓名、联系方式等可识别信息。自动识别可能遗漏昵称、称谓和叙述线索。';
  const logout = button('logout','仅退出，保留已存记录');
  const destinations = ['home','mine','myRecords','assessment'];
  const target = new URLSearchParams(location.search).get('view');
  const view = destinations.includes(target) ? target : 'home';
  const here = location.pathname === '/account';
  const receipt = new URLSearchParams(location.search).get('receipt');
  let resultTicket = /^[A-Za-z0-9_-]{43}$/.test(receipt || '') ? receipt : '';
  let openHelp = location.hash === '#help';
  if (receipt || openHelp) history.replaceState(null, '', location.pathname);
  let session = null, shared = false, guest = false, signing = false, waiting = false;
  let active, timer, deadline = 0, renewalCutoff = 0;
  let publicInfo = {};
  let nextCheck = 0, checking = false;
  const admin = () => session?.domain === 'admin';

  const loopback = host => /^(?:127(?:\.\d{1,3}){3}|(?:[a-z0-9-]+\.)*localhost|\[::1\])$/.test(host);
  function safeUrl(value, guide=false) {
    if (!value || typeof value !== 'string') return '';
    try {
      const u = new URL(value, location.origin);
      const local = publicInfo.preview && loopback(u.hostname);
      if (u.username || u.password || (u.protocol !== 'https:' && !(local && u.protocol === 'http:'))) return '';
      if (guide && (u.origin === location.origin || u.search || u.hash)) return '';
      return esc(u.href);
    } catch { return ''; }
  }
  function guideLink() {
    const url = safeUrl(publicInfo.guide,true);
    return url ? `<a target="_blank" rel="noreferrer noopener" referrerpolicy="no-referrer" href="${url}">公开指南 ${icon('guide')}</a>` :
      button('guide','公开指南','text');
  }

  gate.innerHTML = `
    <header>
      <div class="brand">
        <svg aria-hidden="true" viewBox="0 0 48 48"><rect width="48" height="48" rx="15" fill="#165e58"/>
          <path d="M24 38C19 34 7 26 8 17C9 9 19 8 24 15C29 8 39 9 40 17C41 26 29 34 24 38Z" fill="#f7f7f5"/>
          <path d="M9 23h9l3-5 5 11 3-6h10" stroke="#165e58" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
        </svg>
        <span>交我心<small>上海交通大学校园心理服务</small></span>
      </div>
      ${button('help',icon('phone')+'人工求助方式','help')}
    </header>
    <div id="timer" hidden></div>
    <div id="content"></div>
    <footer></footer>`;
  const content = gate.querySelector('#content');
  const banner = gate.querySelector('#timer');
  const footer = gate.querySelector('footer');
  dialog.setAttribute('aria-labelledby','modalTitle');

  function modal(title,copy,actions='') {
    if (dialog.open) dialog.close();
    dialog.innerHTML = `<h2 id="modalTitle">${title}</h2>${copy}
      <div class="buttons">${button('cancel',actions?'取消':'知道了')}${actions}</div>`;
    dialog.showModal();
    dialog.querySelector('button').focus();
  }
  function help() {
    const phone = publicInfo.hotline || gate.dataset.help || '';
    const tel = /^tel:\+?\d[\d-]{2,25}$/.test(phone);
    const url = tel ? phone : safeUrl(phone);
    modal('人工求助方式',`<p>如果现在有危险或已经受伤，请立即联系当地急救，或请身边可信任的人陪你一起寻求帮助。</p>
      ${url?`<p><a class="support" href="${url}" ${tel?'':'target="_blank" rel="noreferrer noopener"'}>${tel?'拨打学校心理热线 '+esc(phone.slice(4)):'查看学校求助渠道 '+icon('guide')}</a></p>`:''}
      <p><a class="support" href="tel:120">中国大陆医疗急救 120</a></p>
      <p>也可以直接联系学校心理健康教育与咨询中心。预约咨询可在交我办 App 搜索「心理咨询」。</p>
      <small>交我心无法代为呼叫或通知他人。</small>`);
  }
  function privacy() {
    modal('隐私说明',`<h3>登录与资格</h3>
      <p>学校负责身份验证，交我心不接收学校密码。仅使用稳定标识、资格和必要的认证证据。登录不会授权他人查看你的心理档案。</p>
      <h3>心理信息与选择</h3>
      <p>心理信息属于敏感个人信息，泄露可能影响隐私。只有同意核心服务，才能使用自评、咨询师目录与个人空间。主动保存的记录在服务端按账号隔离。逐题答卷只在当前页面计分。</p>
      <p>远程模型单独征求同意。开启后，发起对话时最多发送含本轮在内的 16 条对话消息，不自动发送账号或档案。成长回顾仅在单独确认本次清单后发送，测评结果不发给模型。${notice}</p>
      <h3>退出、撤回与删除</h3>
      <p>仅退出会清空临时内容并保留已存记录。可在「账号与隐私」撤回同意、查删除进度或申请注销。撤回核心同意后立即禁止读取并启动删除，依法或技术上必须暂存的部分到期清理。安全审计不记录心理正文。</p>`);
  }
  function guestPage() {
    const common = session?.shared;
    const adminPage = admin();
    return `<div class="welcome">
      <div class="copy">
        <h1 tabindex="-1">${adminPage?'后台登录':guest?'需要时，随时回来。':'有话想说，<br>可以从这里开始。'}</h1>
        <p>${adminPage?'仅限已获授权的工作人员，须通过多因素认证。':'记录此刻的状态，整理最近的心情，或找一位校内咨询师聊聊。'}</p>
      </div>
      <section class="card login">
        <h2>${guest?'暂不登录':adminPage?'验证工作人员身份':'进入个人空间'}</h2>
        ${guest?`<p>不用登录也可以查看公开指南，或直接联系人工支持。</p>
          <div class="buttons">${guideLink()}${button('help','人工求助方式')}</div>
          ${button('return','返回登录','wide primary')}`:
          `<p>${session.preview?'选择虚构身份体验登录。这里不会连接学校账号，请勿输入真实信息。':'请在学校统一认证页面完成验证。交我心不会接收你的学校密码。'}</p>
          <label class="check" for="shared"><input id="shared" type="checkbox" ${shared||common?'checked':''} ${common?'disabled':''}>
          <span>共用电脑<small>在图书馆或机房使用时请选择。每次登录都需重新验证身份。</small></span></label>
          ${button('login','学校统一登录'+icon('arrow'),'wide primary')}
          ${button('guest','暂不登录','text wide')}`}
        ${adminPage?'<small>无法完成多因素认证时，请联系另一名安全管理员，经校方独立核验后申请恢复。</small>':''}
        ${safeUrl(session?.logoutUrl)?`<p><a href="${safeUrl(session.logoutUrl)}" rel="noreferrer">退出学校统一认证</a></p>`:''}
      </section>
    </div>`;
  }
  const modelNote = () => `<p>打开后，发起对话时会将含本轮在内最近最多 16 条对话消息发送给配置的模型服务。AI 自评指南仅请求通用说明，不发送答卷或分数。请向维护方核实接收方与留存期限。</p>
    <p>成长回顾需另行核对并确认本次清单。只有选中的打卡统计和文字片段会发给模型，不包括测评结果或原聊天。发出的材料无法撤回。</p>
    <p>${notice}</p><p>关闭后仍可查看已存历史、管理档案、查找咨询师和自评。</p>`;
  function consent() {
    const canChoose = session.modelAvailable || session.preview;
    return `<section class="card consent">
      <h1 tabindex="-1">使用前知情同意</h1>
      <p>你可以分别选择是否使用核心服务和远程模型，之后可在「账号与隐私」更改。</p>
      <h2>个人空间与心理信息</h2>
      <p>为便于你回看和管理，主动保存的对话、小结、微打卡、测评结果、成长回顾和意向会保存在本账号的服务端空间。逐题答卷只在当前页面计分，不上传。</p>
      <p>心理信息属于敏感个人信息，泄露可能影响个人隐私。登录不会授权他人查看档案，也不会自动向学校上报。撤回核心同意后将停止访问并启动删除。</p>
      <label class="check"><input id="core" type="checkbox"><span>我同意为提供核心服务而处理上述心理信息<small>核心服务协议 ${esc(session.version)}</small></span></label>
      <h2>远程对话、AI 指南与回顾 <small>选用</small></h2>
      ${modelNote()}
      <label class="check"><input id="model" type="checkbox" ${canChoose?'':'disabled'}><span>我单独同意使用远程模型<small>${canChoose?'远程模型协议 '+esc(session.modelVersion):'暂未开放，仍可使用核心服务。'}</small></span></label>
      <div class="buttons">${button('consent','同意并进入个人空间','primary')}${button('account','暂不启用')}</div>
      <div class="buttons">${button('logout','仅退出，保留已存记录','text')}</div>
    </section>`;
  }
  function deletion() {
    const jobs = session.jobs || [];
    if (!session.withdrawn && !jobs.length) return '';
    const labels = {pending:'正在删除',done:'删除完成',failed:'暂未完成，等待重试',held:'暂存待清理'};
    return `<section><h2>删除进度</h2>
      ${jobs.map(j=>`<p>${esc(new Date(j.created*1000).toLocaleDateString('zh-CN'))} · ${esc(labels[j.status] || '待核实')}${j.reason?' · '+esc(j.reason):''}
        ${j.status==='held'&&j.hold_until?' · 预计在 '+esc(new Date(j.hold_until*1000).toLocaleString('zh-CN'))+' 后清理':''}
        ${j.review?' · 已申请核查':''}</p>`).join('') || '<p>已停止访问原档案。清理进展将在这里显示。</p>'}
      <div class="buttons">${button('retry','刷新进度')}${button('review','申请核查清理进度')}</div></section>`;
  }
  function account() {
    const adminPage = admin();
    return `<article class="card account">
      <h1 tabindex="-1">账号与隐私</h1>
      ${adminPage?`<p>工作人员账号独立于学生账号，后台权限不包含学生心理档案。</p>`:
        session.core?`<p>核心服务已启用。主动保存的记录会保留在你的账号中。</p>`:
        session.hasCoreConsent?`<p>核心服务协议已更新。重新同意后可访问原档案，你也可以直接撤回原授权并删除记录。</p>`:
        `<p>${session.withdrawn?'已撤回核心服务同意，原档案不可读取。重新启用不会撤销原删除任务或恢复旧记录。':'核心服务尚未启用。你可以先了解隐私说明，随时决定是否开始使用。'}</p>`}
      <div class="buttons">${button(adminPage||session.core?'space':'sign',adminPage?'返回后台':session.core?'返回个人空间':session.withdrawn?'重新启用服务':'查看协议并启用','primary')}${logout}</div>
      ${adminPage?'':`${session.core?`<section><h2>远程对话与 AI 指南</h2>
        <p>${session.model?'已同意，可随时关闭。关闭会停止后续外发，已发送的消息无法撤回。':'远程对话已关闭。你仍可查看历史对话、查找咨询师、进行自评或管理档案。'}</p>
        ${session.model?button('disable','关闭远程模型'):session.modelAvailable||session.preview?button('enable','重新开启'):'<small>模型服务暂未开放。</small>'}</section>`:''}
        ${deletion()}
        <section><h2>管理账号</h2><p>仅退出会清空临时内容。撤回核心服务同意或注销会删除相关已存内容。</p>
          <div class="buttons">${session.core||session.hasCoreConsent?button('withdraw','撤回核心服务同意','danger'):''}${button('close','申请注销账号','danger')}</div>
        </section>`}
    </article>`;
  }
  function render(message='') {
    if (dialog.open) dialog.close();
    const entry = !session.authenticated;
    const showConsent = !entry && !admin() && !session.core &&
      (signing || (!here && !session.withdrawn && !session.declined));
    document.title = (entry?'学校统一登录':showConsent?'知情同意':'账号与隐私')+' · 交我心';
    content.innerHTML = `<div class="status">
      ${session.preview?'<small class="preview">本机预览 · 虚构身份，不向校方或模型发送数据。</small>':''}
      ${message || session.notice?`<p role="status">${esc(message || session.notice)}</p>`:''}
      <p id="error" role="alert" tabindex="-1"></p>
      </div>` + (entry ? guestPage() : showConsent ? consent() : account());
    footer.innerHTML = `<div class="buttons">${guideLink()}${button('privacy','隐私说明','text')}</div>
      <small>${icon('lock')} ${admin()?'工作人员账号与学生账号相互独立。':'个人信息由你选择保存，人工求助无需登录。'}</small>`;
    content.querySelector('h1')?.focus({preventScroll:true});
    window.scrollTo(0,0);
  }
  function showError(text) {
    const error = content.querySelector('#error');
    if (error) { error.textContent = text; error.focus(); }
  }
  // Only refresh clock bounds after a read-only check. Do not erase checkbox
  // choices or extend an idle timeout just because this page is still open.
  function syncClock(data) {
    if (![data.expires,data.now,data.absolute].every(Number.isFinite)) throw Error();
    const expires = Math.min(data.expires, data.absolute, data.idle ?? Infinity);
    const now = Date.now();
    deadline = now + (expires-data.now)*1000;
    // The server denies renewals in the last five minutes of either hard limit,
    // even when the idle timer runs out before those limits.
    const hardLimit = Math.min(data.absolute, data.warning || Infinity);
    renewalCutoff = now + (hardLimit-data.now-300)*1000;
    nextCheck = now+30000;
  }
  async function checkClock() {
    const current = active;
    checking = true;
    try {
      const data = await request('/api/session',null,current.signal);
      if (current !== active || waiting) return;
      if (!data.authenticated || data.csrf !== session.csrf || data.domain !== session.domain ||
          data.actor !== session.actor || data.role !== session.role) {
        reset();
        offline('当前登录已变更，请重新验证。');
        return;
      }
      if (['version','modelVersion','core','model','withdrawn','modelAvailable'].some(k=>session[k]!==data[k])) {
        await refresh();
        return;
      }
      session = data;
      syncClock(data);
      countdown();
    } catch {
      if (current !== active || waiting) return;
      reset();
      offline('暂时无法确认登录状态。请重新验证。');
    } finally {
      if (current === active) checking = false;
    }
  }
  function countdown() {
    if (!session?.authenticated || !deadline) return;
    const left = Math.ceil((deadline-Date.now())/1000);
    if (left <= 0) {
      reset();
      offline('本次会话已结束，请重新登录。');
      return;
    }
    if (!waiting && !checking && Date.now() >= nextCheck) void checkClock();
    if (left > 300) {
      banner.hidden = !session.warning;
      if (!session.warning) banner.dataset.warning = '';
      banner.dataset.kind = '';
      if (session.warning && banner.dataset.warning !== String(session.warning)) {
        banner.dataset.warning = String(session.warning);
        const time = new Date(session.warning*1000).toLocaleTimeString('zh-CN');
        banner.textContent = '校方资格同步暂时中断，会话最早可能在 '+time+' 结束。';
        banner.setAttribute('role','status');
      }
      return;
    }
    const absolute = Date.now() >= renewalCutoff || session.expires < session.idle;
    const kind = absolute ? 'absolute' : 'idle';
    if (banner.hidden || banner.dataset.kind !== kind) {
      banner.hidden = false;
      banner.dataset.kind = kind;
      banner.dataset.warning = '';
      banner.removeAttribute('role');
      banner.innerHTML = `<span role="status">${absolute?'本次会话不可续期，请及时保存当前小结或完成操作。':'即将因空闲退出。'}</span>
        <time></time>${absolute?'':button('renew','继续使用')}`;
    }
    banner.querySelector('time').textContent = Math.floor(left/60)+':'+String(left%60).padStart(2,'0');
  }
  function reset() {
    clearInterval(timer);
    active?.abort();
    active = null;
    session = null;
    waiting = checking = signing = guest = false;
    deadline = 0;
    banner.hidden = true;
    banner.replaceChildren();
    banner.dataset.warning = '';
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
    content.removeAttribute('aria-busy');
    content.replaceChildren();
    footer.replaceChildren();
  }
  function offline(text) {
    content.innerHTML = `<section class="card account"><h1>需要重新验证</h1><p role="alert">${esc(text)}</p>
      <div class="buttons">${button('retry','重新验证','primary')}${button('help','人工求助方式')}</div></section>`;
    footer.innerHTML = guideLink()+button('privacy','隐私说明','text');
  }
  function navigate(value,replace=false) {
    if (!value) throw Error();
    const u = new URL(value,location.origin);
    if ((u.origin !== location.origin && u.protocol !== 'https:' &&
         !(session?.preview && u.protocol === 'http:' && loopback(u.hostname)))
        || u.password || u.username) throw Error();
    reset();
    if (replace) location.replace(u.href);
    else location.assign(u.href);
  }
  async function request(path,body,signal) {
    const config = {cache:'no-store', credentials:'same-origin', redirect:'error', signal};
    if (body) Object.assign(config,{method:'POST', headers:{'Content-Type':'application/json',
      'X-CSRF-Token':session.csrf},body:JSON.stringify(body)});
    const controller = new AbortController();
    const stop = ()=>controller.abort();
    signal.addEventListener('abort',stop,{once:true});
    const limit = setTimeout(stop,15000);
    let r,data;
    try {
      r = await fetch(path,{...config,signal:controller.signal});
      data = r.status === 204 ? {} : await r.json();
    } finally {
      clearTimeout(limit);
      signal.removeEventListener('abort',stop);
    }
    if (!r.ok) {
      const err = new Error();
      err.detail = typeof data.detail === 'string' ? data.detail : '请求未完成，请稍后重试。';
      err.status = r.status;
      throw err;
    }
    return data;
  }
  async function refresh(message='') {
    reset();
    if (document.hidden) return;
    content.innerHTML = '<p class="loading" role="status">正在确认登录状态…</p>';
    const current = active = new AbortController();
    try {
      const data = await request('/api/session'+(resultTicket?'?receipt='+resultTicket:''),null,current.signal);
      if (current !== active) return;
      resultTicket = '';
      if (!data.csrf || typeof data.authenticated !== 'boolean') throw Error();
      session = data;
      publicInfo = {guide:data.guide,hotline:data.hotline,preview:data.preview};
      if (!here && !openHelp && data.authenticated && (data.core || admin())) {
        navigate(admin()?'/console':'/space',true);
        return;
      }
      if (data.authenticated) {
        syncClock(data);
        if (deadline <= Date.now()) { reset(); offline('会话已到期，请重新验证。'); return; }
        timer = setInterval(countdown,1000);
        countdown();
      }
      render(message);
    } catch (e) {
      if (current !== active) return;
      reset();
      offline(e.detail || '暂时无法连接学校登录服务。仍可查看人工求助方式。');
    } finally {
      if (openHelp && !document.hidden && (current === active || !active)) {
        openHelp = false;
        help();
      }
    }
  }
  async function save(path,body,success='') {
    if (!session || waiting) return;
    const current = active;
    waiting = true;
    content.setAttribute('aria-busy','true');
    const controls = [...gate.querySelectorAll('button[data-action]:not(.help),input')].filter(el=>!el.disabled);
    controls.forEach(el=>el.disabled=true);
    try {
      const data = await request(path,body,current.signal);
      if (current !== active) return;
      if (!['/auth/start','/api/review','/api/renew'].includes(path)) channel?.postMessage('reset');
      if (path.startsWith('/auth/')) navigate(data.redirect);
      else if (path === '/api/consent') navigate('/space',true);
      else await refresh(success);
    } catch (e) {
      if (current !== active) return;
      if (e.status === 401 || !e.status || (e.status===403 && path!=='/auth/start')) {
        reset();
        offline(e.detail || (path==='/auth/logout'?'无法确认是否已退出。请在网络恢复后重新验证并再次退出。':'无法确认操作结果，请重新验证。'));
      } else showError(e.detail);
    } finally {
      if (current === active) {
        waiting = false;
        content.removeAttribute('aria-busy');
        controls.forEach(el=>el.disabled=false);
      }
    }
  }
  gate.addEventListener('change',event=>{
    if (event.target.id==='shared') shared=event.target.checked;
  });
  document.addEventListener('click',event=>{
    const control = event.target.closest('button[data-action]');
    if (!control || control.disabled) return;
    const action = control.dataset.action;
    if (dialog.open) dialog.close();
    switch (action) {
      case 'cancel': return;
      case 'help': help(); return;
      case 'privacy': privacy(); return;
      case 'guide': modal('公开指南','<p>公开指南暂未开放。无需登录也可查看人工求助方式。</p>'); return;
      case 'retry': void refresh(); return;
    }
    if (!session || waiting) return;
    switch (action) {
      case 'guest': guest=true; render(); break;
      case 'return': guest=false; render(); break;
      case 'account': navigate('/account',true); break;
      case 'space': navigate(admin()?'/console':'/space',true); break;
      case 'sign': signing=true; render(); break;
      case 'login':
        shared = gate.querySelector('#shared').checked;
        void save('/auth/start',{shared,view}); break;
      case 'consent':
        if (!gate.querySelector('#core').checked) {
          showError('请先确认是否同意处理心理信息，或选择暂不启用。');
          return;
        }
        void save('/api/consent',{core:true,model:gate.querySelector('#model').checked,
          version:session.version,modelVersion:session.modelVersion}); break;
      case 'renew': void save('/api/renew',{},'已继续使用。'); break;
      case 'enable': modal('开启远程模型',modelNote()+`<small>远程模型协议 ${esc(session.modelVersion)}</small>`,
        button('model','单独同意并开启','primary')); break;
      case 'model': case 'disable':
        void save('/api/model',{enabled:action==='model',version:session.modelVersion},
          action==='model'?'已开启，未自动发送消息。':'已关闭远程模型。'); break;
      case 'logout': void save('/auth/logout',{}); break;
      case 'withdraw': modal('撤回核心服务同意',
        '<p>确认后立即停止访问，自动删除已保存的对话、小结、打卡、测评结果、成长回顾、备忘及意向。删除不可恢复，重新启用不会恢复旧档案。</p><p>依法或技术上必须暂存的部分仅作保护，到期后清理。安全审计记录依规定保留。仅退出可保留已存记录。</p>',
        logout+button('remove','确认撤回并删除相关档案','danger')); break;
      case 'remove': void save('/api/withdraw',{confirm:true}); break;
      case 'review': void save('/api/review',{},'已提交核查申请。'); break;
      case 'close': modal('申请注销账号',
        '<p>将跳转学校重新验证身份，成功后注销本服务的学生账号并清理相关档案，无法恢复。不会注销学校账号或影响后台账号。依法或技术上必须暂存的部分到期清理。</p>',
        button('verify','确认注销并重新验证','danger')); break;
      case 'verify': void save('/auth/close',{confirm:true}); break;
    }
  });
  // Hide sensitive DOM synchronously, including before bfcache snapshots.
  window.addEventListener('pagehide',reset);
  window.addEventListener('pageshow',e=>{ if (e.persisted) void refresh(); });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) reset(); else void refresh(); });
  window.addEventListener('offline',()=>{ reset(); offline('网络连接已中断。你仍可查看人工求助方式。'); });
  if (channel) channel.onmessage = e=>{ if (e.data==='reset') void refresh(); };
  void refresh();
})();
