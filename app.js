/* snapnote. — local-only study camera. No audio, analytics, cloud, or uploads. */
'use strict';
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const COLORS = ['#86a0ff','#f8b77e','#8fdec1','#dda5f6','#84cae8','#f2a3a3','#d3d18c'];
const DB_NAME = 'snapnote-local-v1';
const DB_VERSION = 1;
let db, currentTab = 'library', currentFolder = null, cameraFacing = 'environment';
let stream = null, cameraSerial = 0, cameraBusy = false;
let galleryURLs = [], viewerURL = null, viewerPhotos = [], viewerIndex = 0, toastTimer;

const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const html = (v) => String(v).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const r2p = req => new Promise((resolve,reject) => { req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error); });
const txDone = tx => new Promise((resolve,reject) => {tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('저장 작업이 취소됐어.'));});
const dateText = ms => new Date(ms).toLocaleDateString('ko-KR',{month:'2-digit',day:'2-digit'});
const dateLong = ms => new Date(ms).toLocaleString('ko-KR',{year:'numeric',month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'});
const formatSize = bytes => bytes > 1024*1024*1024 ? `${(bytes/1024**3).toFixed(2)} GB` : bytes > 1024*1024 ? `${(bytes/1024**2).toFixed(1)} MB` : `${(bytes/1024).toFixed(0)} KB`;
function toast(message){ const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2800); }
function fail(err){ console.error(err);toast(err?.message || '작업을 완료하지 못했어.'); }

function openDB(){return new Promise((resolve,reject)=>{
  if(!('indexedDB' in window)) return reject(new Error('이 브라우저는 로컬 사진 저장을 지원하지 않아.'));
  const request=indexedDB.open(DB_NAME,DB_VERSION);
  request.onupgradeneeded=()=>{
    const d=request.result;
    if(!d.objectStoreNames.contains('folders')) d.createObjectStore('folders',{keyPath:'id'});
    if(!d.objectStoreNames.contains('photos')){const s=d.createObjectStore('photos',{keyPath:'id'});s.createIndex('folderId','folderId',{unique:false});}
    if(!d.objectStoreNames.contains('meta'))d.createObjectStore('meta',{keyPath:'key'});
  };
  request.onsuccess=()=>resolve(request.result);
  request.onerror=()=>reject(request.error);
});}
function getAll(store){return r2p(db.transaction(store,'readonly').objectStore(store).getAll());}
function getOne(store,key){return r2p(db.transaction(store,'readonly').objectStore(store).get(key));}
function put(store,value){const tx=db.transaction(store,'readwrite');const done=txDone(tx);tx.objectStore(store).put(value);return done;}
function remove(store,key){const tx=db.transaction(store,'readwrite');const done=txDone(tx);tx.objectStore(store).delete(key);return done;}
async function bootstrap(){
  db=await openDB();
  if(!(await getOne('meta','initialized'))){
    const tx=db.transaction(['folders','meta'],'readwrite');const done=txDone(tx);
    ['국어','수학','영어'].forEach((name,i)=>tx.objectStore('folders').put({id:uid(),name,color:COLORS[i],createdAt:Date.now()+i}));
    tx.objectStore('meta').put({key:'initialized',value:true});await done;
  }
  await renderFolders(); await updateFolderSelector(); updateStorage();
  if('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(console.info);
}

async function showTab(tab){
  if(!['library','camera','settings'].includes(tab)) return;
  const previous=currentTab;currentTab=tab;
  $$('.page').forEach(p=>p.classList.toggle('active',p.id===tab+'-page'));
  $$('.nav-item').forEach(b=>{b.classList.toggle('active',b.dataset.tab===tab);b.dataset.tab===tab?b.setAttribute('aria-current','page'):b.removeAttribute('aria-current');});
  if(previous==='camera'&&tab!=='camera')stopCamera();
  if(tab==='library')currentFolder ? await renderGallery() : await renderFolders();
  if(tab==='camera'){await updateFolderSelector();await startCamera();}
  if(tab==='settings')updateStorage();
  window.scrollTo({top:0,behavior:'instant'});
}
async function renderFolders(){
  const folders=(await getAll('folders')).sort((a,b)=>a.createdAt-b.createdAt);
  const photos=await getAll('photos'); const counts=new Map();for(const p of photos)counts.set(p.folderId,(counts.get(p.folderId)||0)+1);
  $('#total-label').textContent=`사진 ${photos.length}장`;
  const grid=$('#folder-grid');
  grid.innerHTML=folders.map(f=>`<button class="folder-card" data-folder="${html(f.id)}" style="--folder-color:${COLORS.includes(f.color)?f.color:COLORS[0]}"><div class="folder-card-top"><span class="folder-icon"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3.5 8a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V8Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg></span><span class="folder-arrow">↗</span></div><div class="folder-name">${html(f.name)}</div><div class="folder-count">사진 ${counts.get(f.id)||0}장</div></button>`).join('')+'<button class="add-card" id="grid-add-folder"><span class="add-circle">＋</span><span>새 과목</span></button>';
  grid.querySelectorAll('[data-folder]').forEach(b=>b.onclick=()=>openFolder(b.dataset.folder));
  $('#grid-add-folder').onclick=()=>createFolderDialog();
  updateStorage();
}
async function updateFolderSelector(preferred){
  const folders=(await getAll('folders')).sort((a,b)=>a.createdAt-b.createdAt);
  const select=$('#camera-folder');let old=preferred||select.value;
  select.innerHTML=folders.map(f=>`<option value="${html(f.id)}">${html(f.name)}</option>`).join('');
  if(folders.some(f=>f.id===old))select.value=old;
  else if(currentFolder && folders.some(f=>f.id===currentFolder))select.value=currentFolder;
  $('#shoot-btn').disabled=!folders.length||!stream||cameraBusy;
}
async function openFolder(id){
  if(!(await getOne('folders',id)))return;
  currentFolder=id;$('#folders-view').hidden=true;$('#folder-view').hidden=false;
  await showTab('library');
}
async function renderGallery(){
  if(!currentFolder)return;
  const folder=await getOne('folders',currentFolder);
  if(!folder){currentFolder=null;$('#folder-view').hidden=true;$('#folders-view').hidden=false;return renderFolders();}
  $('#folder-title').textContent=folder.name;
  galleryURLs.forEach(URL.revokeObjectURL);galleryURLs=[];
  const photos=(await getAll('photos')).filter(p=>p.folderId===currentFolder).sort((a,b)=>b.createdAt-a.createdAt);
  $('#folder-subtitle').textContent=`${photos.length}장의 사진`;
  $('#empty-gallery').hidden=photos.length>0;
  const grid=$('#photo-grid');
  grid.innerHTML='';
  const frag=document.createDocumentFragment();
  photos.forEach((p,i)=>{
    const btn=document.createElement('button');btn.className='photo-tile';btn.setAttribute('aria-label',`${dateLong(p.createdAt)} 사진 보기`);
    const image=document.createElement('img');image.loading='lazy';image.alt=`${folder.name} 사진 ${i+1}`;
    const url=URL.createObjectURL(p.thumb||p.blob);galleryURLs.push(url);image.src=url;
    const date=document.createElement('span');date.className='date-badge';date.textContent=dateText(p.createdAt);
    btn.append(image,date);btn.onclick=()=>openViewer(photos,i);frag.append(btn);
  });grid.append(frag);
}

function dialog({title,description='',value=null,placeholder='',confirm='확인',danger=false}){
  return new Promise(resolve=>{
    const overlay=$('#modal-overlay'),body=$('#modal-body');
    const inputPart=value!==null?`<label for="modal-input">이름</label><input type="text" id="modal-input" maxlength="24" placeholder="${html(placeholder)}" value="${html(value)}" autocomplete="off" />`:'';
    body.innerHTML=`<h2>${html(title)}</h2><p>${html(description)}</p>${inputPart}<div class="dialog-actions"><button class="btn-cancel" id="modal-cancel">취소</button><button class="${danger?'btn-danger':'btn-confirm'}" id="modal-confirm">${html(confirm)}</button></div>`;
    overlay.hidden=false;const inp=$('#modal-input');
    const close=v=>{overlay.hidden=true;body.innerHTML='';overlay.onclick=null;document.removeEventListener('keydown',onKey);resolve(v);};
    const onKey=e=>{if(e.key==='Escape')close(null);else if(e.key==='Enter'){e.preventDefault();submit();}};
    const submit=()=>close(inp?inp.value:true);$('#modal-cancel').onclick=()=>close(null);$('#modal-confirm').onclick=submit;
    overlay.onclick=e=>{if(e.target===overlay)close(null);};document.addEventListener('keydown',onKey);
    inp?.focus();inp?.select();
  });
}
async function createFolderDialog(){
  const name=(await dialog({title:'새 과목 만들기',description:'사진을 정리할 과목 이름을 입력해.',value:'',placeholder:'예: 물리, 화학, 오답노트',confirm:'만들기'}))?.trim();
  if(name===undefined)return null;if(!name){toast('과목 이름을 입력해 줘.');return null;}
  const all=await getAll('folders');if(all.some(f=>f.name.toLocaleLowerCase()===name.toLocaleLowerCase())){toast('이미 있는 과목 이름이야.');return null;}
  const folder={id:uid(),name,color:COLORS[all.length%COLORS.length],createdAt:Date.now()};
  await put('folders',folder);await renderFolders();await updateFolderSelector(folder.id);toast(`${name} 과목을 만들었어.`);
  return folder;
}
async function renameCurrentFolder(){
  const folder=await getOne('folders',currentFolder);if(!folder)return;
  const name=(await dialog({title:'과목 이름 변경',description:'저장된 사진은 그대로 유지돼.',value:folder.name,confirm:'변경'}))?.trim();
  if(name===undefined)return;if(!name){toast('이름은 비워 둘 수 없어.');return;}
  const all=await getAll('folders');if(all.some(f=>f.id!==folder.id&&f.name.toLocaleLowerCase()===name.toLocaleLowerCase())){toast('같은 이름의 과목이 있어.');return;}
  folder.name=name;await put('folders',folder);await renderGallery();await updateFolderSelector();toast('과목 이름을 변경했어.');
}
async function deleteFolder(id){
  const folder=await getOne('folders',id);if(!folder)return;
  const photos=(await getAll('photos')).filter(p=>p.folderId===id);
  const result=await dialog({title:`${folder.name} 삭제`,description:`이 과목과 사진 ${photos.length}장이 이 기기에서 삭제돼. 복원하려면 미리 백업해야 해.`,confirm:'삭제하기',danger:true});
  if(result===null)return;
  const tx=db.transaction(['folders','photos'],'readwrite');const done=txDone(tx);tx.objectStore('folders').delete(id);for(const p of photos)tx.objectStore('photos').delete(p.id);await done;
  if(currentFolder===id){currentFolder=null;$('#folder-view').hidden=true;$('#folders-view').hidden=false;}
  await renderFolders();await updateFolderSelector();toast('과목을 삭제했어.');
}
async function manageFolders(){
  const folders=(await getAll('folders')).sort((a,b)=>a.createdAt-b.createdAt);
  const body=$('#modal-body'), overlay=$('#modal-overlay');
  body.innerHTML=`<h2>과목 관리</h2><p>과목을 삭제하면 그 안에 있는 사진도 삭제돼.</p><div>${folders.map(f=>`<div class="manage-item"><span>${html(f.name)}</span><button data-remove="${html(f.id)}">삭제</button></div>`).join('')||'<p>등록된 과목이 없어.</p>'}</div><div class="dialog-actions"><button class="btn-cancel" id="close-manage">닫기</button></div>`;
  overlay.hidden=false;const close=()=>{overlay.hidden=true;overlay.onclick=null;document.removeEventListener('keydown',esc);};
  const esc=e=>{if(e.key==='Escape')close();};document.addEventListener('keydown',esc);
  overlay.onclick=e=>{if(e.target===overlay)close();};$('#close-manage').onclick=close;
  body.querySelectorAll('[data-remove]').forEach(b=>b.onclick=async()=>{const id=b.dataset.remove;close();await deleteFolder(id);});
}

function stopCamera(){
  ++cameraSerial;
  if(stream){stream.getTracks().forEach(track=>track.stop());stream=null;}
  const vid=$('#camera-video');vid.pause();vid.srcObject=null;
  $('#shoot-btn').disabled=true;
}
async function startCamera(){
  if(currentTab!=='camera')return;
  stopCamera();const serial=cameraSerial;
  const box=$('#camera-placeholder'),message=$('#camera-placeholder-text'),retry=$('#retry-camera');
  box.hidden=false;retry.hidden=true;message.textContent='카메라 연결 중...';
  if(!navigator.mediaDevices?.getUserMedia){message.textContent='카메라를 사용할 수 없어. HTTPS 주소에서 Chrome이나 Safari로 열어 줘.';return;}
  try{
    let acquired;
    try{acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:cameraFacing},width:{ideal:2560},height:{ideal:1920}}});}
    catch(e){if(e.name==='OverconstrainedError'||e.name==='NotFoundError')acquired=await navigator.mediaDevices.getUserMedia({audio:false,video:true});else throw e;}
    if(serial!==cameraSerial||currentTab!=='camera'){acquired.getTracks().forEach(t=>t.stop());return;}
    stream=acquired;
    const vid=$('#camera-video');vid.classList.toggle('front',cameraFacing==='user');vid.srcObject=stream;await vid.play();
    if(serial!==cameraSerial)return;
    box.hidden=true;$('#shoot-btn').disabled=!$('#camera-folder').value;
  }catch(e){
    if(serial!==cameraSerial)return;
    console.error('Camera:',e);
    const messages={NotAllowedError:'카메라 권한이 차단됐어. 브라우저 주소창에서 권한을 허용해 줘.',NotFoundError:'사용할 수 있는 카메라를 찾지 못했어.',NotReadableError:'다른 앱에서 카메라를 사용 중이거나 카메라를 열 수 없어.',SecurityError:'카메라는 보안 연결(HTTPS)에서만 실행돼.'};
    message.textContent=messages[e.name]||`카메라를 열지 못했어. (${e.name||'오류'})`;
    retry.hidden=false;
  }
}
const imageBlob=(canvas,mime='image/webp',quality=.9)=>new Promise((res,rej)=>canvas.toBlob(b=>b?res(b):rej(new Error('사진 변환에 실패했어.')),mime,quality));
function drawVideo(video,max){
  const w=video.videoWidth,h=video.videoHeight;if(!w||!h)throw new Error('카메라 화면이 아직 준비되지 않았어.');
  const factor=Math.min(1,max/Math.max(w,h));const c=document.createElement('canvas');c.width=Math.round(w*factor);c.height=Math.round(h*factor);
  const ctx=c.getContext('2d',{alpha:false});if(!ctx)throw new Error('캔버스를 사용할 수 없어.');
  if(cameraFacing==='user'){ctx.translate(c.width,0);ctx.scale(-1,1);}ctx.drawImage(video,0,0,c.width,c.height);return c;
}
async function shrinkBlob(blob,max=460){
  let bitmap,objectURL;
  try{
    if('createImageBitmap' in window)bitmap=await createImageBitmap(blob);
    else {objectURL=URL.createObjectURL(blob);bitmap=await new Promise((res,rej)=>{const im=new Image();im.onload=()=>res(im);im.onerror=rej;im.src=objectURL;});}
    const f=Math.min(1,max/Math.max(bitmap.width,bitmap.height));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(bitmap.width*f));canvas.height=Math.max(1,Math.round(bitmap.height*f));canvas.getContext('2d',{alpha:false}).drawImage(bitmap,0,0,canvas.width,canvas.height);
    return await imageBlob(canvas,'image/webp',.7);
  }finally{bitmap?.close?.();if(objectURL)URL.revokeObjectURL(objectURL);}
}
async function shoot(){
  if(cameraBusy||!stream)return;
  const folderId=$('#camera-folder').value;if(!folderId||!(await getOne('folders',folderId))){toast('먼저 과목을 만들어 줘.');return;}
  cameraBusy=true;$('#shoot-btn').disabled=true;
  try{
    const canvas=drawVideo($('#camera-video'),2600);
    let blob=await imageBlob(canvas,'image/webp',.9);
    if(blob.type!=='image/webp')blob=await imageBlob(canvas,'image/jpeg',.9);
    let thumb;try{thumb=await shrinkBlob(blob);}catch{thumb=blob;}
    await put('photos',{id:uid(),folderId,blob,thumb,createdAt:Date.now(),width:canvas.width,height:canvas.height});
    if(navigator.storage?.persist)navigator.storage.persist().catch(()=>{});
    toast('과목에 사진을 저장했어 ✓');
    updateStorage();
  }catch(e){fail(e?.name==='QuotaExceededError'?new Error('기기 저장 공간이 부족해. 백업 후 정리해 줘.'):e);}
  finally{cameraBusy=false;$('#shoot-btn').disabled=!stream||!$('#camera-folder').value;}
}

