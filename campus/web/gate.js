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
  const here = () => location.pathname === '/account';
  const receipt = new URLSearchParams(location.search).get('receipt');
  let resultTicket = /^[A-Za-z0-9_-]{43}$/.test(receipt || '') ? receipt : '';
  let openHelp = location.hash === '#help';
  if (receipt || openHelp) history.replaceState(null, '', location.pathname);
  let session = null, shared = false, guest = false, signing = false, waiting = false;
  let active, timer, deadline = 0, renewalCutoff = 0;
  let publicInfo = {};
  let nextCheck = 0, checking = false;
  const admin = () => session?.domain === 'admin';
  const memberForm = () => session?.independent && !session.guestOnly && (!session.authenticated || session.guest) &&
    ['#login','#register'].includes(location.hash) ? location.hash.slice(1) : '';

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
        <span>交我心<small></small></span>
      </div>
      ${button('help',icon('phone')+'人工求助方式','help')}
    </header>
    <div id="timer" hidden></div>
    <div id="content"></div>
    <footer></footer>`;
  const content = gate.querySelector('#content');
  const banner = gate.querySelector('#timer');
  const footer = gate.querySelector('footer');
  const subtitle = gate.querySelector('.brand small');
  dialog.setAttribute('aria-labelledby','modalTitle');
  dialog.addEventListener('close',()=>{ if (!dialog.open) dialog.replaceChildren(); });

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
    if (publicInfo.independent===undefined) {
      modal('隐私说明','<p>暂时无法确认当前服务的隐私设置。请重新连接后查看完整说明。人工求助无需登录。</p>');
      return;
    }
    if (publicInfo.independent) {
      if (publicInfo.guestOnly) {
        modal('游客体验与隐私',`<p>${guestNote} 此页面不接收账号密码，不会将游客档案写入账号库。登录和注册仅在独立的 HTTPS 入口办理。</p>
          <p>这是校园网/VPN 内的 HTTP 试用入口，请勿填写个人隐私信息。</p>
          <h3>AI 服务需要单独同意</h3><p>${chatNote()} 成长回顾仅在你确认后发送所选文字，测评结果不发给模型。可随时在体验设置中关闭 AI。</p>`);
        return;
      }
      modal('隐私说明',`<h3>游客与个人账号</h3>
        <p>${guestNote} 注册请使用独立笔名和密码，不要使用学号、真实姓名或学校密码。</p>
        <h3>心理信息与选择</h3>
        <p>${coreNote} ${recordNote} 撤回核心服务同意后，原记录将停止访问并启动删除。依法或技术上必须暂存的部分到期清理。</p>
        <h3>AI 服务需要单独同意</h3>${memberModelNote()}
        ${session?`<small>协议版本　${esc(session.version)} · ${esc(session.modelVersion)}</small>`:''}`);
      return;
    }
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
        <h1 tabindex="-1">${adminPage?'后台登录':guest?'需要时，随时回来。':'心里的话，<br>可以慢慢说。'}</h1>
        <p>${adminPage?'仅限已获授权的工作人员，须通过多因素认证。':session.preview?'心情记录、心理自评与校园服务指引':'AI 倾诉、心理自评与校园服务指引'}</p>
      </div>
      <section class="card login">
        <h2>${guest?'暂不登录':adminPage?'验证工作人员身份':'进入个人空间'}</h2>
        ${guest?`<p>不用登录也可以查看公开指南，或直接联系人工支持。</p>
          <div class="buttons">${guideLink()}${button('help','人工求助方式')}</div>
          ${button('return','返回登录','wide primary')}`:
          `${session.preview?'<p class="preview">本机预览仅使用虚构身份，不连接学校账号或远程模型。请勿填写真实信息。</p>':'<p>请在学校统一认证页面完成验证。交我心不会接收你的学校密码。</p>'}
          <label class="check" for="shared"><input id="shared" type="checkbox" ${shared||common?'checked':''} ${common?'disabled':''}>
          <span>我正在使用共用电脑<small>每次登录都需重新验证身份。</small></span></label>
          <div class="buttons">${button('login','学校统一登录'+icon('arrow'),'primary')}
          ${button('guest','暂不登录')}</div>`}
        ${adminPage?'<small>无法完成多因素认证时，请联系另一名安全管理员，经校方独立核验后申请恢复。</small>':''}
        ${safeUrl(session?.logoutUrl)?`<p><a href="${safeUrl(session.logoutUrl)}" rel="noreferrer">退出学校统一认证</a></p>`:''}
      </section>
    </div>`;
  }
  const guestNote = location.hostname === '127.0.0.1' || location.protocol === 'https:' || location.hostname === 'localhost'
    ? '对话、打卡与自评结果自动保存在此浏览器，不转入账号。退出后再次使用同一浏览器的人也能查看。'
    : '记录只在本页暂存，刷新、离开或退出后清空，不会转入账号。';
  const coreNote = '心理信息敏感，泄露可能影响隐私。答卷只在本页计分。';
  const recordNote = '对话、打卡和测评结果自动保存在本机，并与小结一起同步至账号。图片和新报告仅存本机。退出后保留记录。';
  const chatNote = () => `聊天和首轮命名会将最近最多 16 条消息及小结发给${esc(session?.modelRecipient||publicInfo.modelRecipient||'交大「致远一号」')}。AI 可能出错，不能替代咨询或急救。`;
  const memberModelNote = () => `<p>${chatNote()} 生成成长报告时只发送另行授权的类别，不含图片。</p>
    <p>可在「账号与隐私」关闭 AI，已发出的内容无法撤回。模型服务的留存期限请向维护方核实。${notice}</p>`;
  function accountOrigin() {
    if (!session?.guestOnly || !session.accountOrigin) return '';
    try {
      const url = new URL(session.accountOrigin);
      return url.protocol === 'https:' && url.origin === session.accountOrigin ? esc(url.origin) : '';
    } catch { return ''; }
  }
  function memberLinks() {
    if (session?.guestOnly) {
      const origin = accountOrigin();
      return origin ? `<div class="member-links"><a href="${origin}/account#login" rel="noreferrer">登录账号</a>
        <a href="${origin}/account#register" rel="noreferrer">注册账号</a></div>` : '';
    }
    return `<div class="member-links">${button('login','登录账号')}${button('register','注册账号')}</div>`;
  }
  const sharedChoice = '<label class="check"><input type="checkbox" id="temporary"><span>共用设备，本次不在本机读写记录</span></label>';
  const deviceChoice = () => gate.querySelector('#temporary')?.checked ? {shared:true} : {};
  function memberEntry(mode) {
    const register = mode === 'register';
    const title = register ? '注册账号' : '登录账号';
    return `<section class="card login member">
      <h2>${title}</h2>
      <p>请使用交我心独立笔名和密码，勿用真实姓名、学号或学校密码。</p>
      ${session.guest?'<p class="guest-hint">登录或注册后将结束游客体验，临时记录不会转入账号。</p>':''}
      <form id="member-form" method="post">
        <label class="field" for="username">笔名</label>
        <input class="credential" type="text" id="username" name="username" autocomplete="username" autocapitalize="none"
          spellcheck="false" required aria-describedby="name-hint">
        <small id="name-hint">3–32 位英文字母、数字、下划线或短横线，不区分大小写。</small>
        <label class="field" for="password">密码</label>
        <input class="credential" type="password" id="password" name="password" required
          autocomplete="${register?'new-password':'current-password'}" aria-describedby="password-hint">
        <small id="password-hint">10–128 个字符${register?'，请妥善保管笔名和密码':''}。</small>
        ${sharedChoice}
        <button class="wide primary" data-action="member-submit" type="submit">${title}${icon('arrow')}</button>
      </form>
      <div class="member-links">${button('return',session.guest?'返回设置':'返回首页','text')}
        ${button(register?'login':'register',register?'已有账号，去登录':'注册新账号','text')}</div>
    </section>`;
  }
  function memberConsent(temporary) {
    const available = session.modelAvailable;
    return `<section class="card login member">
      <h2>${temporary?'开始之前':'使用前知情同意'}</h2>
      <p>${session.shared?(temporary?'共用设备仅临时使用，不读写本机记录。':'共用设备不读写本机记录，对话、打卡、小结和测评结果会同步至账号。'):(temporary?guestNote:recordNote)}</p>
      ${session.guestOnly?`<p class="guest-hint">此页使用 HTTP，请勿填写个人隐私信息。${accountOrigin()?'登录和注册将跳转到 HTTPS 账号页。':'登录和注册需使用 HTTPS 账号页，暂未开放。'}</p>`:''}
      ${!session.guestOnly&&!session.authenticated?sharedChoice:''}
      <label class="check"><input id="core" type="checkbox"><span>我同意核心服务处理心理信息
        <small>${coreNote}</small></span></label>
      <label class="check"><input id="model" type="checkbox" ${available?'':'disabled'}><span>我单独同意使用 AI（可选）
        <small>${available?chatNote():'AI 服务暂未开放，仍可进行心理自评或查找咨询师。'}</small></span></label>
      <small>${available?'不启用 AI 也能自评和查找咨询师。':''}请勿填写真实姓名或联系方式。</small>
      ${temporary&&!session.authenticated
        ?button('guest','开始体验'+icon('arrow'),'wide primary')+memberLinks()
        :`<div class="buttons">${button('consent','同意并进入'+icon('arrow'),'primary')}${button('account','暂不启用')}</div>
            ${button('logout',temporary?'结束体验':'退出登录','text')}`}
    </section>`;
  }
  function memberPage(mode) {
    return `<div class="welcome">
      <div class="copy"><h1 tabindex="-1">心里的话，<br>可以慢慢说。</h1>
        <p>${session.modelAvailable?'AI 倾诉、':''}心理自评与校园服务指引</p>
      </div>
      ${mode?memberEntry(mode):memberConsent(!session.authenticated || session.guest)}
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
  function accountSettings(temporary) {
    const disabled = temporary ? 'AI 已关闭。仍可查找咨询师或进行自评。'
      : '远程对话已关闭。你仍可查看历史对话、查找咨询师、进行自评或管理档案。';
    const toggle = session.model ? button('disable',session.independent?'关闭 AI 服务':'关闭远程模型')
      : session.modelAvailable || session.preview ? button('enable',session.independent?'开启 AI 服务':'重新开启')
      : '<small>模型服务暂未开放。</small>';
    const model = session.core ? `<section><h2>远程对话与 AI 指南</h2>
      <p>${session.model?'已同意，可随时关闭。关闭会停止后续外发，已发送的消息无法撤回。':disabled}</p>
      ${toggle}</section>` : '';
    if (temporary && session.guestOnly) return model+`<section><h2>游客体验</h2>
      <p>记录仅在原页面暂存。${accountOrigin()?'跳转至 HTTPS 账号页后，临时记录不会转入账号。':'登录和注册需使用 HTTPS 账号页，暂未开放。'}</p>${memberLinks()}</section>`;
    if (temporary) return model+`<section><h2>使用独立账号</h2>
      <p>未登录时的本机记录不会转入账号。</p>${memberLinks()}</section>`;
    return model+deletion()+`<section><h2>管理账号</h2>
      <p>仅退出会清空临时内容。撤回核心服务同意或注销会删除相关已存内容。</p>
      <div class="buttons">${session.core||session.hasCoreConsent?button('withdraw','撤回核心服务同意','danger'):''}
        ${button('close',session.independent?'注销账号':'申请注销账号','danger')}</div>
    </section>`;
  }
  function account() {
    const adminPage = admin();
    const temporary = session.independent && session.guest;
    const exit = session.independent ? button('logout',temporary?'结束体验':'退出登录') : logout;
    const next = adminPage ? '返回后台' : session.core ? (temporary?'继续体验':'返回个人空间')
      : session.withdrawn ? '重新启用服务' : '查看协议并启用';
    return `<article class="card account">
      <h1 tabindex="-1">${session.guestOnly?'体验与隐私':'账号与隐私'}</h1>
      ${temporary?`<p>${guestNote}</p>`:
        adminPage?`<p>工作人员账号独立于学生账号，后台权限不包含学生心理档案。</p>`:
        session.core?`<p>核心服务已启用。已存记录会保留在你的账号中。</p>`:
        session.hasCoreConsent?`<p>核心服务协议已更新。重新同意后可访问原档案，你也可以直接撤回原授权并删除记录。</p>`:
        `<p>${session.withdrawn?'已撤回核心服务同意，原档案不可读取。重新启用不会撤销原删除任务或恢复旧记录。':'核心服务尚未启用。你可以先了解隐私说明，随时决定是否开始使用。'}</p>`}
      <div class="buttons">${button(adminPage||session.core?'space':'sign',next,'primary')}${exit}</div>
      ${adminPage?'':accountSettings(temporary)}
    </article>`;
  }
  function render(message='') {
    if (dialog.open) dialog.close();
    const entry = !session.authenticated;
    const mode = memberForm();
    const showConsent = !entry && !admin() && !session.core &&
      (signing || (!here() && !session.withdrawn && !session.declined));
    const member = session.independent && (entry || mode || showConsent);
    const title = mode==='login'?'登录账号':mode==='register'?'注册账号':entry?(member?'欢迎':'学校统一登录'):showConsent?'知情同意':'账号与隐私';
    document.title = title+' · 交我心';
    content.innerHTML = `<div class="status">
      ${session.preview&&(!entry||guest)?'<small class="preview">本机预览使用虚构身份，不向校方或模型发送数据。</small>':''}
      ${message || session.notice?`<p role="status">${esc(message || session.notice)}</p>`:''}
      <p id="error" role="alert" tabindex="-1"></p>
      </div>` + (member ? memberPage(mode) : entry ? guestPage() : showConsent ? consent() : account());
    footer.innerHTML = `<div class="buttons">${session.independent?'':guideLink()}${button('privacy','隐私说明','text')}</div>
      <small>${icon('lock')} ${admin()?'工作人员账号与学生账号相互独立。':session.independent?'人工求助无需登录。':'个人信息由你选择保存，人工求助无需登录。'}</small>`;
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
    footer.innerHTML = (publicInfo.independent===false?guideLink():'')+button('privacy','隐私说明','text');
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
  async function refresh(message='', guestChoice=null) {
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
      publicInfo = {guide:data.guide,hotline:data.hotline,preview:data.preview,independent:!!data.independent,guestOnly:!!data.guestOnly,modelRecipient:data.modelRecipient};
      subtitle.textContent = data.independent?'校园心理支持':'上海交通大学校园心理服务';
      if (!here() && !openHelp && !memberForm() && data.authenticated && (data.core || admin())) {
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
      // Guest creation rotates the CSRF token. Only use the choices from the
      // welcome screen for that guest and those exact versions of the terms.
      if (guestChoice && data.independent && data.authenticated && data.guest && !data.core) {
        if (data.version !== guestChoice.version || data.modelVersion !== guestChoice.modelVersion ||
            (guestChoice.model && !data.modelAvailable)) {
          showError('服务协议或 AI 可用状态已更新，请重新确认。');
          return;
        }
        gate.querySelector('#core').checked = true;
        gate.querySelector('#model').checked = guestChoice.model;
        await save('/api/consent',guestChoice);
      }
    } catch (e) {
      if (current !== active) return;
      reset();
      offline(e.detail || '暂时无法确认登录状态。仍可查看人工求助方式。');
    } finally {
      if (openHelp && !document.hidden && (current === active || !active)) {
        openHelp = false;
        help();
      }
    }
  }
  async function save(path,body,success='',guestChoice=null) {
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
      if (session.independent && path.startsWith('/auth/')) {
        if (path==='/auth/logout' || path==='/auth/close') navigate('/',true);
        else {
          if (!data.ok) throw Error();
          history.replaceState(null,'','/');
          await refresh('',guestChoice);
        }
      } else if (path.startsWith('/auth/')) navigate(data.redirect);
      else if (path === '/api/consent') navigate('/space',true);
      else await refresh(success);
    } catch (e) {
      if (current !== active) return;
      const credentials = session.independent && ['/auth/login','/auth/register','/auth/close'].includes(path);
      if (credentials && [400,401,409,422,429].includes(e.status)) {
        const password = gate.querySelector('#password');
        if (password) password.value='';
        showError(e.detail);
      } else if (e.status === 401 || !e.status || (e.status===403 && path!=='/auth/start')) {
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
  function accept(temporary=false) {
    if (!gate.querySelector('#core').checked) {
      showError(temporary?(session.guestOnly?'请先确认是否同意处理心理信息，再开始体验。':'请先确认是否同意处理心理信息，或选择登录、注册。'):'请先确认是否同意处理心理信息，或选择暂不启用。');
      return;
    }
    const model = gate.querySelector('#model');
    const choice = {core:true,model:!model.disabled && model.checked,
      version:session.version,modelVersion:session.modelVersion};
    if (temporary) void save('/auth/guest',deviceChoice(),'',choice);
    else void save('/api/consent',choice);
  }
  document.addEventListener('submit',event=>{
    if (!['member-form','close-account'].includes(event.target.id)) return;
    event.preventDefault();
    if (!session?.independent || waiting) return;
    if (event.target.id==='close-account') {
      const password = dialog.querySelector('#close-password').value;
      dialog.close();
      void save('/auth/close',{password});
      return;
    }
    const mode = memberForm();
    if (!mode) return;
    const username = gate.querySelector('#username').value.trim();
    const password = gate.querySelector('#password').value;
    if (!/^[A-Za-z0-9_-]{3,32}$/.test(username)) {
      showError('笔名需为 3–32 位英文字母、数字、下划线或短横线。');
      return;
    }
    const length = [...password].length;
    if (length<10 || length>128) {
      showError('密码长度应为 10–128 个字符。');
      return;
    }
    void save('/auth/'+mode,{username,password,...deviceChoice()});
  });
  document.addEventListener('click',event=>{
    const control = event.target.closest('button[data-action]');
    if (!control || control.disabled || control.type==='submit') return;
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
    if (session.independent) {
      if (['login','register','return'].includes(action)) {
        history.replaceState(null,'',location.pathname+(action==='return'?'':'#'+action));
        render();
        return;
      }
      if (action==='guest') { accept(true); return; }
      if (action==='close') {
        modal('注销账号',`<p>继续操作将注销交我心账号并清理相关档案，无法恢复。依法或技术上必须暂存的部分到期清理。</p>
          <form id="close-account" method="post">
            <label class="field" for="close-password">输入交我心密码确认</label>
            <input type="password" id="close-password" class="credential" required autocomplete="current-password">
          </form>`, '<button type="submit" form="close-account" class="danger" data-action="verify">确认注销</button>');
        return;
      }
    }
    switch (action) {
      case 'guest': guest=true; render(); break;
      case 'return': guest=false; render(); break;
      case 'account': navigate('/account',true); break;
      case 'space': navigate(admin()?'/console':'/space',true); break;
      case 'sign': signing=true; render(); break;
      case 'login':
        shared = gate.querySelector('#shared').checked;
        void save('/auth/start',{shared,view}); break;
      case 'consent': accept(); break;
      case 'renew': void save('/api/renew',{},'已继续使用。'); break;
      case 'enable': modal('开启远程模型',(session.independent?memberModelNote():modelNote())+`<small>远程模型协议 ${esc(session.modelVersion)}</small>`,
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
  window.addEventListener('hashchange',()=>{ if (session?.independent && !waiting) render(); });
  window.addEventListener('pageshow',e=>{ if (e.persisted) void refresh(); });
  document.addEventListener('visibilitychange',()=>{ if (document.hidden) reset(); else void refresh(); });
  window.addEventListener('offline',()=>{ reset(); offline('网络连接已中断。你仍可查看人工求助方式。'); });
  if (channel) channel.onmessage = e=>{ if (e.data==='reset') void refresh(); };
  void refresh();
})();
