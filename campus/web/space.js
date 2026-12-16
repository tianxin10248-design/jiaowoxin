// Campus-only boundary around the original student UI. The independent app adds a scoped, encrypted device store.
(() => {
  'use strict';
  const app=document.querySelector('#app');
  const header=document.querySelector('.site-header');
  const bar=header.querySelector('.bar');
  const helpButton=bar.querySelector('[data-action=urgent]');
  helpButton.id='spaceHelp';
  const nav=bar.querySelector('#navSlot');
  const previewLabel=document.createElement('span');
  previewLabel.id='spacePreview';
  previewLabel.textContent='预览 · 虚构数据';
  previewLabel.hidden=true;
  bar.querySelector('.brand').after(previewLabel);
  const guestLabel=document.createElement('span');
  guestLabel.id='spaceGuest';
  guestLabel.hidden=true;
  guestLabel.innerHTML='游客 <a href="/account#login">登录</a><a href="/account#register">注册</a>';
  previewLabel.after(guestLabel);
  const exit=document.createElement('button');
  exit.id='spaceExit';
  exit.type='button';
  exit.dataset.action='logout';
  exit.title='退出账号';
  exit.hidden=true;
  exit.innerHTML='<svg aria-hidden="true" class="icon" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="M10 4H4v16h6M9 12h12m-5-5 5 5-5 5"/></svg><span>退出</span>';
  helpButton.after(exit);
  const status=document.createElement('div');
  status.id='spaceStatus';
  status.innerHTML='<span id="spaceSaving" role="status" hidden>正在保存到账号，请稍候…</span>'+
    '<div id="spaceClock" hidden><span role="status"></span> <time></time> <button type="button" hidden>继续使用</button></div>';
  header.append(status);
  const savingNote=status.querySelector('#spaceSaving');
  const clock=status.querySelector('#spaceClock');
  const renew=clock.querySelector('button');
  const cover=document.createElement('section');
  cover.id='spaceCover';
  cover.innerHTML='<p role="status"></p><div class="row" hidden><a href="/">返回登录入口</a>'+
    '<a href="/account">管理账号</a><button type="button">重新核实</button></div>';
  app.before(cover);
  cover.querySelector('button').onclick=()=>location.reload();

  // A connection or identity check is never needed to open the help dialog.
  const help=document.createElement('dialog');
  help.id='spaceSupport';
  help.setAttribute('aria-labelledby','spaceHelpTitle');
  help.innerHTML='<h2 id="spaceHelpTitle">人工求助方式</h2>'+
    '<a class="hotline-link" href="tel:12356">全国统一心理援助热线 12356</a>'+
    '<a class="hotline-link" href="tel:021962525">上海市心理热线 021-962525</a>'+
    '<a class="hotline-link" id="spaceSchool" hidden rel="noopener noreferrer">学校求助渠道</a>'+
    '<p>如有紧迫人身危险，请立即联系当地紧急服务。</p>'+
    '<a class="hotline-link" href="tel:120">中国大陆医疗急救 120</a><button type="button">返回</button>';
  document.body.append(help);
  helpButton.onclick=event=>{event.stopPropagation();help.showModal()};
  help.querySelector('button').onclick=()=>help.close();
  function helpLink(value){
    if(!value)return;
    try{
      const u=new URL(value);
      if(!(u.protocol==='https:'&&!u.username&&!u.password)&&!/^tel:\+?\d[\d-]{2,25}$/.test(value))return;
      const link=help.querySelector('#spaceSchool');
      link.href=u.href;
      link.hidden=false;
      if(u.protocol==='https:')link.target='_blank';
    }catch{}
  }

  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('jwx-campus'):null;
  const lifetime=new AbortController();
  let session=null, campus=null, records=null, transient=null;
  let ended=false, ready=false, exiting=false, hidden=document.hidden;
  let revision=0, dirty=false, saving=false, deadline=0, nextCheck=0, checkId=0;
  let renewal=null, expiryCheck=null, nextRenewal=0;
  const closed='当前会话或授权已失效，原页面已清空。请重新登录或确认授权。';
  const expired='会话已到期，临时内容已清空。请重新登录。';
  const changed='记录已在其他页面更新。请重新核实以读取最新内容，本页未保存的修改不会覆盖它。';
  const offline='无法确认当前会话，已清空个人内容。恢复网络后请重新核实。人工求助仍可使用。';
  const saveFailed='未能确认保存结果，已停止继续写入。请重新核实账号里的记录，不会自动重发。';
  const timer=setInterval(tick,1000);

  function shield(message,finished=false){
    document.querySelector('#chatDrawer[open]')?.close();
    campus?.hide?.();
    app.hidden=true;
    app.inert=true;
    if(document.querySelector('#dialog')?.open)document.querySelector('#dialog').close();
    cover.querySelector('p').textContent=message;
    cover.querySelector('.row').hidden=!finished;
    cover.hidden=false;
    nav.hidden=true;
    exit.hidden=true;
    guestLabel.hidden=true;
    status.hidden=true;
  }
  function reveal(){
    if(ended||hidden||exiting||!ready||document.hidden)return;
    if(Date.now()>=deadline)return checkExpiry();
    cover.hidden=true;
    nav.hidden=false;
    exit.hidden=false;
    guestLabel.hidden=!session.guest || !!campus?.device;
    if(session.guestOnly){
      guestLabel.textContent='校内游客试用';
      if(session.accountOrigin){
        const link=document.createElement('a');
        link.href='/account';
        link.textContent='账号入口';
        guestLabel.replaceChildren(link);
      }
    }
    status.hidden=false;
    app.hidden=false;
    setBusy(saving);
  }
  function stop(message){
    if(ended)return;
    if(session?.guest&&!campus?.device?.save&&(message===closed||message===expired)){
      message='游客体验已结束或授权已更改，本页临时内容已清空。请重新进入游客体验。';
      cover.querySelector('a[href="/"]').textContent='重新进入游客体验';
    }
    ended=true;
    ++checkId;
    shield(message,true);
    clearInterval(timer);
    lifetime.abort();
    channel?.close();
    saving=false;
    dirty=false;
    try{campus?.clear?.();}finally{
      app.replaceChildren();
      for(const store of [records,transient]){
        if(store)for(const key of Object.keys(store))delete store[key];
      }
      session=campus=records=transient=null;
      document.body.removeAttribute('data-saving');
    }
  }

  function memory(seed,onEdit){
    const store=Object.assign(Object.create(null),seed);
    return Object.defineProperties(store,{
      getItem:{value:key=>store[key]??null},
      setItem:{value(key,value){
        if(ended||exiting)throw Error(closed);
        if(store[key]===String(value))return;
        store[key]=String(value);
        onEdit?.();
      }},
      removeItem:{value(key){
        if(ended||exiting)throw Error(closed);
        if(!Object.hasOwn(store,key))return;
        delete store[key];
        onEdit?.();
      }}
    });
  }

  async function request(url,options={}){
    if(ended||exiting&&url!=='/auth/logout')throw Error(closed);
    // Another tab may have extended this session. Check before trusting a stale timer.
    if(url!=='/api/session'&&deadline&&Date.now()>=deadline){
      await checkExpiry();
      if(ended||Date.now()>=deadline)throw Error(closed);
    }
    if(url==='/api/chat/stream'&&session?.guest&&(renewal||canRenewGuest())){
      await extendSession();
      if(ended||exiting)throw Error(closed);
    }
    const endpoint=new URL(url,location.origin);
    if(endpoint.origin!==location.origin||endpoint.username||endpoint.password)throw Error('不允许跨站请求。');
    const headers=new Headers(options.headers);
    if(session)headers.set('X-Workspace',session.binding);
    if((options.method||'GET').toUpperCase()!=='GET'){
      if(!session)throw Error(closed);
      headers.set('X-CSRF-Token',session.csrf);
    }
    const signals=[lifetime.signal,options.signal,AbortSignal.timeout(
      ['/api/chat/stream','/api/title','/api/daily','/api/reflection','/api/assessment/explain','/api/review/generate','/api/guest-review/generate','/api/care'].includes(url)?130000:15000
    )].filter(Boolean);
    // WebKit sends Origin: null on same-origin POSTs under the page's no-referrer policy.
    // Limit the override to this same-origin wrapper and never include the page path or query.
    const response=await fetch(endpoint.href,{...options,headers,credentials:'same-origin',cache:'no-store',
      mode:'same-origin',referrerPolicy:'origin',redirect:'error',signal:AbortSignal.any(signals)});
    if(ended)throw Error(closed);
    if((response.status===401||response.status===403)&&url==='/api/chat/stream'){
      // A rejected send alone does not establish that the session was revoked.
      // Recheck identity and consent under the cover. Never replay the message.
      await verify(true);
      if(ended||exiting)throw Error(closed);
      if(session.model)throw Error('这条消息未能发送，草稿已保留。请再试一次。');
    }else if((response.status===401||response.status===403)&&!(url==='/api/renew'&&session?.guest)){
      stop(closed);
      throw Error(closed);
    }
    return response;
  }

  async function json(path,body){
    const response=await request(path,body===undefined?{}:{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    if(!response.ok)throw Object.assign(Error(),{status:response.status});
    const value=await response.json();
    if(ended)throw Error(closed);
    return value;
  }

  function setBusy(value){
    app.inert=value;
    nav.inert=value;
    exit.disabled=value;
  }

  // Coalesce synchronous writes (e.g. clear all conversations) into one conditional save.
  // Every later batch starts only after the server acknowledges its predecessor.
  function scheduleSave(){
    dirty=true;
    if(saving)return;
    saving=true;
    savingNote.hidden=false;
    setBusy(true);
    document.body.dataset.saving='';
    queueMicrotask(flush);
  }
  async function flush(){
    try{
      while(!ended&&dirty){
        dirty=false;
        const saved=await json('/api/records',{revision,data:records});
        if(saved.revision!==revision+1)throw Error();
        revision=saved.revision;
        campus.device?.persist();
        if(saved.reviews){
          campus.reviews=saved.reviews;
          campus.refreshReviews?.();
        }
        channel?.postMessage('records');
      }
    }catch(e){
      stop(e.status===409?changed:saveFailed);
    }finally{
      saving=false;
      savingNote.hidden=true;
      document.body.removeAttribute('data-saving');
      if(!ended&&cover.hidden)setBusy(false);
    }
  }

  async function guestReview(operation,body,signal){
    if(operation!=='generate'||!session?.guest||!session.reviewAvailable)throw Error('请先开启 AI 服务。');
    const response=await request('/api/guest-review/generate',{
      method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    if(!response.ok)throw Error('暂时无法生成 AI 回顾，请检查所选内容或改用本页回顾。');
    return response.json();
  }
  // Only signed-in users can save or delete a review in the vault.
  async function reviewRequest(operation,body,signal){
    if(ended||exiting||saving)throw Error('请等待账号同步完成。');
    const write=operation==='save'||operation==='delete';
    if(write){
      saving=true;
      savingNote.hidden=false;
      setBusy(true);
    }
    try{
      if(operation==='preview'||operation==='delete')body={...body,revision};
      const response=await request('/api/review/'+operation,{
        method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
      });
      const data=await response.json();
      if(ended||exiting)throw Error(closed);
      if(!response.ok){
        if(response.status===409){
          if(write)stop(changed);
          else await verify(true);
        }
        throw Object.assign(Error(data.error||'暂时无法完成，请重新核对。'),{handled:true});
      }
      if(write){
        if(data.revision!==revision+1||!Array.isArray(data.reviews))throw Error();
        revision=data.revision;
        campus.reviews=data.reviews;
        channel?.postMessage('records');
      }
      return data;
    }catch(error){
      if(write&&!error.handled)stop(saveFailed);
      if(error.handled)throw error;
      throw Error('连接中断，未自动重新发送。请重新核对后再试。');
    }finally{
      if(write){
        saving=false;
        savingNote.hidden=true;
        if(!ended&&dirty)scheduleSave();
        else if(!ended&&cover.hidden)setBusy(false);
      }
    }
  }

  function accept(info,since){
    if(!info.authenticated||info.domain!=='student'||!info.core||!info.binding||!info.csrf||
       (info.independent===true&&(typeof info.guest!=='boolean'||info.preview!==false))||
       (info.guest&&(info.independent!==true||info.revision!==0))||
       ![info.now,info.absolute,info.idle,info.expires].every(Number.isFinite)||
       (session&&['binding','independent','guest','preview','model','modelAvailable','reviewAvailable','guides','csrf','careRole'].some(k=>session[k]!==info[k]))){
      stop(closed);
      return false;
    }
    session=info;
    deadline=since+1000*(Math.min(info.absolute,info.idle,info.expires)-info.now);
    if(deadline<=Date.now()){stop(expired);return false;}
    nextCheck=Date.now()+20000;
    tick();
    return !ended;
  }

  async function verify(mask=false){
    if(!ready||ended||exiting)return;
    if(mask)shield('正在核对登录状态与记录…');
    const id=++checkId, base=revision, started=Date.now();
    nextCheck=started+20000;
    try{
      const data=await json('/api/session');
      if(id!==checkId||ended||exiting)return;
      if(!accept(data,started))return;
      if(!saving&&base===revision&&data.revision!==revision)return stop(changed);
      reveal();
    }catch{
      if(id===checkId&&!exiting)stop(offline);
    }
  }

  function checkExpiry(){
    if(!session?.guest||!ready||exiting)return stop(expired);
    if(!expiryCheck)expiryCheck=verify(true).finally(()=>{expiryCheck=null;});
    return expiryCheck;
  }

  function tick(){
    if(!session||ended||exiting)return;
    const left=Math.ceil((deadline-Date.now())/1000);
    if(left<=0)return checkExpiry();
    if(!hidden&&Date.now()>=nextCheck)void verify();
    // Renewal cannot postpone an absolute cutoff or an imminent eligibility cutoff.
    const warning=!session.independent&&session.warning;
    const cutoff=Math.min(session.absolute,warning||Infinity);
    const absolute=cutoff<=session.idle||session.expires<session.idle||cutoff-session.expires+left<=300;
    const near=left<=300;
    clock.hidden=!near&&!warning;
    if(clock.hidden)return;
    const expiring=session.guest&&!campus?.device?.save?'游客会话即将结束，本页内容将清除。':'本次会话不可续期，请及时保存当前小结或完成操作。';
    const label=near?(absolute?expiring:'即将因空闲退出。'):
      '校方资格同步暂时中断，本次会话最早可能在 '+new Date(warning*1000).toLocaleTimeString('zh-CN')+' 结束。';
    const text=clock.querySelector('span');
    if(text.textContent!==label)text.textContent=label;
    clock.querySelector('time').textContent=near?Math.floor(left/60)+':'+String(left%60).padStart(2,'0'):'';
    renew.hidden=!near||absolute;
  }

  function canRenewGuest(){
    const left=(deadline-Date.now())/1000;
    return session?.guest&&Date.now()>=nextRenewal&&left>0&&left<=300&&session.expires===session.idle&&
      session.absolute-session.expires+left>300;
  }
  // Only real composition or sending counts as activity. Polling cannot keep a guest alive.
  app.addEventListener('input',event=>{
    if(event.isTrusted&&event.target.id==='chat'&&!hidden&&!exiting&&canRenewGuest())void extendSession();
  });
  function extendSession(){
    if(!renewal)renewal=renewSession().finally(()=>{renewal=null;});
    return renewal;
  }
  async function renewSession(){
    renew.disabled=true;
    nextRenewal=Date.now()+30000;
    try{
      await json('/api/renew',{});
      await verify();
    }catch{
      // A hard cutoff can move inside the five-minute window during the round trip.
      if(session?.guest)await verify(true);
      else stop('未能确认续期，请重新核实登录状态。');
    }
    finally{renew.disabled=false;}
  }
  renew.onclick=()=>{
    if(!ended&&!exiting&&!renew.hidden&&!renew.disabled)void extendSession();
  };
  exit.onclick=async event=>{
    event.stopPropagation();
    if(ended||saving||exiting||!ready)return;
    exiting=true;
    shield('正在退出…');
    try{
      const {redirect}=await json('/auth/logout',{});
      const target=new URL(redirect,session.independent?location.origin:undefined);
      if(target.username||target.password)throw Error();
      if(session.independent){
        const local=target.protocol==='http:'&&(['localhost','127.0.0.1'].includes(target.hostname)||session.guestOnly);
        if(target.href!==location.origin+'/'||(!local&&target.protocol!=='https:'))throw Error();
      }else{
        const local=session.preview&&target.hostname==='127.0.0.1'&&target.port===location.port&&target.protocol==='http:';
        if(target.origin!==session.loginOrigin||(!local&&target.protocol!=='https:'))throw Error();
      }
      channel?.postMessage('reset');
      stop(session.independent?'已退出交我心。':'已退出交我心，正在确认学校登录状态。');
      location.replace(target.href);
    }catch{stop('未能确认退出结果。请恢复网络后重新核实账号，并再次退出。');}
  };
  document.addEventListener('click',event=>{
    if(saving&&event.target.closest('a[href="/account"],#spaceExit')){
      event.preventDefault();
      event.stopImmediatePropagation();
      savingNote.focus();
    }
  },true);
  window.addEventListener('beforeunload',event=>{
    if(!saving)return;
    event.preventDefault();
    event.returnValue='';
  });
  function conceal(){
    hidden=true;
    if(!ended&&!exiting)shield('个人内容已遮挡。');
  }
  function restore(){
    hidden=document.hidden;
    if(!hidden&&!ended)void verify(true);
  }
  window.addEventListener('pagehide',e=>{
    conceal();
    // A browser Back action must not restore a guest conversation after leaving the page.
    if(e.persisted&&session?.guest&&!exiting){
      stop(closed);
      window.addEventListener('pageshow',()=>location.reload(),{once:true});
      return;
    }
    if(!e.persisted&&!exiting)stop(closed);
  });
  window.addEventListener('pageshow',e=>{if(e.persisted)restore()});
  document.addEventListener('visibilitychange',()=>document.hidden?conceal():restore());
  window.addEventListener('offline',()=>stop(saving?saveFailed:offline));
  if(channel)channel.onmessage=e=>{
    if(e.data==='reset'||e.data==='records')void verify(true);
  };

  async function start(){
    shield('正在核对登录状态与记录…');
    try{
      let since=Date.now();
      const identity=await json('/api/session');
      helpLink(identity.hotline);
      if(!accept(identity,since))return;
      const snapshot=session.guest?{revision:0,data:{}}:await json('/api/records');
      since=Date.now();
      if(!accept(await json('/api/session'),since))return;
      if(!Number.isSafeInteger(snapshot.revision)||session.revision!==snapshot.revision)return stop(changed);
      revision=snapshot.revision;
      let device;
      if(session.independent && typeof openDevice==='function'){
        try{device=await openDevice(session.deviceKey)}
        catch{
          device=await openDevice(null);
          savingNote.insertAdjacentHTML('afterend','<span role="alert">无法打开本机存储，本次不在本机保存。</span>');
        }
      }
      if(ended)return;
      const signedIn=!session.guest;
      const persist=()=>device?.save?.(records);
      records=memory(signedIn?snapshot.data:device?.records||{},()=>{
        if(signedIn)scheduleSave();
        else persist();
      });
      if(device){
        device.persist=persist;
        // The server revision is authoritative for signed-in accounts, including cross-device clears.
        if(signedIn&&device.records&&JSON.stringify(device.records)!==JSON.stringify(snapshot.data))persist();
      }
      transient=memory({'jiaowoxin-informed-consent-v6':'accepted'});
      const {model,modelAvailable,reviewAvailable,guides,preview,view,independent,guest,guestOnly,directoryAvailable}=session;
      campus={device,model,modelAvailable,reviewAvailable,guides,preview,view,independent,guest,guestOnly,directoryAvailable,
        careRole:session.careRole,modelRecipient:session.modelRecipient,
        reviews:snapshot.reviews||[],reviewRequest:guest?guestReview:reviewRequest};
      if(guestOnly){
        cover.querySelector('a[href="/"]').textContent='返回体验入口';
        cover.querySelector('a[href="/account"]').textContent='体验设置';
      }
      if(guest)exit.title='结束体验';
      previewLabel.hidden=!preview;
      boot(records,transient,request,campus);
      ready=true;
      reveal();
    }catch{stop(offline);}
  }
  void start();
})();