function closeViewer(){ $('#viewer').hidden=true;if(viewerURL){URL.revokeObjectURL(viewerURL);viewerURL=null;} }
function openViewer(photos,index){viewerPhotos=photos;viewerIndex=index;$('#viewer').hidden=false;updateViewer();}
function updateViewer(){
  const p=viewerPhotos[viewerIndex];if(!p){closeViewer();return;}
  if(viewerURL)URL.revokeObjectURL(viewerURL);
  viewerURL=URL.createObjectURL(p.blob);$('#viewer-img').src=viewerURL;
  $('#viewer-info').textContent=dateLong(p.createdAt);
  $('#viewer-counter').textContent=`${viewerIndex+1} / ${viewerPhotos.length}`;
  $('#viewer-prev').disabled=viewerIndex<=0;$('#viewer-next').disabled=viewerIndex>=viewerPhotos.length-1;
}
async function deletePhoto(){
  const p=viewerPhotos[viewerIndex];if(!p)return;
  const yes=await dialog({title:'사진 삭제',description:'이 사진을 이 기기에서 영구 삭제할까?',confirm:'삭제하기',danger:true});
  if(yes===null)return;
  await remove('photos',p.id);viewerPhotos.splice(viewerIndex,1);viewerIndex=Math.min(viewerIndex,viewerPhotos.length-1);
  viewerPhotos.length?updateViewer():closeViewer();await renderGallery();toast('사진을 삭제했어.');
}
async function updateStorage(){
  try{
    const photos=await getAll('photos');const bytes=photos.reduce((sum,p)=>sum+(p.blob?.size||0)+(p.thumb?.size||0),0);
    $('#storage-label').textContent=`사용 ${formatSize(bytes)}`;
    let text=`사진 파일 약 ${formatSize(bytes)} · ${photos.length}장`;
    if(navigator.storage?.estimate){const e=await navigator.storage.estimate();if(e.quota)text+=` · 브라우저 할당 가능 공간 ${formatSize(e.quota)}`;}
    $('#storage-detail').textContent=text;
  }catch(e){console.warn(e);}
}

