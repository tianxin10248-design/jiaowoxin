// One encrypted, revision-checked snapshot per browser guest or signed-in account.
// The decryption key only arrives with an authorized session. Never persist it.
async function openDevice(key) {
  const extras = {photos:{}, reports:[], intro:false};
  if (!key) return {extras};
  const bytes = Uint8Array.from(key.match(/../g), pair => parseInt(pair,16));
  const aes = await crypto.subtle.importKey('raw',bytes,'AES-GCM',false,['encrypt','decrypt']);
  const slot = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)).join('.');
  const db = await new Promise((resolve,reject)=>{
    const req = indexedDB.open('jiaowoxin-v2',1);
    req.onupgradeneeded = ()=>req.result.createObjectStore('vault');
    req.onerror = req.onblocked = ()=>reject(Error('storage'));
    req.onsuccess = ()=>resolve(req.result);
  });
  const current = await new Promise((resolve,reject)=>{
    const req = db.transaction('vault').objectStore('vault').get(slot);
    req.onsuccess = ()=>resolve(req.result);
    req.onerror = ()=>reject(req.error);
  });
  let rev = current?.rev || 0;
  const snapshot = current ? JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    {name:'AES-GCM',iv:current.iv},aes,current.data))) : {extras,records:{}};
  let queue = Promise.resolve(), failed = false, busy = 0;
  function warn(){
    let alert=document.querySelector('#deviceError');
    if(!alert){
      alert=document.createElement('div');
      alert.id='deviceError';
      alert.setAttribute('role','alert');
      document.querySelector('.site-header').append(alert);
    }
    alert.textContent='本机保存失败，可能是存储空间不足或其他窗口更新了记录。请保留此页，核对后再刷新。';
    document.body.classList.add('device-error');
  }
  async function commit(raw){
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({name:'AES-GCM',iv},aes,new TextEncoder().encode(raw));
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('vault','readwrite');
      const store=tx.objectStore('vault');
      const read=store.get(slot);
      read.onsuccess=()=>{
        if((read.result?.rev||0)!==rev) return tx.abort();
        store.put({rev:rev+1,data,iv},slot);
      };
      tx.oncomplete=()=>{rev++;resolve()};
      tx.onabort=()=>reject(Error('storage'));
    });
  }
  window.addEventListener('beforeunload',event=>{
    if(busy){event.preventDefault();event.returnValue=''}
  });
  function save(records){
    const raw=JSON.stringify({records,extras:snapshot.extras});
    busy++;
    queue=queue.then(()=>commit(raw)).then(()=>{
      failed=false;
      document.querySelector('#deviceError')?.remove();
      document.body.classList.remove('device-error');
    }).catch(()=>{failed=true;warn()}).finally(()=>busy--);
    return queue.then(()=>!failed);
  }
  return {...snapshot,save,close:()=>queue.then(()=>db.close())};
}