// Minimal standards-compliant ZIP writer/reader; stored (no compression) entries.
// The photos are already compressed, so a no-compression ZIP is space-efficient.
const encoder=new TextEncoder(),decoder=new TextDecoder();
const crcTable=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?(0xedb88320^(c>>>1)):c>>>1;t[n]=c>>>0;}return t;})();
function crc32(data){let c=0xffffffff;for(const x of data)c=crcTable[(c^x)&255]^(c>>>8);return(c^0xffffffff)>>>0;}
const w16=(v,i,n)=>v.setUint16(i,n,true),w32=(v,i,n)=>v.setUint32(i,n>>>0,true);
function zipMake(entries){
  const chunks=[],central=[];let offset=0;const append=b=>{chunks.push(b);offset+=b.length;};
  for(const {name,data} of entries){
    const n=encoder.encode(name),c=crc32(data),head=new Uint8Array(30+n.length),v=new DataView(head.buffer);
    w32(v,0,0x04034b50);w16(v,4,20);w16(v,6,0x0800);w16(v,8,0);w32(v,14,c);w32(v,18,data.length);w32(v,22,data.length);w16(v,26,n.length);head.set(n,30);
    const begin=offset;append(head);append(data);
    const cd=new Uint8Array(46+n.length),d=new DataView(cd.buffer);
    w32(d,0,0x02014b50);w16(d,4,20);w16(d,6,20);w16(d,8,0x0800);w32(d,16,c);w32(d,20,data.length);w32(d,24,data.length);w16(d,28,n.length);w32(d,42,begin);cd.set(n,46);central.push(cd);
  }
  const start=offset;for(const c of central)append(c);
  const end=new Uint8Array(22),v=new DataView(end.buffer);w32(v,0,0x06054b50);w16(v,8,central.length);w16(v,10,central.length);w32(v,12,offset-start);w32(v,16,start);append(end);
  return new Blob(chunks,{type:'application/zip'});
}
function zipRead(buffer){
  const data=new Uint8Array(buffer),v=new DataView(buffer);let eocd=-1;
  for(let i=data.length-22;i>=Math.max(0,data.length-65557);i--)if(v.getUint32(i,true)===0x06054b50){eocd=i;break;}
  if(eocd<0)throw new Error('올바른 ZIP 파일이 아니야.');
  const count=v.getUint16(eocd+10,true),offset=v.getUint32(eocd+16,true),entries=new Map();let p=offset;
  if(count>10000)throw new Error('백업 파일의 항목이 너무 많아.');
  for(let i=0;i<count;i++){
    if(p+46>data.length||v.getUint32(p,true)!==0x02014b50)throw new Error('백업 파일이 손상됐어.');
    const method=v.getUint16(p+10,true),expectedCrc=v.getUint32(p+16,true),size=v.getUint32(p+20,true),n=v.getUint16(p+28,true),ex=v.getUint16(p+30,true),comment=v.getUint16(p+32,true),loc=v.getUint32(p+42,true);
    if(method!==0)throw new Error('이 앱에서 내보낸 압축되지 않은 ZIP만 복원할 수 있어.');
    const name=decoder.decode(data.subarray(p+46,p+46+n));p+=46+n+ex+comment;
    if(loc+30>data.length||v.getUint32(loc,true)!==0x04034b50)throw new Error('손상된 백업 파일이야.');
    const localN=v.getUint16(loc+26,true),localEx=v.getUint16(loc+28,true),start=loc+30+localN+localEx;
    if(start+size>data.length)throw new Error('백업 파일의 사진 데이터가 손상됐어.');
    const bytes=data.slice(start,start+size);if(crc32(bytes)!==expectedCrc)throw new Error(`파일 무결성 검사 실패: ${name}`);
    entries.set(name,bytes);
  }
  return entries;
}
async function backup(){
  const button=$('#export-btn');button.disabled=true;button.textContent='준비 중';
  try{
    const folders=await getAll('folders'),photos=await getAll('photos');
    const meta={app:'snapnote',version:1,exportedAt:new Date().toISOString(),folders,photos:[]}, entries=[];
    for(const p of photos){
      const ext=p.blob.type==='image/jpeg'?'jpg':'webp',path=`photos/${p.id}.${ext}`;
      meta.photos.push({id:p.id,folderId:p.folderId,createdAt:p.createdAt,width:p.width,height:p.height,path,mime:p.blob.type});
      entries.push({name:path,data:new Uint8Array(await p.blob.arrayBuffer())});
    }
    entries.unshift({name:'metadata.json',data:encoder.encode(JSON.stringify(meta,null,2))});
    const archive=zipMake(entries),url=URL.createObjectURL(archive),a=document.createElement('a');
    a.href=url;a.download=`snapnote-backup-${new Date().toISOString().slice(0,10)}.zip`;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    toast(`과목 ${folders.length}개, 사진 ${photos.length}장을 백업했어.`);
  }catch(e){fail(e);}finally{button.disabled=false;button.textContent='백업';}
}
async function restore(file){
  if(!file)return;
  const yes=await dialog({title:'백업 복원',description:'기존 자료는 지우지 않고 ZIP 속 과목과 사진을 합칠게. 같은 사진 ID는 중복 저장하지 않아.',confirm:'복원하기'});
  if(yes===null)return;
  const button=$('#import-btn');button.disabled=true;button.textContent='복원 중';
  try{
    const entries=zipRead(await file.arrayBuffer()),raw=entries.get('metadata.json');
    if(!raw)throw new Error('snapnote 백업이 아니야.');
    const meta=JSON.parse(decoder.decode(raw));
    if(meta.app!=='snapnote'||meta.version!==1||!Array.isArray(meta.folders)||!Array.isArray(meta.photos))throw new Error('지원하지 않는 백업 형식이야.');
    if(meta.photos.length>10000||meta.folders.length>500)throw new Error('백업 파일 크기가 허용 범위를 넘었어.');
    const existingFolders=new Set((await getAll('folders')).map(f=>f.id));
    const existingPhotos=new Set((await getAll('photos')).map(p=>p.id));
    const knownFolders=new Set([...existingFolders,...meta.folders.map(f=>f.id)]);
    let fcount=0,pcount=0;
    for(const f of meta.folders){
      if(typeof f.id!=='string'||typeof f.name!=='string'||f.name.length>100)throw new Error('잘못된 과목 데이터가 있어.');
      if(existingFolders.has(f.id))continue;
      await put('folders',{id:f.id,name:f.name,color:COLORS.includes(f.color)?f.color:COLORS[0],createdAt:Number(f.createdAt)||Date.now()});fcount++;
    }
    for(const p of meta.photos){
      if(typeof p.id!=='string'||typeof p.path!=='string'||!/^photos\/[A-Za-z0-9_-]+\.(jpg|webp)$/.test(p.path)||!knownFolders.has(p.folderId))throw new Error('잘못된 사진 정보가 있어.');
      if(existingPhotos.has(p.id))continue;
      const bytes=entries.get(p.path);if(!bytes)throw new Error('백업에서 사진을 찾지 못했어.');
      const blob=new Blob([bytes],{type:p.mime==='image/jpeg'?'image/jpeg':'image/webp'});
      let thumb;try{thumb=await shrinkBlob(blob);}catch{thumb=blob;}
      await put('photos',{id:p.id,folderId:p.folderId,blob,thumb,createdAt:Number(p.createdAt)||Date.now(),width:Number(p.width)||0,height:Number(p.height)||0});pcount++;
    }
    await renderFolders();await updateFolderSelector();if(currentFolder)await renderGallery();
    toast(`과목 ${fcount}개, 사진 ${pcount}장 복원 완료.`);
  }catch(e){fail(e);}finally{button.disabled=false;button.textContent='복원';$('#import-file').value='';}
}

function wireEvents(){
  $$('.nav-item').forEach(b=>b.addEventListener('click',()=>showTab(b.dataset.tab).catch(fail)));
  $('#more-btn').onclick=()=>showTab('settings').catch(fail);
  $('#add-folder-btn').onclick=()=>createFolderDialog().catch(fail);
  $('#backup-hint-btn').onclick=()=>showTab('settings').catch(fail);
  $('#back-folders').onclick=()=>{currentFolder=null;$('#folder-view').hidden=true;$('#folders-view').hidden=false;renderFolders().catch(fail);};
  $('#rename-folder-btn').onclick=()=>renameCurrentFolder().catch(fail);
  $('#folder-shoot-btn').onclick=$('#empty-shoot-btn').onclick=async()=>{await updateFolderSelector(currentFolder);await showTab('camera');};
  $('#camera-new-folder').onclick=()=>createFolderDialog().catch(fail);
  $('#camera-folder').onchange=()=>{$('#shoot-btn').disabled=!stream||!$('#camera-folder').value||cameraBusy;};
  $('#retry-camera').onclick=()=>startCamera().catch(fail);
  $('#flip-camera').onclick=()=>{cameraFacing=cameraFacing==='environment'?'user':'environment';startCamera().catch(fail);};
  $('#shoot-btn').onclick=()=>shoot().catch(fail);
  $('#viewer-close').onclick=closeViewer;
  $('#viewer-delete').onclick=()=>deletePhoto().catch(fail);
  $('#viewer-prev').onclick=()=>{if(viewerIndex>0){viewerIndex--;updateViewer();}};
  $('#viewer-next').onclick=()=>{if(viewerIndex<viewerPhotos.length-1){viewerIndex++;updateViewer();}};
  $('#export-btn').onclick=()=>backup().catch(fail);
  $('#import-btn').onclick=()=>$('#import-file').click();
  $('#import-file').onchange=e=>restore(e.target.files[0]).catch(fail);
  $('#manage-folders-btn').onclick=()=>manageFolders().catch(fail);
  document.addEventListener('keydown',e=>{if($('#viewer').hidden)return;if(!$('#modal-overlay').hidden)return;if(e.key==='Escape')closeViewer();if(e.key==='ArrowLeft'&&viewerIndex>0){viewerIndex--;updateViewer();}if(e.key==='ArrowRight'&&viewerIndex<viewerPhotos.length-1){viewerIndex++;updateViewer();}});
  document.addEventListener('visibilitychange',()=>{if(document.hidden&&stream)stopCamera();else if(!document.hidden&&currentTab==='camera'&&!stream)startCamera().catch(fail);});
  window.addEventListener('pagehide',stopCamera);
}
wireEvents();bootstrap().catch(err=>{console.error(err);$('#folder-grid').innerHTML=`<p style="color:#f4b4b4">데이터 저장소를 열지 못했어: ${html(err.message)}</p>`;toast('브라우저 저장소를 열 수 없어.');});