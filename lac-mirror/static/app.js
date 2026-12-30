let showArchived=false;

if(location.search.includes("token="))history.replaceState(null,"",location.pathname);

const PRESETS={
  chat:"You are a helpful assistant running locally on Adam's Bazzite machine. Be direct, accurate, and concise unless asked for depth.",
  code:"You are an expert coding assistant running locally. Write complete, working code in fenced blocks with the language named. Explain briefly, note assumptions, and prefer simple robust solutions. When fixing code, show the corrected code, not just a description.",
  codex:"You are a coding agent. Work in small verified steps: inspect before editing, make the smallest change, run tests, report PASS/FAIL with evidence. Use tools; never claim success without running the check. Prefer edit_file/apply_patch over rewrites.",
  create:"You are a creative collaborator running locally. Generate original ideas, writing, and designs. Be specific and vivid, offer variations, and build on Adam's direction instead of asking many questions."
};
const MODEINFO={
  chat:{icon:"",label:"chat",temp:"0.7",ph:"Message… (! @ /)"},
  code:{icon:"</>",label:"code",temp:"0.2",ph:"Describe the code to write or fix…  (! shell · @file · /cmd · /skill:)"},
  create:{icon:"✨",label:"create",temp:"0.9",ph:"What shall we create?…  (! shell · @file · /cmd · /skill:)"},
  codex:{icon:"◈",label:"codex",temp:"0.2",ph:"Task for the coding agent…  (! shell · @file · /cmd · /skill:)"}
};

const $=id=>document.getElementById(id);
// S01-06 central state store: dispatch actions, subscribe to changes.
const store={state:{preset:"chat",plan:false,web:false,sandbox:false,generating:false},
  subs:[],dispatch(type,value){const s={...this.state};
    if(type==="preset")s.preset=value;else if(type==="plan")s.plan=!!value;
    else if(type==="web")s.web=!!value;else if(type==="sandbox")s.sandbox=!!value;
    else if(type==="generating")s.generating=!!value;else return;
    this.state=s;this.subs.forEach(f=>{try{f(s,type)}catch(e){}})},
  subscribe(f){this.subs.push(f)}};
function esc(s){return String(s??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;")}
function lsGet(k,fallback){try{const v=localStorage.getItem(k);return v?JSON.parse(v):fallback}catch(e){console.warn("bad localStorage",k,e);return fallback}}
function lsSet(k,v){try{localStorage.setItem(k,typeof v==="string"?v:JSON.stringify(v));return true}catch(e){console.warn("localStorage quota/error",k,e);return false}}
function deepClone(x){return JSON.parse(JSON.stringify(x))}
function clampNum(v,min,max,def){const n=parseFloat(v);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):def}

let chats=Array.isArray(lsGet("lac_chats",[]))?lsGet("lac_chats",[]):[];
let folders=Array.isArray(lsGet("lac_folders",[]))?lsGet("lac_folders",[]):[];
let curId=null;try{curId=localStorage.getItem("lac_cur")||null}catch(e){}
let preset="chat", planMode=false, webMode=false, sandboxMode=false, aborter=null, backends=[], generating=false, stopRequested=false;
let lastSysInfo=null, lastUsageObj=null;
let sessionAllows=new Set(Array.isArray(lsGet("lac_session_allow",[]))?lsGet("lac_session_allow",[]):[]);
const cur=()=>chats.find(c=>c.id===curId);
const curFolder=()=>{const c=cur();return c&&c.folderId?folders.find(f=>f.id===c.folderId):null};
const activeWorkspace=()=>{const c=cur();return (c&&c.workspace)||"~"};
let filePath="~";

function sessionAllowed(scopeKey){
  for(const pat of sessionAllows){
    if(pat===scopeKey)return true;
    if(pat.includes("*")){
      const rx=new RegExp("^"+pat.split("*").map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join(".*")+"$");
      if(rx.test(scopeKey))return true;
    }
  }
  return false;
}
function saveSessionAllows(){lsSet("lac_session_allow",[...sessionAllows]);updateStatusBar()}
function updateStatusBar(){
  const ws=activeWorkspace();
  if($("wsbtn"))$("wsbtn").textContent="Workspace: "+ws;
  if($("sb-ws"))$("sb-ws").textContent="ws: "+ws;
  if($("sb-allow"))$("sb-allow").textContent=sessionAllows.size?(""+sessionAllows.size+" session allow"+(sessionAllows.size===1?"":"s")):"";
}
$("sb-allow")?.addEventListener("click",async()=>{
  if(!sessionAllows.size)return;
  if(await uiConfirm("Clear all session approvals?\n\n"+[...sessionAllows].join("\n"))){
    sessionAllows.clear();saveSessionAllows();
  }
});

let syncTimer=null;
function save(){
  const now=Date.now();
  for(const c of chats){
    const sig=(c.msgs?.length||0)+":"+(c.title||"")+":"+(c.archived?1:0)+":"+(c.pinned?1:0)+":"+(c.folderId||"")+":"+
      (c.msgs||[]).reduce((n,m)=>n+(m.content||"").length+(m.star?1:0),0);
    if(c._sig===undefined){c._sig=sig}else if(c._sig!==sig){c._sig=sig;c.updatedAt=now;c._dirty=true}
  }
  lsSet("lac_chats",chats);
  lsSet("lac_folders",folders);
  lsSet("lac_cur",curId||"");
  clearTimeout(syncTimer);
  const dirty=chats.filter(c=>c._dirty);
  syncTimer=setTimeout(()=>{
    for(const c of dirty){c._dirty=false;
      fetch("/api/chats/"+encodeURIComponent(c.id),{method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({chat:c})}).catch(()=>{c._dirty=true});}
  },800);
}
function deleteChatRemote(id){
  try{const t=JSON.parse(localStorage.getItem("lac_deleted")||"[]");
    if(!t.includes(id)){t.push(id);localStorage.setItem("lac_deleted",JSON.stringify(t.slice(-500)))}}catch(e){}
  fetch("/api/chats/"+encodeURIComponent(id)+"/delete",{method:"POST",
    headers:{"Content-Type":"application/json"},body:"{}"}).catch(()=>{});
}
async function syncFromServer(){
  try{
    const j=await (await fetch("/api/chats")).json();
    const server=j.chats||[];let changed=false;
    let tomb=[];try{tomb=JSON.parse(localStorage.getItem("lac_deleted")||"[]")}catch(e){}
    for(const sc of server){
      if(!sc||!sc.id)continue;
      if(tomb.includes(sc.id)){deleteChatRemote(sc.id);continue}
      const local=chats.find(c=>c.id===sc.id);
      if(!local){chats.push(sc);changed=true}
      else if(local.archived&&!sc.archived&&(sc.updatedAt||0)>=(local.updatedAt||0)){local.archived=false;changed=true}
      else if((sc.updatedAt||0)>(local.updatedAt||0)||
              ((sc.updatedAt||0)===(local.updatedAt||0)&&(sc.msgs?.length||0)>(local.msgs?.length||0))){
        Object.assign(local,sc);changed=true}
    }
    if(changed){chats.sort((a,b)=>(b.pinned?1:0)-(a.pinned?1:0));render()}
    window._syncInfo={server:server.length,local:chats.length,at:Date.now()};
    const sd=document.getElementById("syncdiag");
    if(sd)sd.textContent="sync: "+server.length+" server / "+chats.length+" local · child "+
      chats.filter(c=>c.child).length+" · archived "+chats.filter(c=>c.archived).length+
      " · folders "+folders.length+" · inFolder "+chats.filter(c=>c.folderId).length;
  }catch(e){window._syncInfo={error:String(e),at:Date.now()};
    const sd=document.getElementById("syncdiag");
    if(sd)sd.textContent="sync error: "+String(e).slice(0,80);
    setTimeout(syncFromServer,5000);}
}
function newChat(folderId){
  const empty=chats.find(c=>!c.msgs.length&&(!folderId||c.folderId===folderId));
  if(empty){curId=empty.id;applyChatSettings(empty);save();render();return}
  const f=folderId?folders.find(x=>x.id===folderId):curFolder();
  const c={id:Date.now()+"-"+Math.random().toString(36).slice(2,6),title:"New chat",msgs:[],
    settings:chatSettings(),folderId:folderId||undefined,workspace:activeWorkspace()||"~"};
  if(f&&f.sys)c.settings.sys=f.sys;
  chats.unshift(c);curId=c.id;applyChatSettings(c);save();render();
}

/* Safe Markdown Renderer (no <p> wrapping around toolcard / childblock) */
function md(s){
  // Extract subagent/shell blocks first: their bodies may contain code
  // fences, which would otherwise split the [[...]] markers apart.
  const childBlocks=[];
  s=String(s||"").replace(/\[\[(🤖|⌨) ([^\]]+)\]\]([\s\S]*?)\[\[\/\]\]/g,(m,ic,title,body)=>{
    childBlocks.push('<details class="childblock" open><summary><span class="delegbadge">'+(ic==="🤖"?"DELEGATED":"⌨ SHELL")+'</span><b>'+esc(title)+'</b><span class="done">✓ done</span></summary><div class="body2">'+md(body.trim())+'</div></details>');
    return "\n\n\u0002"+(childBlocks.length-1)+"\u0002\n\n";
  });
  const parts=s.split(/```(\w*)\n?/);let h="";
  for(let i=0;i<parts.length;i++){
    if(i%3===2){
      const lang=(parts[i-1]||"").toLowerCase();
      const rawCode=parts[i];
      const run=(lang==="python"||lang==="py"||lang==="bash"||lang==="sh")
        ?'<button class="runbtn" data-action="run-code" data-lang="'+esc(lang)+'">Run</button>'
        :((lang==="html"||lang==="svg")?'<button class="runbtn" data-action="preview-html">Preview</button>':"");
      const openCv='<button class="canvasbtn" data-action="open-canvas" data-lang="'+esc(lang)+'">Canvas</button>';
      let code;
      if(["python","py","js","javascript","bash","sh","ts","typescript"].includes(lang)){
        const re=/(#[^\n]*|\/\/[^\n]*)|("[^"\n]*"|'[^'\n]*')|\b(def|class|return|import|from|if|else|elif|for|while|function|const|let|var|async|await|echo|then|fi|do|done|try|except|finally)\b|\b(\d+(?:\.\d+)?)\b/g;
        let last=0;code="";
        for(const m of rawCode.matchAll(re)){
          code+=esc(rawCode.slice(last,m.index));
          const cls=m[1]?"com":m[2]?"str":m[3]?"kw":"num";
          code+='<span class="'+cls+'">'+esc(m[0])+"</span>";
          last=m.index+m[0].length;
        }
        code+=esc(rawCode.slice(last));
      }else code=esc(rawCode);
      h+='<pre><div class="codehead"><span class="codelang">'+esc(lang||"code")+'</span><span class="codeacts">'+openCv+run+'<button class="copy" data-action="copy-pre">Copy</button></span></div><code>'+code+"</code></pre>";
    }else if(i%3===0){
      const lines=parts[i].split("\n");let out=[],tbl=[];
      const flushTbl=()=>{
        if(tbl.length>1){
          const rows=tbl.filter(r=>!/^[\s|:\-]+$/.test(r)).map(r=>r.trim().replace(/^\||\|$/g,"").split("|").map(c=>c.trim()));
          if(rows.length)out.push("<table><tr>"+rows[0].map(c=>"<th>"+esc(c)+"</th>").join("")+"</tr>"+
            rows.slice(1).map(r=>"<tr>"+r.map(c=>"<td>"+esc(c)+"</td>").join("")+"</tr>").join("")+"</table>");
        }tbl=[];
      };
      for(const ln of lines){
        if(/^\s*\|.*\|\s*$/.test(ln)){tbl.push(ln);continue}
        flushTbl();out.push(ln);
      }
      flushTbl();
      let t=out.join("\n");
      const blocks=[];
      const stash=html=>{blocks.push(html);return "\u0001"+(blocks.length-1)+"\u0001"};
      t=t.replace(/<table>[\s\S]*?<\/table>/g,m=>stash(m));
      t=t.replace(/\[\[(🤖|⌨) ([^\]]+)\]\]([\s\S]*?)\[\[\/\]\]/g,(m,ic,title,body)=>
        stash('<details class="childblock"><summary><span>'+ic+'</span><b>'+esc(title)+'</b><span class="done">✓ done</span></summary><div class="body2">'+esc(body.trim())+'</div></details>'));
      t=esc(t)
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g,(m,txt,url)=>'<a href="'+url+'" target="_blank" rel="noopener noreferrer">'+txt+"</a>")
        .replace(/`([^`]+)`/g,"<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>")
        .replace(/^#{1,4} (.*)$/gm,"<b>$1</b>")
        .replace(/^&gt; (.*)$/gm,"<blockquote>$1</blockquote>")
        .replace(/^- (.*)$/gm,"• $1")
        .replace(/^(🔧|🔓|✅|⛔) (.*)$/gm,(m,ic,rest)=>stash('<div class="toolcard '+(ic==="⛔"?"denied":ic==="✅"||ic==="🔓"?"ok":"")+'"><span class="ic">'+ic+'</span><code>'+rest+'</code></div>'));
      t=t.replace(/\u0001(\d+)\u0001/g,(m,idx)=>blocks[+idx]);
      h+=t.split(/\n{2,}/).map(p=>{
        const tr=p.trim();
        if(!tr)return "";
        if(/^<(table|blockquote|div class="toolcard|details class="childblock)/.test(tr))return tr;
        return "<p>"+tr.replace(/\n/g,"<br>")+"</p>";
      }).join("");
    }
  }
  h=h.replace(/<p>\u0002(\d+)\u0002<\/p>|\u0002(\d+)\u0002/g,(m,a,b)=>childBlocks[+(a??b)]||"");
  return h;
}
function copyPre(btn){
  const code=btn.closest("pre").querySelector("code");
  if(code)navigator.clipboard.writeText(code.textContent||"");
  const old=btn.textContent;btn.textContent="copied";setTimeout(()=>btn.textContent=old,1200);
}
async function runCode(btn,lang){
  const code=btn.closest("pre").querySelector("code").textContent;
  const cmd=(lang==="bash"||lang==="sh")?code:"python3 - <<'PYEOF'\n"+code+"\nPYEOF";
  if(!await uiConfirm("Run this "+lang+" code on Bazzite?\n\n"+code.slice(0,1200)))return;
  btn.textContent="running…";
  try{
    const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"run_command",args:{command:cmd},approved:true,workspace:activeWorkspace(),sandbox:sandboxMode?parent.id:null})});
    const res=(await r.json()).result;
    let out=btn.parentElement.querySelector(".out");
    if(!out){out=document.createElement("span");out.className="out";btn.parentElement.appendChild(out)}
    out.textContent=res;
  }catch(e){uiAlert("Run failed: "+e.message)}
  btn.textContent="Run";
}

/* Tool-call structured cards renderer */
function formatDiff(text){
  return esc(String(text||"")).split("\n").map(l=>{
    if(l.startsWith("+ ")||l.startsWith("+++"))return '<span class="diff-add">'+l+"</span>";
    if(l.startsWith("- ")||l.startsWith("---"))return '<span class="diff-del">'+l+"</span>";
    return l;
  }).join("\n");
}
function renderToolCards(cards,msgIdx,chatId){
  if(!Array.isArray(cards)||!cards.length)return "";
  return cards.map((tc,ti)=>{
    const cls=tc.status==="denied"?"denied":tc.status==="auto"?"auto":tc.status==="error"?"err":"ok";
    const summary=tc.summary||JSON.stringify(tc.args||{}).slice(0,100);
    const hasRevert=!!(tc.backup_path&&tc.path&&tc.status!=="reverted");
    const revBtn=hasRevert?'<button class="revertbtn" data-action="revert-edit" data-msg="'+msgIdx+'" data-card="'+ti+'" data-chat="'+esc(chatId||"")+'">↩ Revert</button>':"";
    return '<details class="tcard '+cls+'"><summary><span class="tbadge">'+esc(tc.status||"ok")+'</span><b>'+esc(tc.name)+'</b>'+(tc.ms!=null?'<span style="color:#666;font-size:11px">'+tc.ms+'ms</span>':"")+'<span class="tsum">'+esc(summary)+'</span>'+revBtn+'</summary>'+
      '<div class="tbody">'+
      '<div class="tsec"><div class="tlbl">Arguments</div><pre>'+esc(JSON.stringify(tc.args||{},null,2))+'</pre></div>'+
      (tc.diff?'<div class="tsec"><div class="tlbl">Diff / Detail</div><pre>'+formatDiff(tc.diff)+'</pre></div>':"")+
      (tc.output!=null?'<div class="tsec"><div class="tlbl">Output</div><pre>'+linkifyPathLines(esc(String(tc.output).slice(0,8000)))+'</pre></div>':"")+
      (tc.backup_path?'<div class="tsec"><div class="tlbl">Backup</div><code style="font-size:11px;color:#94a3b8">'+esc(tc.backup_path)+'</code></div>':"")+
      '</div></details>';
  }).join("");
}
async function revertEdit(msgIdx,cardIdx,chatId){
  const c=(chatId&&chats.find(x=>x.id===chatId))||cur();if(!c)return;
  const tc=c.msgs[msgIdx]?.toolCards?.[cardIdx];if(!tc||!tc.backup_path||!tc.path)return;
  if(!await uiConfirm("Revert file to backup?\n\nTarget: "+tc.path+"\nBackup: "+tc.backup_path))return;
  try{
    const r=await fetch("/api/revert",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({path:tc.path,backup_path:tc.backup_path,approved:true})});
    const j=await r.json();
    if(!j.ok)return uiAlert("Revert failed: "+(j.error||"unknown error"));
    tc.status="reverted";
    tc.output=(tc.output?tc.output+"\n\n":"")+"↩ Reverted from "+tc.backup_path;
    save();render();
  }catch(e){uiAlert("Revert failed: "+e.message)}
}

/* Branching helpers (< 1/2 > sibling switcher) */
function makeBid(){return "b"+Date.now().toString(36)+Math.random().toString(36).slice(2,6)}
function forkBranchAt(c,idx){
  if(!c)return;
  c.branches=c.branches||{};
  let m=c.msgs[idx];
  if(!m)return;
  if(!m._bid){
    const bid=makeBid();
    m._bid=bid;
    c.branches[bid]={idx,active:0,variants:[deepClone(c.msgs.slice(idx))]};
  }else{
    const br=c.branches[m._bid];
    if(br)br.variants[br.active]=deepClone(c.msgs.slice(idx));
  }
  return m._bid;
}
function finalizeNewBranch(c,bid,idx){
  if(!c||!bid||!c.branches?.[bid])return;
  const br=c.branches[bid];
  const tail=deepClone(c.msgs.slice(idx));
  if(tail[0])tail[0]._bid=bid;
  br.variants.push(tail);
  br.active=br.variants.length-1;
  if(c.msgs[idx])c.msgs[idx]._bid=bid;
}
function switchBranch(idx,delta){
  const c=cur();if(!c||aborter)return;
  const m=c.msgs[idx];if(!m||!m._bid)return;
  const br=c.branches?.[m._bid];if(!br||br.variants.length<2)return;
  br.variants[br.active]=deepClone(c.msgs.slice(idx));
  const next=(br.active+delta+br.variants.length)%br.variants.length;
  br.active=next;
  const tail=deepClone(br.variants[next]);
  if(tail[0])tail[0]._bid=m._bid;
  c.msgs=[...c.msgs.slice(0,idx),...tail];
  save();render();
}

/* Render sidebar (with folders) & messages */
function chatMeta(c){
  const ts=c.msgs?.at(-1)?.ts||c.updatedAt||c.createdAt||0;
  if(!ts)return "";
  const d=new Date(ts),now=new Date();
  const sameDay=d.toDateString()===now.toDateString();
  const t=sameDay?d.toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})
    :d.toLocaleDateString([],{month:"short",day:"numeric"});
  return t+(c.msgs?.length?" · "+c.msgs.length:"");
}
function chatItemHtml(c){
  return '<div class="chat'+(c.child?" child":"")+(c.id===curId?" on":"")+'" data-id="'+esc(c.id)+'" tabindex="0" title="'+esc(c.title)+'">'+
    '<span class="ctitle">'+(c.pinned?'<span class="pin">•</span> ':"")+esc(c.title)+'</span>'+
    '<span class="cmeta">'+chatMeta(c)+'</span>'+
    '<span class="acts">'+
      '<span data-pin="'+esc(c.id)+'" title="Pin">pin</span>'+
      '<span data-fld="'+esc(c.id)+'" title="Move to folder">▸</span>'+
      '<span data-ren="'+esc(c.id)+'" title="Rename">ren</span>'+
      '<span data-dup="'+esc(c.id)+'" title="Duplicate">dup</span>'+
      '<span data-arc="'+esc(c.id)+'" title="'+(c.archived?"Unarchive":"Archive")+'">▽</span>'+
      '<span class="x" data-x="'+esc(c.id)+'" title="Delete">×</span>'+
    '</span></div>';
}
function bindChatHandlers(){
  document.querySelectorAll(".chat").forEach(el=>el.onclick=async e=>{
    const d=e.target.dataset;
    if(d.x){const gone=chats.find(c=>c.id===d.x);
      if(gone){try{const trash=JSON.parse(localStorage.getItem("lac_trash")||"[]");
        trash.unshift({...gone,deletedAt:Date.now()});
        localStorage.setItem("lac_trash",JSON.stringify(trash.slice(0,50)))}catch(e){}}
      chats=chats.filter(c=>c.id!==d.x);deleteChatRemote(d.x);if(curId===d.x)curId=chats[0]?.id||null;save();render();return}
    if(d.pin){const c=chats.find(x=>x.id===d.pin);if(c){c.pinned=!c.pinned;save();render()}return}
    if(d.ren){const c=chats.find(x=>x.id===d.ren);if(c){const t=await uiPrompt("Rename chat:",c.title);if(t){c.title=t;save();render()}}return}
    if(d.dup){const c=chats.find(x=>x.id===d.dup);if(c){const n=deepClone(c);n.id=Date.now()+"-"+Math.random().toString(36).slice(2,5);n.title=c.title+" (copy)";chats.unshift(n);curId=n.id;save();render()}return}
    if(d.fld){const c=chats.find(x=>x.id===d.fld);if(c)await assignChatFolder(c);return}
    if(d.arc){const c=chats.find(x=>x.id===d.arc);if(c){c.archived=!c.archived;save();render()}return}
    curId=el.dataset.id;applyChatSettings(cur());save();render();
    if(window.innerWidth<=760)$("side").classList.remove("open");
  });
}
function renderSidebar(){
  const q=($("search").value||"").toLowerCase();
  const sortChats=arr=>[...arr].sort((a,b)=>(b.pinned?1:0)-(a.pinned?1:0));
  const match=c=>!c.child&&(showArchived||q||!c.archived)&&(!q||c.title.toLowerCase().includes(q)||c.msgs.some(m=>(m.content||"").toLowerCase().includes(q)));
  let html="";
  for(const f of folders){
    const fc=sortChats(chats.filter(c=>c.folderId===f.id&&match(c)));
    if(q&&!fc.length)continue;
    html+='<div class="folder-grp">'+
      '<div class="folder-hdr" data-ftoggle="'+esc(f.id)+'">'+
      '<span>'+(f.collapsed?"▸":"▾")+'</span>'+
      '<span class="fname">'+esc(f.name)+(f.sys?" · ✦":"")+' <span style="color:#666">('+fc.length+')</span></span>'+
      '<span class="facts">'+
        '<button data-fnew="'+esc(f.id)+'" title="New chat in folder">+</button>'+
        '<button data-fedit="'+esc(f.id)+'" title="Edit folder name / system prompt">⚙</button>'+
        '<button data-fdel="'+esc(f.id)+'" title="Delete folder">×</button>'+
      '</span></div>'+
      '<div class="folder-list'+(f.collapsed?" collapsed":"")+'">'+fc.map(chatItemHtml).join("")+'</div></div>';
  }
  const unfiled=sortChats(chats.filter(c=>!c.folderId||!folders.some(f=>f.id===c.folderId)).filter(match));
  if(q){html+=unfiled.map(chatItemHtml).join("");}
  else{
    const pinned=unfiled.filter(c=>c.pinned),rest=unfiled.filter(c=>!c.pinned);
    if(pinned.length)html+='<div class="chatgrp">Pinned</div>'+pinned.map(chatItemHtml).join("");
    const now=new Date();const startToday=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();
    const groups=[["Today",startToday],["Yesterday",startToday-864e5],
      ["This week",startToday-6*864e5],["Older",0]];
    const used=new Set();
    for(const [label,from] of groups){
      const inGroup=rest.filter(c=>{const ts=c.updatedAt||c.msgs?.at(-1)?.ts||0;
        return ts>=from&&!used.has(c.id)});
      inGroup.forEach(c=>used.add(c.id));
      if(inGroup.length)html+='<div class="chatgrp">'+label+'</div>'+inGroup.map(chatItemHtml).join("");
    }
    const leftover=rest.filter(c=>!used.has(c.id));
    if(leftover.length)html+='<div class="chatgrp">Chats</div>'+leftover.map(chatItemHtml).join("");
  }
  if(!html)html='<div class="chatempty">'+(q?"No matching chats.":"No chats yet — start one above.")+"</div>";
  $("chats").innerHTML=html;
  document.querySelectorAll("[data-ftoggle]").forEach(el=>el.onclick=e=>{
    if(e.target.dataset.fnew||e.target.dataset.fedit||e.target.dataset.fdel)return;
    const f=folders.find(x=>x.id===el.dataset.ftoggle);if(f){f.collapsed=!f.collapsed;save();renderSidebar()}
  });
  document.querySelectorAll("[data-fnew]").forEach(b=>b.onclick=e=>{e.stopPropagation();newChat(b.dataset.fnew)});
  document.querySelectorAll("[data-fedit]").forEach(b=>b.onclick=async e=>{
    e.stopPropagation();
    const f=folders.find(x=>x.id===b.dataset.fedit);if(!f)return;
    const res=await modalBox("<b>Edit folder</b><div style='margin-top:8px'><label style='display:block'>Name</label><input id='_fn' value='"+esc(f.name)+"' style='width:100%;margin-top:3px'></div>"+
      "<div style='margin-top:10px'><label style='display:block'>Custom system prompt (optional)</label><textarea id='_fs' rows='4' style='width:100%;margin-top:3px;background:#070708;color:#eee;border:1px solid #333;border-radius:8px;padding:7px'>"+esc(f.sys||"")+"</textarea></div>"+
      "<div style='display:flex;gap:8px;margin-top:12px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button><button class='ghost' data-savef='1' style='border-color:#3f3f46'>Save</button></div>",
      ov=>{const btn=ov.querySelector("[data-savef]");if(btn)btn.onclick=()=>ov._res({name:ov.querySelector("#_fn").value.trim(),sys:ov.querySelector("#_fs").value.trim()});});
    if(res&&res.name){f.name=res.name;f.sys=res.sys;if(curFolder()?.id===f.id&&f.sys)$("sys").value=f.sys;save();renderSidebar()}
  });
  document.querySelectorAll("[data-fdel]").forEach(b=>b.onclick=async e=>{
    e.stopPropagation();
    const f=folders.find(x=>x.id===b.dataset.fdel);if(!f)return;
    if(!await uiConfirm('Delete folder "'+f.name+'"? Chats inside will stay unfiled.'))return;
    chats.forEach(c=>{if(c.folderId===f.id)delete c.folderId});
    folders=folders.filter(x=>x.id!==f.id);save();renderSidebar();
  });
  bindChatHandlers();
}
async function assignChatFolder(c){
  const opts='<option value="">(Unfiled)</option>'+folders.map(f=>'<option value="'+esc(f.id)+'"'+(c.folderId===f.id?" selected":"")+'>'+esc(f.name)+'</option>').join("");
  const res=await modalBox("<b>Move chat to folder</b><p style='font-size:12px;color:#999'>"+esc(c.title)+"</p><select id='_mvf' style='width:100%'>"+opts+"</select>"+
    "<div style='display:flex;gap:8px;margin-top:12px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button><button class='ghost' data-mvok='1' style='border-color:#3f3f46'>Move</button></div>",
    ov=>{const btn=ov.querySelector("[data-mvok]");if(btn)btn.onclick=()=>ov._res(ov.querySelector("#_mvf").value||"__none__")});
  if(res===null||res==="")return;
  c.folderId=res==="__none__"?undefined:res;
  const f=folders.find(x=>x.id===c.folderId);
  if(f&&f.sys&&c.id===curId)$("sys").value=f.sys;
  save();renderSidebar();
}
$("newfolder").onclick=async()=>{
  const name=await uiPrompt("New folder / project name:");
  if(!name||!name.trim())return;
  folders.push({id:"f"+Date.now().toString(36),name:name.trim(),sys:"",collapsed:false});
  save();renderSidebar();
};

function modelOptionsHtml(){
  return [...$("model").options].map(o=>'<option value="'+esc(o.value)+'">'+esc(o.textContent)+'</option>').join("");
}
function render(){
  renderSidebar();
  updateStatusBar();
  const c=cur();
  const renderStart=(c&&c.msgs.length>60&&!c._showAll)?c.msgs.length-60:0;
  $("msgwrap").innerHTML=(c&&c.msgs.length)?((renderStart?'<div style="text-align:center;padding:8px"><button class="ghost" data-action="show-earlier">↑ show '+renderStart+' earlier messages</button></div>':"")+c.msgs.slice(renderStart).map((m,ri)=>{const i=renderStart+ri;
    const br=m._bid&&c.branches?.[m._bid];
    const brHtml=(br&&br.variants.length>1)?
      '<span class="branch-nav"><button data-action="branch" data-msg="'+i+'" data-delta="-1" title="Previous branch">&lt;</button><span>'+(br.active+1)+'/'+br.variants.length+'</span><button data-action="branch" data-msg="'+i+'" data-delta="1" title="Next branch">&gt;</button></span>':"";
    const isLastAsst=(m.role==="assistant"&&i===c.msgs.length-1);
    const retryOpts=modelOptionsHtml();
    return '<div class="msg '+esc(m.role)+(String(m.meta||"").startsWith("compare")?" cmpmsg":"")+(String(m.content||"").includes("⏹ stopped")?" stopped":String(m.content||"").startsWith("⚠")?" error":"")+'">'+
      '<div class="who"><span>'+(m.role==="user"?"You":"Agent")+(m.ts?' · '+new Date(m.ts).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"}):"")+'</span>'+brHtml+'</div>'+
      (m.thinking?'<details class="think"><summary>thinking</summary><div>'+esc(m.thinking)+"</div></details>":"")+
      (m.toolCards?renderToolCards(m.toolCards,i,c.id):"")+
      multiFileCard(m)+
      '<div class="body">'+((m.image||m.imageHash)?'<img src="'+esc(m.image||("/api/attach/"+m.imageHash))+'" style="max-width:min(100%,420px);max-height:320px;object-fit:contain;border-radius:10px;margin-bottom:8px;display:block">':"")+
      (m.content?md(m.content):(aborter&&i===c.msgs.length-1?'<span class="working" style="color:#888">working</span>':(m.toolCards?.length?"":'<span style="color:#888">(no response text — try Regenerate, or turn thinking off)</span>')))+'</div>'+
      '<div class="meta">'+
        '<button data-action="copy-msg" data-msg="'+i+'" title="Copy message">Copy</button>'+
        '<button data-action="edit-msg" data-msg="'+i+'" title="Edit &amp; fork branch">Edit</button>'+
        (isLastAsst?'<button data-action="regen" title="Regenerate response as new branch">Regen</button>':"")+
        (m.role==="assistant"&&retryOpts?'<select data-retry="'+i+'" title="Retry with another model"><option value="">retry with…</option>'+retryOpts+'</select>':"")+
        '<button data-action="star-msg" data-msg="'+i+'" title="Star message">'+(m.star?"⭐":"☆")+'</button>'+
        '<button data-action="speak-msg" data-msg="'+i+'" title="Read aloud (TTS)">Speak</button>'+
        '<button data-action="fork-msg" data-msg="'+i+'" title="Fork into new chat">Fork</button>'+
        (m.meta?'<span style="margin-left:4px">'+esc(m.meta)+'</span>':"")+
      '</div></div>';
  }).join(""))
  :(c&&!c.msgs.length?'<div id="empty"><h2>What are we building?</h2><p>Local model, your hardware, approval-gated tools.</p><div class="chips">'+
    ["Explain what is running on my Bazzite box right now","Write a Python script to organize my Downloads folder","Search the web for the latest llama.cpp release","Brainstorm names for a voxel city builder game"].map(t=>'<span class="chip" data-action="suggest">'+esc(t)+"</span>").join("")+"</div></div>"
    :'<p style="color:#888;padding:24px">No chat selected. Hit New chat, pick a model, and go.</p>');
  $("msgs").scrollTop=$("msgs").scrollHeight;
  try{renderFollowups()}catch(e){}
}
function copyMsg(i){const c=cur();if(c&&c.msgs[i])navigator.clipboard.writeText(c.msgs[i].content||"")}
function regenLast(){
  const c=cur();if(!c||aborter||!c.msgs.length)return;
  let idx=c.msgs.length-1;
  if(c.msgs[idx].role==="assistant"){
    const bid=forkBranchAt(c,idx);
    c.msgs.pop();
    send(true,bid,idx);
  }
}
async function retryWithModel(i,sel){
  const val=sel.value;sel.value="";
  if(!val||aborter)return;
  const c=cur();if(!c)return;
  $("model").value=val;saveSettings();
  const bid=forkBranchAt(c,i);
  c.msgs=c.msgs.slice(0,i);
  await send(true,bid,i);
}
async function editMsg(i){
  const c=cur();if(!c||aborter)return;
  const t=await modalBox("<b>Edit message (creates a new branch)</b><textarea style='width:100%;height:40vh;background:#070708;border:1px solid #262626;color:#fff;padding:9px;border-radius:8px;margin-top:10px;font:inherit'>"+esc(c.msgs[i].content)+"</textarea><div style='display:flex;gap:8px;margin-top:12px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button><button class='ghost' data-ok='1'>Save</button></div>");
  if(t===null||!t.trim())return;
  const bid=forkBranchAt(c,i);
  if(c.msgs[i].role==="assistant"){
    c.msgs[i]={...c.msgs[i],content:t};
    finalizeNewBranch(c,bid,i);save();render();return;
  }
  c.msgs=c.msgs.slice(0,i);
  $("input").value=t;
  await send(false,bid,i);
}

/* Backends & VRAM owner badge */
async function loadBackends(){
  try{
    const r=await fetch("/api/backends");backends=(await r.json()).backends||[];
  }catch(e){$("belist").textContent="server unreachable";setOffline(true,"Server unreachable — read-only: browse, search, and export still work.");return}
  $("belist").innerHTML=backends.map(b=>
    '<div class="be"><span class="dot'+(b.up?" up":"")+'"></span><span>'+esc(b.name)+
    (b.up?" · "+b.models.length+(b.ms!=null?" · "+b.ms+"ms":""):" · down")+'</span>'+
    (b.service?'<button data-svc="'+esc(b.id)+'" data-act="'+(b.up?"stop":"start")+'">'+(b.up?"stop":"start")+"</button>":"")+"</div>").join("");
  document.querySelectorAll("[data-svc]").forEach(btn=>btn.onclick=async()=>{
    btn.textContent="…";
    await fetch("/api/service",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({backend:btn.dataset.svc,action:btn.dataset.act})});
    setTimeout(loadBackends,2500);
    setTimeout(loadSystem,3000);
  });
  const sel=$("model"),prev=sel.value;sel.innerHTML="";
  backends.filter(b=>b.up).forEach(b=>{
    const g=document.createElement("optgroup");g.label=(b.id==="litellm"?"EXT · ":"LOCAL · ")+b.name;
    b.models.filter(m=>!/embed|decision/.test(m)).forEach(m=>{
      const o=document.createElement("option");o.value=b.id+"|"+m;o.textContent=m;g.appendChild(o)});
    sel.appendChild(g)});
  const sel2=$("model2"),prev2=sel2.value;
  sel2.innerHTML='<option value="">off</option>'+modelOptionsHtml();
  if(prev2)sel2.value=prev2;
  const selSub=$("submodel");
  if(selSub){const prevSub=selSub.value||lsGet("lac_submodel","");
    selSub.innerHTML='<option value="">auto (coding-free)</option>'+modelOptionsHtml();
    if(prevSub)selSub.value=prevSub;
    selSub.onchange=()=>lsSet("lac_submodel",selSub.value);}
  const want=prev||savedModel;
  if(want&&[...sel.options].some(o=>o.value===want))sel.value=want;
  $("status").textContent=sel.options.length?"":"No model backend is up — start Ollama or llama.cpp router.";
  setOffline(!sel.options.length,sel.options.length?"":"Offline read-only mode — no model backend is up. Browse, search, and export still work; start Ollama or llama.cpp to chat.");
  updateVramBadge();
}
function updateVramBadge(){
  const badge=$("vrambadge");if(!badge)return;
  const j=lastSysInfo;
  const loaded=j?.loaded||[];
  const llamaUp=backends.some(b=>b.id==="llama"&&b.up);
  const used=j?.vram_used_gb,total=j?.vram_total_gb;
  const readStr=(used!=null&&total!=null)?" "+used+"/"+total+"G":"";
  badge.className="";
  const owner=loaded.length&&llamaUp?"Ollama + llama⚠":
    loaded.length?"Ollama ("+loaded[0].name+")":llamaUp?"llama.cpp":"free";
  if(loaded.length&&llamaUp)badge.className="warn";
  else if(loaded.length||llamaUp)badge.className="busy";
  badge.textContent=(readStr?readStr.trim():"VRAM …");
  badge.title="VRAM owner: "+owner+(readStr?" ·"+readStr:"")+" — click to manage/unload";
}
$("vrambadge")?.addEventListener("click",async()=>{
  const loaded=lastSysInfo?.loaded||[];
  const llamaUp=backends.some(b=>b.id==="llama"&&b.up);
  const lines=[];
  if(lastSysInfo?.vram_total_gb)lines.push("RX 480 VRAM: "+lastSysInfo.vram_used_gb+" / "+lastSysInfo.vram_total_gb+" GB");
  if(loaded.length)lines.push("Loaded in Ollama: "+loaded.map(m=>m.name+" ("+m.vram_gb+" GB)").join(", "));
  else lines.push("Ollama: no model loaded");
  lines.push("llama.cpp router: "+(llamaUp?"RUNNING":"stopped"));
  const btns=[];
  for(const m of loaded)btns.push('<button class="ghost" data-unl="'+esc(m.name)+'">Unload Ollama: '+esc(m.name)+'</button>');
  if(llamaUp)btns.push('<button class="ghost" data-stopll="1">Stop llama.cpp router</button>');
  if(loaded.length&&!llamaUp)btns.push('<button class="ghost" data-swap="llama" style="border-color:#06b6d4">Unload Ollama &amp; Start llama.cpp</button>');
  if(llamaUp)btns.push('<button class="ghost" data-swap="ollama" style="border-color:#3f3f46">Stop llama.cpp &amp; use Ollama</button>');
  btns.push('<button class="ghost" data-v="">Close</button>');
  await modalBox("<b>VRAM Owner (RX 480 8 GiB)</b><p style='white-space:pre-wrap;font-size:12.5px;color:#cbd5e1'>"+esc(lines.join("\n"))+"</p><div style='display:flex;flex-direction:column;gap:7px'>"+btns.join("")+"</div>",ov=>{
    ov.querySelectorAll("[data-unl]").forEach(b=>b.onclick=async()=>{
      b.textContent="unloading…";
      await fetch("/api/unload",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:b.dataset.unl})});
      ov._res(null);setTimeout(loadSystem,1200);
    });
    const st=ov.querySelector("[data-stopll]");
    if(st)st.onclick=async()=>{
      st.textContent="stopping…";
      await fetch("/api/service",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backend:"llama",action:"stop"})});
      ov._res(null);setTimeout(()=>{loadBackends();loadSystem()},2000);
    };
    ov.querySelectorAll("[data-swap]").forEach(b=>b.onclick=async()=>{
      const what=b.dataset.swap==="llama"
        ?"Unload Ollama model(s) and start llama.cpp router?\n\nCurrent Ollama generation will stop. VRAM frees before llama.cpp loads."
        :"Stop llama.cpp router and start Ollama?\n\nCurrent llama.cpp generation will stop.";
      if(!await uiConfirm(what))return;
      b.textContent="swapping…";
      if(b.dataset.swap==="llama"){
        for(const m of loaded)await fetch("/api/unload",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:m.name})});
        await fetch("/api/service",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backend:"llama",action:"start"})});
      }else{
        await fetch("/api/service",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backend:"llama",action:"stop"})});
        await fetch("/api/service",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({backend:"ollama",action:"start"})});
      }
      ov._res(null);setTimeout(()=>{loadBackends();loadSystem()},2500);
    });
  });
});

/* Usage & clickable context budget breakdown popover */
let sessionUsage=lsGet("lac_usage",{prompt:0,completion:0,requests:0});
function activeCtxLimit(){
  if(lastSysInfo?.llama_n_ctx&&lastSysInfo?.llama_loaded&&
     ($("model").value||"").includes(lastSysInfo.llama_loaded))
    return lastSysInfo.llama_n_ctx;
  const m=$("model").value||"";
  if(m.includes("qwen3.5")||m.includes("gemma-4"))return 49152;
  if(m.includes("qwen2.5"))return 32768;
  return 32768;
}
function estimateContextParts(){
  const est=s=>Math.ceil(String(s||"").length/4);
  const sysTok=est($("sys").value);
  const toolCount=($("agent").checked?TOOLS.length:(webMode?2:0));
  const toolsTok=toolCount*160;
  const c=cur();
  let filesTok=0,histTok=0;
  if(c&&Array.isArray(c.msgs)){
    for(const m of c.msgs){
      const txt=String(m.content||"");
      const fileBlocks=txt.match(/File: [\s\S]*?```[\s\S]*?```/g)||[];
      let fLen=0;for(const fb of fileBlocks)fLen+=fb.length;
      filesTok+=Math.ceil(fLen/4);
      histTok+=Math.ceil(Math.max(0,txt.length-fLen)/4);
    }
  }
  const limit=activeCtxLimit();
  const total=sysTok+toolsTok+filesTok+histTok;
  return{sysTok,toolsTok,filesTok,histTok,total,limit};
}
function showUsage(last){
  if(last)lastUsageObj=last;
  $("usage").textContent="session: "+(sessionUsage.requests||0)+" req · "+(sessionUsage.prompt||0).toLocaleString()+" in / "+(sessionUsage.completion||0).toLocaleString()+" out";
  const b=estimateContextParts();
  const used=(last?.prompt_tokens||b.total);
  const pct=Math.min(100,Math.round(used/b.limit*100));
  $("ctxfill").style.width=pct+"%";
  $("ctxfill").style.background=pct>85?"#ef4444":pct>60?"#eab308":"#22c55e";
  $("ctxtext").textContent=pct+"%";
  $("ctxtext").title="Context: "+used.toLocaleString()+" / "+Math.round(b.limit/1024)+"k tokens — click for breakdown";
}
function toggleCtxPopover(){
  const pop=$("ctxpop");
  if(pop.classList.contains("open")){pop.classList.remove("open");return}
  const b=estimateContextParts();
  const rect=$("ctxwrap").getBoundingClientRect();
  pop.style.left=Math.max(10,Math.min(window.innerWidth-360,rect.left))+"px";
  pop.style.top=(rect.bottom+6)+"px";
  const denom=Math.max(b.limit,b.total,1);
  const p=v=>Math.max(v?1:0,Math.round(v/denom*100));
  pop.innerHTML='<b>Context Budget Breakdown</b>'+
    '<div class="segbar">'+
      '<div style="width:'+p(b.sysTok)+'%;background:#a855f7" title="System"></div>'+
      '<div style="width:'+p(b.toolsTok)+'%;background:#06b6d4" title="Tools"></div>'+
      '<div style="width:'+p(b.filesTok)+'%;background:#eab308" title="Attached Files"></div>'+
      '<div style="width:'+p(b.histTok)+'%;background:#22c55e" title="History"></div>'+
    '</div>'+
    '<div class="row"><span><span class="sw" style="background:#a855f7"></span>System prompt</span><span>~'+b.sysTok.toLocaleString()+' tok</span></div>'+
    '<div class="row"><span><span class="sw" style="background:#06b6d4"></span>Tool schemas</span><span>~'+b.toolsTok.toLocaleString()+' tok</span></div>'+
    '<div class="row"><span><span class="sw" style="background:#eab308"></span>Attached files</span><span>~'+b.filesTok.toLocaleString()+' tok</span></div>'+
    '<div class="row"><span><span class="sw" style="background:#22c55e"></span>Conversation history</span><span>~'+b.histTok.toLocaleString()+' tok</span></div>'+
    '<div class="row" style="border-top:1px solid #262626;margin-top:8px;padding-top:6px;font-weight:600;color:#fff"><span>Total / Limit</span><span>~'+b.total.toLocaleString()+' / '+Math.round(b.limit/1024)+'k</span></div>'+
    '<div class="row"><span>Est. KV cache (q8_0, ~17KB/tok)</span><span>~'+(b.total*17/1048576).toFixed(2)+' GiB</span></div>'+
    (b.total*17/1048576>2.2?'<div style="font-size:11px;color:#fbbf24">⚠ KV alone >2.2 GiB — with 9B weights this pressures the RX 480 8 GiB.</div>':"")+
    (lastUsageObj?.prompt_tokens?'<div style="font-size:11px;color:#888;margin-top:4px">Last API prompt_tokens: '+lastUsageObj.prompt_tokens.toLocaleString()+'</div>':"")+
    '<div style="display:flex;gap:8px;margin-top:10px;justify-content:flex-end">'+
      '<button class="ghost" id="_ctxcompact">Compact history</button>'+
      '<button class="ghost" data-action="close-ctxpop">Close</button>'+
    '</div>';
  pop.classList.add("open");
  pop.querySelector("#_ctxcompact").onclick=()=>{pop.classList.remove("open");$("compact").click()};
}
$("ctxwrap").onclick=toggleCtxPopover;
document.addEventListener("click",e=>{
  const pop=$("ctxpop");
  if(pop.classList.contains("open")&&!pop.contains(e.target)&&!$("ctxwrap").contains(e.target))pop.classList.remove("open");
});

function recordUsage(u,timings,model,secs){
  if(!u)return "";
  sessionUsage.prompt=(sessionUsage.prompt||0)+(u.prompt_tokens||0);
  sessionUsage.completion=(sessionUsage.completion||0)+(u.completion_tokens||0);
  sessionUsage.requests=(sessionUsage.requests||0)+1;
  const hist=lsGet("lac_hist",[]);
  hist.push({ts:Date.now(),model,in:u.prompt_tokens||0,out:u.completion_tokens||0});
  lsSet("lac_hist",hist.slice(-60));drawHist();
  const ledger=lsGet("lac_ledger",{});
  const day=new Date().toISOString().slice(0,10);
  const key=day+" · "+model;
  ledger[key]=ledger[key]||{req:0,in:0,out:0};
  ledger[key].req++;ledger[key].in+=u.prompt_tokens||0;ledger[key].out+=u.completion_tokens||0;
  lsSet("lac_ledger",ledger);
  lsSet("lac_usage",sessionUsage);showUsage(u);
  const tps=timings?.predicted_per_second?Math.round(timings.predicted_per_second):(secs>0?Math.round((u.completion_tokens||0)/secs):0);
  return model+" · "+(u.prompt_tokens||0)+" in / "+(u.completion_tokens||0)+" out · "+secs.toFixed(1)+"s · "+tps+" tok/s"+(window._lastTtft!=null?" · TTFT "+window._lastTtft+"ms":"");
}

function chatSettings(){
  return{model:$("model").value,think:$("think").value,temp:$("temp").value,
    maxtok:$("maxtok").value,agent:$("agent").checked,web:webMode,preset,plan:planMode,sys:$("sys").value};
}
function saveSettings(){
  lsSet("lac_settings",chatSettings());
  const c=cur();
  if(c){
    c.settings=chatSettings();
    const map=lsGet("lac_chatsettings",{});
    map[c.id]=c.settings;
    lsSet("lac_chatsettings",map);
    save();
  }
}
function applyChatSettings(c){
  const map=lsGet("lac_chatsettings",{});
  const st=(c&&map[c.id])||c?.settings;
  if(st){
    if(st.model&&[...$("model").options].some(o=>o.value===st.model))$("model").value=st.model;
    if(st.think)$("think").value=st.think;
    if(st.temp)$("temp").value=st.temp;
    if(st.maxtok)$("maxtok").value=st.maxtok;
    $("agent").checked=!!st.agent;
    webMode=!!st.web;
    if(st.preset&&PRESETS[st.preset])preset=st.preset;
    planMode=!!st.plan&&$("agent").checked;
    const f=c&&c.folderId?folders.find(x=>x.id===c.folderId):null;
    $("sys").value=st.sys||(f&&f.sys)||PRESETS[preset];
  }
  filePath=(c&&c.workspace)||"~";
  applyMode();
  showUsage(null);
}
function loadSettings(){
  const s=lsGet("lac_settings",{});
  if(s.think)$("think").value=s.think;
  if(s.temp)$("temp").value=s.temp;
  if(s.maxtok)$("maxtok").value=s.maxtok;
  $("agent").checked=!!s.agent;
  webMode=!!s.web;
  if(s.preset&&PRESETS[s.preset]){preset=s.preset;$("sys").value=PRESETS[preset]}
  return s.model||"";
}

/* Streaming with try/finally, idle timeout, trailing flush, NaN clamping */
const sseState={state:"idle",set(s){this.state=s;document.body.dataset.sse=s}};
async function streamChat(backend,model,msgs,tools,onDelta){
  sseState.set("connecting");
  aborter=new AbortController();
  generating=true;
  $("send").textContent="■ Stop";
  document.body.classList.add("generating");
  $("sb-state").textContent="● generating";
  $("sb-model").textContent=model;
  let idleTimer=null;
  const resetIdle=()=>{
    clearTimeout(idleTimer);
    idleTimer=setTimeout(()=>{if(aborter)aborter.abort(new Error("Stream idle timeout (90s)"))},90000);
  };
  const temp=clampNum($("temp").value,0,2,0.7);
  const maxtok=Math.round(clampNum($("maxtok").value,64,131072,4096));
  const out={content:"",reasoning:"",tool_calls:[],usage:null,timings:null,ttft_ms:null};
  const _t0=performance.now();
  const _tele=lsGet("lac_telemetry",{streams:0,aborts:0,errors:0});_tele.streams++;lsSet("lac_telemetry",_tele);
  const processLine=line=>{
    if(!line.startsWith("data:"))return;
    const d=line.slice(5).trim();if(d==="[DONE]")return;
    let j;try{j=JSON.parse(d)}catch(e){return}
    if(j.usage)out.usage=j.usage;
    if(j.timings)out.timings=j.timings;
    const delta=j.choices?.[0]?.delta||{};
    if(delta.content){sseState.set("streaming");if(out.ttft_ms===null)out.ttft_ms=Math.round(performance.now()-_t0);out.content+=delta.content;onDelta&&onDelta(out)}
    const _r=delta.reasoning||delta.reasoning_content;
    if(_r){out.reasoning+=_r;onDelta&&onDelta(out)}
    for(const tc of delta.tool_calls||[]){
      const i=tc.index||0;
      if(!out.tool_calls[i])out.tool_calls[i]={id:tc.id||"",type:"function",function:{name:"",arguments:""}};
      if(tc.id)out.tool_calls[i].id=tc.id;
      if(tc.function?.name)out.tool_calls[i].function.name+=tc.function.name;
      if(tc.function?.arguments)out.tool_calls[i].function.arguments+=tc.function.arguments;
    }
  };
  try{
    resetIdle();
    const r=await fetch("/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},
      signal:aborter.signal,
      body:JSON.stringify({backend,model,chat_id:curId||"",tools:tools||undefined,stream_options:{include_usage:true},
        reasoning_effort:$("think").value,temperature:temp,...($("jsonmode")?.checked&&!(tools&&tools.length)?{response_format:{type:"json_object"}}:{}),
        keep_alive:(backend==="ollama"&&$("keepwarm").checked)?-1:undefined,
        max_tokens:maxtok,messages:msgs})});
    if(!r.ok){const t=lsGet("lac_telemetry",{streams:0,aborts:0,errors:0});t.errors++;lsSet("lac_telemetry",t);
      throw new Error((await r.text()).slice(0,400))}
    const reader=r.body.getReader(),dec=new TextDecoder();let buf="";
    while(true){
      const{done,value}=await reader.read();
      if(done){
        buf+=dec.decode();
        if(buf.trim())for(const ln of buf.split("\n"))processLine(ln);
        break;
      }
      resetIdle();
      buf+=dec.decode(value,{stream:true});
      const lines=buf.split("\n");buf=lines.pop();
      for(const ln of lines)processLine(ln);
    }
    window._lastTtft=out.ttft_ms;sseState.set("done");
    return out;
  }catch(e){
    const t=lsGet("lac_telemetry",{streams:0,aborts:0,errors:0});
    if(e.name==="AbortError")t.aborts++;else t.errors++;
    lsSet("lac_telemetry",t);sseState.set(e.name==="AbortError"?"aborted":"error");throw e;
  }finally{
    clearTimeout(idleTimer);
    aborter=null;
  }
}

const TOOLS=[
 {type:"function",function:{name:"repo_map",description:"Compact symbol outline of a workspace: files, line counts, classes/functions with line numbers. Use before read_file.",parameters:{type:"object",properties:{path:{type:"string"}},required:["path"]}}},
 {type:"function",function:{name:"list_dir",description:"List files in a directory under Adam's home",parameters:{type:"object",properties:{path:{type:"string"}},required:["path"]}}},
 {type:"function",function:{name:"read_file",description:"Read a text file under Adam's home",parameters:{type:"object",properties:{path:{type:"string"}},required:["path"]}}},
 {type:"function",function:{name:"apply_patch",description:"Apply a unified diff patch in a git repo (approval required)",parameters:{type:"object",properties:{path:{type:"string"},patch:{type:"string"}},required:["patch"]}}},
 {type:"function",function:{name:"git_write",description:"Git add/commit/checkpoint-stash (approval required)",parameters:{type:"object",properties:{path:{type:"string"},subcommand:{type:"string",enum:["add","commit","checkpoint"]},message:{type:"string"}},required:["subcommand"]}}},
 {type:"function",function:{name:"bg_manage",description:"List background job logs or tail one",parameters:{type:"object",properties:{action:{type:"string",enum:["list","tail"]},id:{type:"string"}},required:["action"]}}},
 {type:"function",function:{name:"use_skill",description:"Load a skill's instructions by name (review, fix-bug, refactor, ship-check, handoff, bazzite-ops, bazzite)",parameters:{type:"object",properties:{name:{type:"string"}},required:["name"]}}},
 {type:"function",function:{name:"find_files",description:"Find files by name glob under a directory",parameters:{type:"object",properties:{pattern:{type:"string"},path:{type:"string"}},required:["pattern"]}}},
 {type:"function",function:{name:"search_files",description:"Grep for a pattern under a directory in Adam's home",parameters:{type:"object",properties:{pattern:{type:"string"},path:{type:"string"}},required:["pattern"]}}},
 {type:"function",function:{name:"web_search",description:"Search the web via local SearXNG. Returns titles, URLs, snippets. Cite URLs in your answer.",parameters:{type:"object",properties:{query:{type:"string"}},required:["query"]}}},
 {type:"function",function:{name:"fetch_url",description:"Fetch a web page and return its text",parameters:{type:"object",properties:{url:{type:"string"}},required:["url"]}}},
 {type:"function",function:{name:"write_file",description:"Write a text file under Adam's home. Requires Adam's approval in the UI; existing file is backed up first.",parameters:{type:"object",properties:{path:{type:"string"},content:{type:"string"}},required:["path","content"]}}},
 {type:"function",function:{name:"run_command",description:"Run a shell command in Adam's home directory. Requires Adam's approval in the UI.",parameters:{type:"object",properties:{command:{type:"string"}},required:["command"]}}},
 {type:"function",function:{name:"git",description:"Read-only git status/diff/log/branch in a repo under home",parameters:{type:"object",properties:{path:{type:"string"},subcommand:{type:"string",enum:["status","diff","log","branch"]}},required:["path"]}}},
 {type:"function",function:{name:"todo",description:"Manage a persistent todo list: list/add/done/clear",parameters:{type:"object",properties:{action:{type:"string",enum:["list","add","done","clear"]},text:{type:"string"},index:{type:"number"}},required:["action"]}}},
 {type:"function",function:{name:"edit_file",description:"Patch a file: replace exact old text with new text (must occur once). Approval required, backup saved. Prefer this over write_file for edits.",parameters:{type:"object",properties:{path:{type:"string"},old:{type:"string"},new:{type:"string"}},required:["path","old","new"]}}},
 {type:"function",function:{name:"delegate",description:"Ask another model (default coding-free via LiteLLM) a subtask and get its answer",parameters:{type:"object",properties:{task:{type:"string"},model:{type:"string"}},required:["task"]}}},
 {type:"function",function:{name:"memory",description:"Long-term memory notes: read them, or add a note (approval required)",parameters:{type:"object",properties:{action:{type:"string",enum:["read","add"]},text:{type:"string"}},required:["action"]}}}
];
const WEB_TOOLS=TOOLS.filter(t=>t.function.name==="web_search"||t.function.name==="fetch_url");

function isReadOnlyCmd(cmd){
  if(!cmd)return false;
  const bare=cmd.replace(/"[^"]*"|'[^']*'/g,'""');
  if(/[;<>`]|&&|\|\||\$\(|\bsudo\b/.test(bare))return false;
  const parts=bare.split("|").map(x=>x.trim());
  const okPipe=/^(grep|head|tail|wc|sort|uniq|cut|tr)\b/;
  if(!parts.slice(1).every(x=>okPipe.test(x)))return false;
  const first=parts[0],tok=first.split(/\s+/)[0];
  const allow=["env","printenv","uname","hostname","whoami","id","pwd","date","uptime","df","free",
    "ls","cat","head","tail","wc","ps","ss","du","stat","file","which","echo","printf","lsblk",
    "lscpu","lsusb","lspci","sensors","nvidia-smi","rocm-smi","grep","find"];
  if(tok==="systemctl")return /^systemctl\s+(--user\s+)?(status|list-units|list-unit-files|show|is-active|is-enabled|cat)\b/.test(first);
  if(tok==="journalctl")return !/--vacuum|--rotate|--flush/.test(first);
  if(tok==="ip")return /^ip\s+(-\w+\s+)?(addr|link|route|neigh)(\s+show)?\b/.test(first);
  if(tok==="find")return !/-(delete|exec|execdir|fprint)/.test(first);
  return allow.includes(tok);
}
function approvalScopeKey(name,args){
  if(name==="run_command"){
    const tok=String(args.command||"").trim().split(/\s+/)[0]||"cmd";
    return "run_command:"+tok;
  }
  if((name==="write_file"||name==="edit_file")&&args.path)return name+":"+args.path;
  return name;
}

let pluginCache=null;
async function loadPlugins(refresh){
  try{
    pluginCache=await (await fetch("/api/plugins"+(refresh?"?refresh=1":""))).json();
  }catch(e){pluginCache={skills:[],mcp:[]}}
  return pluginCache;
}
$("pluginsbtn").onclick=async()=>{
  let modal=document.getElementById("pluginsmodal");
  if(!modal){
    modal=document.createElement("div");modal.id="pluginsmodal";
    modal.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,.7);z-index:55;display:flex;align-items:center;justify-content:center";
    modal.onclick=e=>{if(e.target===modal)modal.remove()};
    document.body.appendChild(modal);
  }
  const renderPlugModal=(j,loading)=>{
    const skills=j?.skills?.length?j.skills.map(x=>"• "+x.name+" ("+x.chars+" chars) — "+x.preview).join("\n"):"(none — drop .md files in "+(j?.skills_dir||"~/local-ai-chat/skills")+")";
    const mcp=loading?"Loading MCP tools…":(j?.mcp?.length?j.mcp.map(x=>x.error?"• "+x.server+": ⚠ "+x.error:"• "+x.server+"/"+x.name+" — "+x.description).join("\n"):"(none — add servers to "+(j?.mcp_config||"~/local-ai-chat/mcp.json")+")");
    modal.innerHTML='<div style="background:#0d0d10;border:1px solid #2a2a35;border-radius:16px;max-width:640px;width:92%;max-height:85vh;overflow:auto;padding:20px;line-height:1.55">'+
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px"><b>Tools, Skills &amp; MCP</b><div style="display:flex;gap:6px"><button class="ghost" id="_plref">Refresh</button><button class="ghost" data-action="close-plugins">×</button></div></div>'+
      '<div style="white-space:pre-wrap;font-size:13px"><b>Built-in tools</b>\nlist_dir, read_file, search_files, git, todo, web_search, fetch_url — free\nwrite_file, edit_file, run_command, memory add — approval-gated (backup + Revert)\n\n<b>Skills</b> — type /skill:name in composer\n'+esc(skills)+'\n\n<b>MCP servers</b>\n'+esc(mcp)+'</div></div>';
    modal.querySelector("#_plref")?.addEventListener("click",async()=>{
      renderPlugModal(j,true);
      const nj=await loadPlugins(true);
      renderPlugModal(nj,false);
    });
  };
  renderPlugModal(pluginCache,true);
  const j=await loadPlugins(false);
  renderPlugModal(j,false);
};

function modalBox(html,onMount){
  return new Promise(res=>{
    const ov=document.createElement("div");
    ov.style.cssText="position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:85;display:flex;align-items:center;justify-content:center";
    ov.innerHTML='<div style="background:#0d0d10;border:1px solid #2a2a35;border-radius:14px;padding:18px;width:min(520px,92%);max-height:85vh;overflow:auto">'+html+"</div>";
    document.body.appendChild(ov);
    let done=false;
    const finish=v=>{if(done)return;done=true;ov.remove();res(v)};
    ov._res=finish;
    ov.querySelectorAll("[data-v]").forEach(b=>b.onclick=()=>finish(b.dataset.v));
    const inp=ov.querySelector("input,textarea");if(inp){inp.focus();inp.select&&inp.select()}
    ov.addEventListener("keydown",e=>{
      if(e.key==="Escape")finish(null);
      if(e.key==="Enter"&&inp&&inp.tagName==="INPUT")finish(inp.value);
    });
    const ok=ov.querySelector("[data-ok]");if(ok)ok.onclick=()=>finish(inp?inp.value:true);
    if(onMount)onMount(ov);
  });
}
async function uiAlert(msg){await modalBox("<p style='white-space:pre-wrap'>"+esc(msg)+"</p><div style='display:flex;justify-content:flex-end'><button class='ghost' data-v='1'>OK</button></div>")}
async function uiConfirm(msg){
  const v=await modalBox("<p style='white-space:pre-wrap'>"+esc(msg)+"</p><div style='display:flex;gap:8px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button><button class='ghost' data-v='1' style='border-color:#3f3f46;color:#bbf7d0'>Confirm</button></div>");
  return v==="1";
}
async function uiPrompt(msg,def=""){
  return modalBox("<p>"+esc(msg)+"</p><input value='"+esc(def)+"' style='width:100%;background:#070708;border:1px solid #262626;color:#fff;padding:9px;border-radius:8px'><div style='display:flex;gap:8px;margin-top:12px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button><button class='ghost' data-ok='1' style='border-color:#3f3f46;color:#bbf7d0'>OK</button></div>");
}

/* Approval card with Approve / Allow for session / Deny */
function approvalCard(title,detail,scopeKey){
  return new Promise(resolve=>{
    const card=document.createElement("div");
    card.style.cssText="position:fixed;left:50%;bottom:96px;transform:translateX(-50%);z-index:80;"+
      "background:#0d0d10;border:1px solid #eab308;border-radius:14px;padding:15px 17px;max-width:740px;width:92%;"+
      "box-shadow:0 12px 40px rgba(0,0,0,.78);animation:fadeUp .2s ease both";
    card.innerHTML="<b>⚠ "+esc(title)+'</b>'+
      '<pre style="white-space:pre-wrap;max-height:280px;overflow:auto;background:#070708;border:1px solid #262626;border-radius:10px;padding:10px;font-size:12px;margin:10px 0">'+formatDiff(detail)+"</pre>"+
      '<div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap">'+
      '<button data-no style="border-color:#7f1d1d;color:#fca5a5">⛔ Deny</button>'+
      (scopeKey?'<button data-sess style="border-color:#06b6d4;color:#a5f3fc;background:#082f3a">Allow for session ('+esc(scopeKey)+')</button>':"")+
      '<button data-yes style="background:#ececf1;border-color:#ececf1;color:#000;font-weight:600">Approve</button></div>';
    const _sections=String(detail).split(/(?=^diff --git )/m).filter(s=>s.startsWith("diff --git"));
    if(_sections.length>1){
      const box=document.createElement("div");
      box.innerHTML="<b>Apply which files?</b>"+_sections.map((s,i)=>{
        const f=(s.match(/^diff --git a\/(\S+)/)||[])[1]||("file "+(i+1));
        return '<label style="display:block"><input type="checkbox" data-hunk="'+i+'" checked> '+esc(f)+"</label>";}).join("");
      card.insertBefore(box,card.lastElementChild);
      card._sections=_sections;
    }
    document.body.appendChild(card);
    const cleanup=()=>{document.removeEventListener("keydown",_key);card.remove()};
    const approve=dec=>{
      if(dec==="session"&&scopeKey){sessionAllows.add(scopeKey);saveSessionAllows()}
      if(dec!=="no"&&card._sections){
        const picked=[...card.querySelectorAll("[data-hunk]:checked")].map(x=>card._sections[+x.dataset.hunk]);
        if(!picked.length)dec="no";else window._partialPatch=picked.join("")}
      if(dec==="no")window._partialPatch=null;
      cleanup();resolve(dec)};
    const _key=e=>{if(e.target.matches("input,textarea"))return;
      if(e.key==="y"||e.key==="Y")approve("yes");
      else if(e.key==="n"||e.key==="N")approve("no");
      else if((e.key==="s"||e.key==="S")&&scopeKey)approve("session")};
    document.addEventListener("keydown",_key);
    card.querySelector("[data-yes]").onclick=()=>approve("yes");
    card.querySelector("[data-no]").onclick=()=>approve("no");
    const sb=card.querySelector("[data-sess]");
    if(sb)sb.onclick=()=>approve("session");
  });
}

async function agentSend(c,backend,model,webOnly,branchBid,branchIdx){
  const asst={role:"assistant",content:"working",meta:webOnly?"web search":"agent",ts:Date.now(),toolCards:[]};
  c.msgs.push(asst);
  if(branchBid)finalizeNewBranch(c,branchBid,branchIdx);
  save();render();
  const t0=performance.now();let lastUsage=null,lastTimings=null;
  let allTools=WEB_TOOLS;
  if(!webOnly){
    const plugs=await loadPlugins(false);
    const mcpTools=(plugs.mcp||[]).filter(t=>!t.error).map(t=>({type:"function",function:{
      name:"mcp__"+t.server+"__"+t.name,description:"[MCP "+t.server+"] "+t.description,parameters:t.schema}}));
    allTools=[...TOOLS,...mcpTools];
  }
  let skillNote="";
  const lastUser=[...c.msgs].reverse().find(m=>m.role==="user");
  const skillRefs=lastUser?[...String(lastUser.content||"").matchAll(/\/skill:([\w-]+)/g)].map(m=>m[1]):[];
  for(const sn of skillRefs){
    try{const j=await (await fetch("/api/skill?name="+encodeURIComponent(sn))).json();
      if(j.text)skillNote+="\n\n[Skill: "+sn+"]\n"+j.text;}catch(e){}
  }
  const ws=activeWorkspace();
  const pins=lsGet("lac_pins",[]);
  const stableSys=$("sys").value+(webOnly?"":". You are an agent running on Adam's Bazzite machine with tools. Use read tools freely. write_file, edit_file, and non-read-only run_command need Adam's approval; read-only commands are auto-approved. After web_search, use fetch_url before stating specific facts like versions or dates; cite URLs. Never print secret values (keys, tokens, passwords). After a delegate tool result, always write your own summary of what the subagent did and finish any part of the request you kept for yourself; never end the turn with only the subagent output.");
  const volatileSys=(pins.length?"\n\nPinned facts:\n"+pins.map(p=>"- "+p).join("\n"):"")+skillNote+
    (webOnly?"\nWeb search tools via local SearXNG; fetch before quoting specifics, cite URLs."
     :"\nActive workspace directory: "+ws+(sandboxMode?"\nSANDBOX MODE: isolated per-chat sandbox; ~ is the sandbox.":"")+
      (lsGet("lac_refs",[]).length?"\nReference mounts (READ-ONLY): "+lsGet("lac_refs",[]).join(", "):"")+
      (planMode?"\nPLAN MODE: read/search only, present a plan, wait for Build & Execute.":""));
  const msgs=[{role:"system",content:stableSys+volatileSys},
    ...c.msgs.slice(0,-1).map(m=>({role:m.role,content:m.content}))];
  let delegateBlocks="";
  try{
    const seenCalls={};
    for(let step=0;step<10;step++){
      if(stopRequested){asst.content=(asst.content==="working"?"":asst.content+"\n\n")+"⏹ stopped by Adam";break}
      const bodyEl=[...document.querySelectorAll(".msg .body")].at(-1);
      const stepTools=(!webOnly&&planMode)?allTools.filter(t=>!["write_file","edit_file","run_command","apply_patch","git_write"].includes(t.function.name)&&!t.function.name.startsWith("mcp__"))
        :preset==="create"?allTools.filter(t=>!["apply_patch","git_write"].includes(t.function.name)):allTools;
      ageToolResults(msgs);
      const out=await streamChat(backend,model,msgs,stepTools,o=>{
        asst.content=delegateBlocks+(o.content||"");
        asst.thinking=o.reasoning||undefined;
        if(bodyEl){if(o.reasoning)liveThink(bodyEl,o.reasoning);liveContent(bodyEl,asst.content?md(asst.content):'<span class="working">working</span>');}
        maybeScroll();
      });
      lastUsage=out.usage;lastTimings=out.timings;
      if(out.reasoning)asst.thinking=out.reasoning;
      const m={role:"assistant",content:out.content||""};
      if(out.tool_calls.length)m.tool_calls=out.tool_calls;
      msgs.push(m);
      if(!out.tool_calls.length){asst.content=delegateBlocks+(out.content||(delegateBlocks?"_(parent model added no summary of its own)_":"(no answer)"));break}
      for(const tc of out.tool_calls){
        const name=tc.function.name;let args={};
        const callKey=name+":"+(tc.function.arguments||"");
        seenCalls[callKey]=(seenCalls[callKey]||0)+1;
        if(seenCalls[callKey]>2){
          msgs.push({role:"tool",tool_call_id:tc.id,name,content:"Loop detected: identical tool call repeated 3 times. Stop repeating it; change approach or answer with what you have."});
          continue;
        }
        try{args=JSON.parse(tc.function.arguments||"{}")}catch(e){}
        const scopeKey=approvalScopeKey(name,args);
        let approved=true,status="ok",detail=null;
        if(name==="write_file"||name==="edit_file"||name==="run_command"||name==="apply_patch"||name==="git_write"||name==="delegate"||name.startsWith("mcp__")){
          if(name==="delegate")detail="Subagent task:\n"+String(args.task||"")+
            "\n\nApproving lets the subagent write files and run commands (home-jailed, destructive blocked). Deny = no delegation.";
          else if(name==="run_command")detail=String(args.command||"");
          else if(name==="edit_file")detail=args.path+"\n\n"+String(args.old||"").split("\n").map(l=>"- "+l).join("\n")+"\n"+String(args.new||"").split("\n").map(l=>"+ "+l).join("\n");
          else if(name==="write_file"){
            let oldText="";
            try{
              const rr=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
                body:JSON.stringify({name:"read_file",args:{path:args.path},approved:false})});
              const rj=(await rr.json()).result;
              if(rj&&!String(rj).startsWith("error"))oldText=String(rj);
            }catch(e){}
            detail=args.path+(oldText?"\n\n"+oldText.split("\n").slice(0,40).map(l=>"- "+l).join("\n"):"\n\n(new file)")+
              "\n"+String(args.content||"").split("\n").slice(0,40).map(l=>"+ "+l).join("\n");
          }else if(name==="apply_patch")detail=String(args.patch||"");
          else detail=JSON.stringify(args,null,2).slice(0,1500);
          if(name==="run_command"&&$("autoread").checked&&isReadOnlyCmd(args.command)){
            approved=true;status="auto";
          }else if(sessionAllowed(scopeKey)){
            approved=true;status="auto";
          }else{
            const dec=await approvalCard("Agent wants to "+(name==="delegate"?"delegate to a subagent":name==="run_command"?"run a command":name==="write_file"?"write a file":name==="edit_file"?"edit a file":"use "+name),detail,scopeKey);
            approved=(dec==="yes"||dec==="session");
            if(approved&&name==="apply_patch"&&window._partialPatch){
              args.patch=window._partialPatch;window._partialPatch=null;}
            status=approved?"ok":"denied";
          }
        }
        const _toolT0=performance.now();
        const card={name,args,status,summary:(args.path||args.command||args.query||args.url||args.task||"").toString().slice(0,90),diff:detail,output:null};
        asst.toolCards.push(card);
        asst.content=delegateBlocks||"working";
        render();
        if(name==="delegate"&&!approved){
          card.output="DENIED by user — delegation not run";render();
          msgs.push({role:"tool",tool_call_id:tc.id,content:card.output});
          continue;
        }
        if(name==="delegate"){
          const chosenSub=lsGet("lac_submodel","");
          if(chosenSub)args={...args,model:chosenSub};
          delegateBanner(String(args.task||"subtask"),args.model||"coding-free",true);
          const sub=childChat("subagent",String(args.task||"subtask"),c.id);
          sub.msgs.push({role:"user",content:String(args.task||""),ts:Date.now()},
            {role:"assistant",content:"working",meta:"subagent · "+(args.model||"coding-free"),ts:Date.now()});
          save();render();
          const tr2=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
            body:JSON.stringify({name,args,approved,sandbox:sandboxMode?c.id:null,workspace:c.workspace||"~"})});
          const j2=await tr2.json().catch(()=>({}));
          card.ms=Math.round(performance.now()-_toolT0);card.output=String(j2.result||j2.error||"(subagent returned no text)");
          if(j2.error||!j2.result)card.status="error";
          sub.msgs[1].content=card.output;sub.msgs[1].meta="subagent done";
          delegateBlocks+="[[subagent · "+String(args.task||"subtask").slice(0,60).replace(/[\]]/g,"")+"]]\n"+card.output.slice(0,8000)+"[[/]]\n\n";
          asst.content=delegateBlocks;
          delegateBanner(String(args.task||"subtask"),args.model||"coding-free",false,card.status==="error");
          save();render();
          msgs.push({role:"tool",tool_call_id:tc.id,content:card.output.slice(0,20000)});
          continue;
        }
        if(!approved){
          card.ms=Math.round(performance.now()-_toolT0);card.output="DENIED by user";
          render();
          msgs.push({role:"tool",tool_call_id:tc.id,content:"DENIED by user"});
          continue;
        }
        const tr=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({name,args,approved,sandbox:sandboxMode?c.id:null,workspace:c.workspace||"~"})});
        const tj=await tr.json();
        const result=String(tj.result||"");
        card.ms=Math.round(performance.now()-_toolT0);card.output=result;
        if(result.startsWith("error:")||result.startsWith("DENIED"))card.status="error";
        if(tj.backup_path){card.backup_path=tj.backup_path;card.path=tj.path||args.path}
        render();
        msgs.push({role:"tool",tool_call_id:tc.id,content:result.slice(0,20000)});
      }
      if(step===9)asst.content=delegateBlocks+"(stopped after 10 tool steps)";
    }
  }catch(e){
    if(e.name==="AbortError"||stopRequested)asst.content=(asst.content&&asst.content!=="working"?asst.content+"\n\n":"")+"⏹ stopped";
    else asst.content=(asst.content&&asst.content!=="working"?asst.content+"\n\n":"")+"⚠ "+e.message;
  }
  asst.meta=(webOnly?"web · ":"agent · ")+(recordUsage(lastUsage,lastTimings,model,(performance.now()-t0)/1000)||model);
  endGeneration();save();render();if(!stopRequested)autoTitle(c,backend,model);
}

function childChat(kind,title,parentId){
  const c={id:Date.now()+"-"+Math.random().toString(36).slice(2,7),
    title:(kind==="shell"?"⌨ ":"")+title.slice(0,44),msgs:[],child:kind,parent:parentId,
    settings:chatSettings(),workspace:activeWorkspace()};
  chats.unshift(c);save();render();return c;
}
async function shellSend(parent,cmd){
  if(!cmd)return;
  const c=childChat("shell",cmd,parent.id);/* stay in parent; shell lives inline */
  parent.msgs.push({role:"assistant",content:"[[⌨ shell · "+cmd.slice(0,60)+"]]running…[[/]]",meta:"shell",ts:Date.now()});
  const parentMsg=parent.msgs[parent.msgs.length-1];
  c.msgs.push({role:"user",content:"! "+cmd,ts:Date.now()});
  $("input").value="";$("tokest").textContent="";
  const asst={role:"assistant",content:"working",meta:"shell",ts:Date.now()};
  c.msgs.push(asst);save();render();
  const scopeKey=approvalScopeKey("run_command",{command:cmd});
  let approved=(isReadOnlyCmd(cmd)&&$("autoread").checked)||sessionAllowed(scopeKey);
  if(!approved){
    const dec=await approvalCard("Run shell command",cmd,scopeKey);
    approved=(dec==="yes"||dec==="session");
  }
  if(!approved){asst.content="denied: "+cmd;parentMsg.content="[[shell · "+cmd.slice(0,60)+"]]denied[[/]]";save();render();return}
  document.body.classList.add("generating");$("sb-state").textContent="● generating";
  try{
    const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"run_command",args:{command:cmd},approved:true,workspace:activeWorkspace(),sandbox:sandboxMode?parent.id:null})});
    const res=(await r.json()).result;
    asst.content="$ "+cmd+"\n\n```\n"+String(res).slice(0,12000)+"\n```";
    parentMsg.content="[[⌨ shell · "+cmd.slice(0,60)+"]]"+String(res).slice(0,4000)+"[[/]]";
  }catch(e){asst.content="error: "+e.message;parentMsg.content="[[shell · "+cmd.slice(0,60)+"]]error: "+e.message+"[[/]]"}
  document.body.classList.remove("generating");$("sb-state").textContent="idle";save();render();
}
function slashCmd(c,text){
  const [cmd,...rest]=text.split(/\s+/);const arg=rest.join(" ");
  $("input").value="";
  const macros=lsGet("lac_macros",{});
  const note=t=>{c.msgs.push({role:"assistant",content:t,meta:"command",ts:Date.now()});save();render()};
  if(cmd==="/macro"){
    const [sub,name,...tpl]=arg.split(/\s+/);
    if(sub==="set"&&name&&tpl.length){macros[name]=tpl.join(" ");lsSet("lac_macros",macros);
      return c.msgs.push({role:"assistant",content:"Macro saved: /"+name,meta:"command",ts:Date.now()}),save(),render()}
    if(sub==="del"&&name){delete macros[name];lsSet("lac_macros",macros);
      return c.msgs.push({role:"assistant",content:"Macro deleted: /"+name,meta:"command",ts:Date.now()}),save(),render()}
    const names=Object.keys(macros);
    return c.msgs.push({role:"assistant",content:names.length?("**Macros**\n"+names.map(n=>"- `/"+n+"` — "+macros[n].slice(0,80)).join("\n")):"No macros. `/macro set review Review this code: $ARGS`",meta:"command",ts:Date.now()}),save(),render();
  }
  if(cmd==="/stars")return jumpRail();
  if(cmd==="/refs"){
    const refs=lsGet("lac_refs",[]);
    const parts=arg.split(/\s+/);
    if(parts[0]==="add"&&parts[1]){refs.push(parts.slice(1).join(" "));lsSet("lac_refs",refs);
      return note("Reference added: `"+parts.slice(1).join(" ")+"` (read-only context mount)")}
    if(parts[0]==="clear"){lsSet("lac_refs",[]);return note("References cleared.")}
    return note(refs.length?("**Reference mounts** (agent is told to treat as read-only):\n"+refs.map(r=>"- `"+r+"`").join("\n"))
      :"No reference mounts. `/refs add ~/path` adds one.");
  }
  if(cmd==="/handoff"){
    const c=cur();if(!c)return note("No chat selected.");
    const md="# Handoff: "+(c.title||"chat")+"\n\nWorkspace: `"+activeWorkspace()+
      "`\nModel: "+($("model").value||"?")+"\nExported: "+new Date().toISOString()+"\n\n"+
      c.msgs.map(m=>"## "+(m.role==="user"?"User":"Assistant")+"\n\n"+String(m.content||"")).join("\n\n")+
      "\n\n---\nContinue this work. Verify state on disk before acting; do not assume prior claims.";
    const blob=new Blob([md],{type:"text/markdown"});
    const aEl=document.createElement("a");
    aEl.href=URL.createObjectURL(blob);
    aEl.download="handoff-"+(c.title||"chat").replace(/[^\w-]+/g,"-").slice(0,40)+".md";
    aEl.click();URL.revokeObjectURL(aEl.href);
    return note("Handoff exported ("+c.msgs.length+" messages). Paste it into OpenCode/Muse to continue there.");
  }
  if(cmd==="/bg"){
    if(!arg)return note("`/bg <command>` runs it in background; `/jobs` checks.");
    (async()=>{
      if(!await uiConfirm("Run in background?\n\n"+arg))return;
      const r=await fetch("/api/bg",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({command:arg,approved:true})});
      const j=await r.json();
      note(j.ok?("▶ background job #"+j.job+" started. `/jobs` to check."):"⚠ "+(j.error||"failed"));
    })();
    return;
  }
  if(cmd==="/jobs"){
    (async()=>{
      const j=await (await fetch("/api/jobs")).json();
      if(!j.jobs?.length)return note("No background jobs.");
      note("**Background jobs**\n"+j.jobs.map(x=>"- #"+x.id+" "+(x.running?"⏳ running":"exit "+x.exit)+" ("+x.age_s+"s) `"+x.cmd+"`"+(x.tail?"\n```\n"+x.tail.slice(-800)+"\n```":"")).join("\n"));
    })();
    return;
  }
  if(cmd==="/commit"){
    (async()=>{
      const ws=activeWorkspace();
      const gi=await (await fetch("/api/gitinfo?path="+encodeURIComponent(ws))).json();
      if(!gi.branch)return note("Workspace `"+ws+"` is not a git repo.");
      if(!gi.dirty)return note("Nothing to commit in `"+ws+"` ("+gi.branch+", clean).");
      const msg=arg||await uiPrompt("Commit message ("+gi.dirty+" dirty files on "+gi.branch+"):");
      if(!msg)return;
      if(!await uiConfirm("git add -A && git commit in "+ws+"?\n\nMessage: "+msg))return;
      const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({name:"run_command",approved:true,args:{command:
          "git -C "+ws.replace(/[^\w~/.-]/g,"")+" add -A && git -C "+ws.replace(/[^\w~/.-]/g,"")+" commit -m "+JSON.stringify(msg)}})});
      const j=await r.json();
      note("```\n"+String(j.result||j.error||"").slice(0,1500)+"\n```");
    })();
    return;
  }
  if(cmd==="/ws"){
    const presets=lsGet("lac_ws_presets",{home:"~",chat:"~/local-ai-chat"});
    const parts=arg.split(/\s+/);
    if(parts[0]==="set"&&parts[1]&&parts[2]){presets[parts[1]]=parts.slice(2).join(" ");lsSet("lac_ws_presets",presets);
      return note("Workspace preset `"+parts[1]+"` → `"+presets[parts[1]]+"`")}
    if(arg&&presets[arg]){setWorkspace(presets[arg]);return note("Workspace: `"+presets[arg]+"`")}
    return note("**Workspace presets** — `/ws name` switches:\n"+Object.entries(presets).map(([k,v])=>"- `"+k+"` → `"+v+"`").join("\n")+"\n\n`/ws set name ~/path` adds one.");
  }
  if(cmd==="/theme"){
    const themes=["default","mono","warm","ice"];
    if(!themes.includes(arg))return note("Syntax themes: "+themes.join(", ")+" — `/theme warm`");
    document.body.className=document.body.className.replace(/syn-\w+/g,"").trim();
    if(arg!=="default")document.body.classList.add("syn-"+arg);
    lsSet("lac_syntheme",arg);
    return note("Syntax theme: "+arg);
  }
  if(cmd==="/presets"){
    const est=s=>Math.ceil(String(s||"").length/4);
    const toolsTok=est(JSON.stringify(TOOLS));
    return note("**Preset overhead** (system prompt tokens, est.)\n"+
      Object.entries(PRESETS).map(([k,v])=>"- "+k+": ~"+est(v)+" tok").join("\n")+
      "\n- agent tool schemas: ~"+toolsTok+" tok (only when Agent tools on)"+
      "\n- current system prompt: ~"+est($("sys").value)+" tok");
  }
  if(cmd==="/ledger"){
    const ledger=lsGet("lac_ledger",{});
    const rows=Object.entries(ledger).sort().reverse().slice(0,30);
    const audits=lsGet("lac_compact_audit",[]);
    return note((rows.length?"**Token ledger** (day · model — req, in/out):\n"+rows.map(([k,v])=>"- "+k+" — "+v.req+" req, "+v.in.toLocaleString()+"/"+v.out.toLocaleString()).join("\n"):"No usage recorded yet.")+
      (audits.length?"\n\n**Compactions:** "+audits.length+" (last: "+audits[audits.length-1].msgs_compacted+" msgs, "+audits[audits.length-1].chars_before.toLocaleString()+" chars → "+audits[audits.length-1].summary_chars.toLocaleString()+" chars)":""));
  }
  if(cmd==="/sources"){
    const urls=new Set();
    for(const m of c.msgs)for(const u of String(m.content||"").matchAll(/https?:\/\/[^\s)\]]+/g))urls.add(u[0]);
    const list=[...urls];
    modalBox("<b>🔗 Sources in this chat ("+list.length+")</b>"+
      (list.length?list.map(u=>"<div style='padding:6px 0;border-bottom:1px solid #262626'><a href='"+esc(u)+"' target='_blank' rel='noopener' style='color:#67e8f9;word-break:break-all'>"+esc(u)+"</a></div>").join(""):"<div>No URLs yet.</div>"));
    return;
  }
  if(cmd==="/comparechats"||cmd==="/compare")return note("Compare is its own tab now — use the ⚖ Compare button in the sidebar.");
  if(cmd==="/pin"){
    const pins=lsGet("lac_pins",[]);
    if(arg==="clear"){lsSet("lac_pins",[]);return note("Pins cleared.")}
    if(arg){pins.push(arg);lsSet("lac_pins",pins);return note("Pinned: "+arg)}
    return note(pins.length?"**Pinned facts** (injected into system prompt):\n"+pins.map(p=>"- "+p).join("\n")+"\n\n`/pin clear` removes all.":"No pins. `/pin <fact>` adds one.");
  }
  if(cmd==="/allow"){
    if(!arg)return note("**Session allows**\n"+([...sessionAllows].map(x=>"- `"+x+"`").join("\n")||"(none)")+"\n\n`/allow write_file:~/proj/*` adds a glob.");
    sessionAllows.add(arg);saveSessionAllows();
    return note("Session allow added: `"+arg+"`");
  }
  if(cmd==="/warm"){
    const [backend,model]=($("model").value||"").split("|");
    note("Warming "+model+"…");
    streamChat(backend,model,[{role:"user",content:"hi"}],null,null)
      .then(()=>note("✓ "+model+" warm (TTFT "+(window._lastTtft??"?")+"ms)."))
      .catch(e=>note("⚠ warm failed: "+e.message))
      .finally(()=>{endGeneration();loadSystem()});
    return;
  }
  if(cmd==="/snip"){
    const snips=lsGet("lac_snips",{});
    const parts=arg.split(/\s+/);
    if(parts[0]==="set"&&parts[1]){snips[parts[1]]=arg.split(/\s+/).slice(2).join(" ");lsSet("lac_snips",snips);
      return note("Snippet `"+parts[1]+"` saved. `/snip "+parts[1]+"` inserts it.")}
    if(parts[0]==="del"&&parts[1]){delete snips[parts[1]];lsSet("lac_snips",snips);
      return note("Snippet `"+parts[1]+"` deleted.")}
    if(arg&&snips[arg]){$("input").value=snips[arg];$("input").dispatchEvent(new Event("input"));$("input").focus();return}
    const names=Object.keys(snips);
    return note(names.length?"**Snippets** — `/snip name` inserts:\n"+names.map(n=>"- `"+n+"`").join("\n"):"No snippets. `/snip set name text...` saves one.");
  }
  if(cmd==="/telemetry"){const t=lsGet("lac_telemetry",{streams:0,aborts:0,errors:0});
    return c.msgs.push({role:"assistant",content:"**Stream telemetry** — streams: "+t.streams+" · aborts: "+t.aborts+" · errors: "+t.errors,meta:"command",ts:Date.now()}),save(),render()}
  if(cmd==="/idle"){const n=parseInt(arg)||0;lsSet("lac_idle_min",n);
    return c.msgs.push({role:"assistant",content:n?("Idle auto-unload after "+n+" min."):"Idle auto-unload off.",meta:"command",ts:Date.now()}),save(),render()}
  const macroName=cmd.slice(1);
  if(macros[macroName]){
    $("input").value=macros[macroName].replaceAll("$ARGS",arg);
    return send();
  }
  if(cmd==="/help")return note("**Commands**\n- `!command` — run shell command directly (read-only auto-approved)\n- `@path` — attach a file from your workspace (autocomplete pops up as you type)\n- `/skill:name` — load a local skill markdown file\n- `/new` · `/clear` · `/compact` · `/undo`\n- `/chat` · `/code` · `/create` · `/plan` · `/agent` · `/web`\n- `/model name` · `/workspace path` · `/folder`");
  if(cmd==="/new")return newChat();
  if(cmd==="/clear"){c.msgs=[];save();render();return}
  if(cmd==="/compact")return $("compact").click();
  if(["/code","/chat","/create","/codex"].includes(cmd)){preset=cmd.slice(1);$("sys").value=PRESETS[preset];$("temp").value=(+MODEINFO[preset].temp).toFixed(2);applyMode();saveSettings();return note("Mode: **"+preset+"**")}
  if(cmd==="/plan"){$("planbtn").click();return note(planMode?"**Plan mode on** — read/search only.":"**Build mode** — full agent tools with approvals.")}
  if(cmd==="/agent"){$("agent").checked=!$("agent").checked;if(!$("agent").checked){planMode=false;$("planbtn").classList.remove("on");applyMode()}saveSettings();return note("Agent tools: **"+($("agent").checked?"on":"off")+"**")}
  if(cmd==="/web"){$("webbtn").click();return note("Web search: **"+(webMode?"on":"off")+"**")}
  if(cmd==="/workspace"){if(arg){setWorkspace(arg);return note("Workspace: `"+activeWorkspace()+"`")}return $("wsbtn").click()}
  if(cmd==="/folder")return $("newfolder").click();
  if(cmd==="/diff")return openGitDiffCanvas(arg||undefined);
  if(cmd==="/memory")return editMemoryFull();
  if(cmd==="/skill")return editSkill(arg||undefined);
  if(cmd==="/export")return arg==="html"?exportHtml():$("export").click();
  if(cmd==="/archived"){showArchived=!showArchived;renderSidebar();return uiAlert(showArchived?"Showing archived chats.":"Archived chats hidden.")}
  if(cmd==="/privacy")return fetch("/api/privacy",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({lock:arg!=="off"})}).then(r=>r.json()).then(j=>uiAlert(j.privacy_lock?"Privacy lock ON — LiteLLM and web search blocked.":"Privacy lock off."));
  if(cmd==="/maintain")return fetch("/api/maintain",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({approved:true})}).then(r=>r.json()).then(j=>uiAlert("DB integrity: "+j.integrity+"\n"+j.bytes_before+" → "+j.bytes_after+" bytes"));
  if(cmd==="/undo"){c.msgs=c.msgs.slice(0,-2);save();render();return}
  if(cmd==="/trash"){
    let trash=[];try{trash=JSON.parse(localStorage.getItem("lac_trash")||"[]")}catch(e){}
    trash=trash.filter(t=>Date.now()-(t.deletedAt||0)<14*864e5);
    if(arg==="restore"&&trash.length){const t=trash.shift();delete t.deletedAt;chats.unshift(t);curId=t.id;
      localStorage.setItem("lac_trash",JSON.stringify(trash));save();render();return}
    return note(trash.length?("🗑 Trash ("+trash.length+", kept 14 days):\n"+trash.map(t=>"- "+t.title).join("\n")+"\n\n`/trash restore` brings back the most recent."):"🗑 Trash is empty.");
  }
  if(cmd==="/worktree"){
    fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"git_write",args:{path:activeWorkspace(),subcommand:"worktree",message:arg},approved:true})})
      .then(r=>r.json()).then(j=>note("Worktree: "+(j.result||"done")));
    return;}
  if(cmd==="/policy"){
    const p=(arg||"suggest").trim();
    if(!["suggest","auto","full"].includes(p))return note("Usage: /policy suggest|auto|full (full only in Sandbox)");
    lsSet("lac_policy",p);
    if(p==="auto")["write_file","edit_file","apply_patch"].forEach(n=>sessionAllows.add(n));
    return note("Approval policy: **"+p+"**"+(p==="full"?" — full-auto applies only with Sandbox on":""));}
  if(cmd==="/queue"){
    if(!arg)return note("Usage: /queue <prompt> — runs after current turn");
    (window._promptQueue=window._promptQueue||[]).push(arg);
    const drain=()=>{if(generating)return setTimeout(drain,2000);
      const next=window._promptQueue.shift();if(!next)return;
      $("input").value=next;send().then?.(()=>setTimeout(drain,500));setTimeout(drain,3000);};
    drain();return note("Queued ("+window._promptQueue.length+"): "+arg.slice(0,80));}
  if(cmd==="/tailnetonly"){
    fetch("/api/tailnet_only",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({on:arg.trim()==="on"})}).then(r=>r.json())
      .then(j=>note("Tailnet-only tools: **"+(j.tailnet_only?"on — Funnel tool access blocked":"off")+"**"));
    return;}
  if(cmd==="/verify"){
    $("input").value="Run the relevant tests/checks for the last change, show the actual output, and report PASS/FAIL. Fix failures and re-run until green or blocked.";
    return send();}
  if(cmd==="/checkpoint"){
    fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"git_write",args:{path:activeWorkspace(),subcommand:"checkpoint"},approved:true})})
      .then(r=>r.json()).then(j=>note("Checkpoint: "+(j.result||"done")));
    return;}
  if(cmd==="/wide"){document.body.classList.toggle("wide");
    lsSet("lac_wide",document.body.classList.contains("wide"));
    return note("Wide density "+(document.body.classList.contains("wide")?"on":"off"));}
  if(cmd==="/phone"){fetch("/api/phone",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})
      .then(r=>r.json()).then(j=>note(j.reachable?
        "📱 Phone reachable at "+j.host+":"+j.port+" (DroidMCP route may still need the app running)."
        :"📱 Phone not reachable at "+j.host+" (offline, Tailscale down, or no open port)."))
      .catch(e=>note("⚠ phone check failed: "+e.message));return}
  if(cmd==="/route"){
    const profiles={fast:[/phi-4-mini/i,/qwen3\.5-9b/i,/mimo/i],
      code:[/coding-free/i,/qwen.*coder/i,/mimo/i],
      deep:[/qwen3\.6/i,/general-free/i,/qwen3\.5-9b/i],
      local:[/mimo/i,/qwen3\.5-9b/i],free:[/coding-free/i,/general-free/i]};
    const pats=profiles[arg.toLowerCase()];
    if(!pats)return note("**Quick-router** — `/route fast|code|deep|local|free` picks the first matching available model.");
    for(const p of pats){const o=[...$("model").options].find(o=>p.test(o.value)||p.test(o.textContent));
      if(o){$("model").value=o.value;saveSettings();
        return note("Route **"+arg+"** → **"+o.textContent+"**")}}
    return note("No available model matches route `"+arg+"`");}
  if(cmd==="/model"){const o=[...$("model").options].find(o=>o.textContent.toLowerCase().includes(arg.toLowerCase()));
    if(o){$("model").value=o.value;saveSettings();return note("Model: **"+o.textContent+"**")}return note("No model matches `"+arg+"`")}
  return note("Unknown command `"+cmd+"` — try `/help`");
}

async function expandAtFiles(text){
  const ws=activeWorkspace();
  let extra="";
  const c0=cur();
  if(c0&&!c0._rulesLoaded){c0._rulesLoaded=true;
    for(const rn of ["AGENTS.md",".lacrules"]){
      try{const rp=(ws==="~"?"~/":ws+"/")+rn;
        const rr=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({name:"read_file",args:{path:rp},approved:false})});
        const rres=(await rr.json()).result;
        if(rres&&!String(rres).startsWith("error")){
          extra+="\n\nWorkspace rules ("+rn+"):\n"+String(rres).slice(0,8000);break;}
      }catch(e){}}}
  if(/@err\b/.test(text)){
    const c1=cur();const lastErr=[...(c1?.msgs||[])].reverse()
      .find(m=>/error|FAIL|Traceback/i.test(String(m.content||"")));
    if(lastErr)extra+="\n\nLast error context:\n"+String(lastErr.content).slice(-4000);}
  if(/@git:(diff|staged)/.test(text)){
    try{const gr=await fetch("/api/gitdiff?path="+encodeURIComponent(ws));
      const gj=await gr.json();
      if(gj.diff)extra+="\n\nGit diff:\n```diff\n"+String(gj.diff).slice(0,20000)+"\n```";
    }catch(e){}}
  const refs=[...text.matchAll(/@([\w./~-]+(?::\d+-\d+)?)/g)].map(m=>m[1])
    .filter(r=>!r.startsWith("git:")).slice(0,3);
  for(const ref of refs){
    const cleanRef=ref.replace(/:\d+-\d+$/,"");
    const path=(cleanRef.startsWith("/")||cleanRef.startsWith("~"))?cleanRef:(ws==="~"?"~/"+cleanRef:ws+"/"+cleanRef);
    try{
      const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({name:"read_file",args:{path},approved:false})});
      const res=(await r.json()).result;
      if(res&&!String(res).startsWith("error")){
        let body=String(res).slice(0,60000);
        const rm=ref.match(/:(\d+)-(\d+)$/);
        if(rm)body=body.split("\n").slice(+rm[1]-1,+rm[2]).join("\n");
        body=body.slice(0,20000);
        let h=0;for(let i=0;i<body.length;i++)h=(h*31+body.charCodeAt(i))>>>0;
        const c=cur();c._atFiles=c._atFiles||{};
        if(c._atFiles[path]===h)extra+="\n\nFile: "+path+" (unchanged since last attach — content already in context)";
        else{c._atFiles[path]=h;extra+="\n\nFile: "+path+"\n```\n"+body+"\n```"}
      }
    }catch(e){}
  }
  return text+extra;
}
function liveThink(bodyEl,fullText){
  let el=bodyEl.querySelector(".thinklive");
  if(!el){el=document.createElement("div");el.className="thinklive";el.innerHTML='<span class="thinktext"></span>';bodyEl.prepend(el)}
  const t=el.querySelector(".thinktext");
  const curTxt=t.textContent;
  if(fullText.startsWith(curTxt))t.appendChild(document.createTextNode(fullText.slice(curTxt.length)));
  else t.textContent=fullText;
  if(el.scrollHeight-el.scrollTop-el.clientHeight<80)el.scrollTop=el.scrollHeight;
}
function liveContent(bodyEl,html){
  if(!bodyEl.querySelector(".livebody")&&bodyEl.textContent.trim()==="working")bodyEl.innerHTML="";
  let el=bodyEl.querySelector(".livebody");
  if(!el){el=document.createElement("div");el.className="livebody";bodyEl.appendChild(el)}
  el._pending=html;
  if(!el._raf)el._raf=requestAnimationFrame(()=>{
    el._raf=null;el.innerHTML=el._pending;
    const sc=$("msgs");if(sc.scrollHeight-sc.scrollTop-sc.clientHeight<160)sc.scrollTop=sc.scrollHeight;
  });
}
function endGeneration(){
  generating=false;stopRequested=false;aborter=null;
  $("send").textContent="Send";document.body.classList.remove("generating");
  $("sb-state").textContent="idle";
}

async function send(regen,branchBid,branchIdx){
  const c=cur()||(newChat(),cur());
  const text=$("input").value.trim();
  if(!regen&&text.startsWith("!")){return shellSend(c,text.slice(1).trim())}
  if(!regen&&text.startsWith("/")){return slashCmd(c,text)}
  if(!regen){
    if(!text&&!pendingImage)return;
    const full=text?await expandAtFiles(text):"(image)";
    const _b=estimateContextParts();
    if(_b.total>_b.limit*0.85&&!await uiConfirm("Prompt headroom low: ~"+_b.total.toLocaleString()+" of "+Math.round(_b.limit/1024)+"k tokens. Send anyway? (Compact shrinks history.)"))return;
    c.msgs.push({role:"user",content:full,ts:Date.now(),
      imageHash:pendingImageHash||undefined,
      image:pendingImage&&!pendingImageHash?pendingImage:undefined});
    if(branchBid)finalizeNewBranch(c,branchBid,branchIdx);
    setImage(null);
    if(c.title==="New chat"&&text)c.title=text.slice(0,42);
    $("input").value="";$("input").style.height="auto";$("tokest").textContent="";
    hideAc();
  }else if(!branchBid&&c.msgs.at(-1)?.role==="assistant"){
    c.msgs.pop();
  }
  if(!$("model").value){uiAlert("No backend is up. Start Ollama or the llama.cpp router first.");render();return}
  const [backend,model]=$("model").value.split("|");
  if($("agent").checked){save();render();return agentSend(c,backend,model,false,regen?branchBid:null,branchIdx)}
  if(webMode){save();render();return agentSend(c,backend,model,true,regen?branchBid:null,branchIdx)}
  const asst={role:"assistant",content:"working",meta:"",ts:Date.now()};
  c.msgs.push(asst);
  if(regen&&branchBid)finalizeNewBranch(c,branchBid,branchIdx);
  save();render();
  const bodyEl=[...document.querySelectorAll(".msg .body")].at(-1);
  const t0=performance.now();
  try{
    const hist=[];
    for(const m of c.msgs.slice(0,-1)){
      let img=m.image;
      if(!img&&m.imageHash){try{const r=await fetch("/api/attach/"+m.imageHash);
        const blob=await r.blob();
        img=await new Promise(res=>{const fr=new FileReader();
          fr.onload=()=>res(fr.result);fr.readAsDataURL(blob)});}catch(e){}}
      hist.push({role:m.role,content:img?
        [{type:"text",text:m.content},{type:"image_url",image_url:{url:img}}]:m.content});}
    const out=await streamChat(backend,model,
      [{role:"system",content:$("sys").value},...hist],null,o=>{
        asst.content=o.content;asst.thinking=o.reasoning||undefined;
        if(bodyEl){if(o.reasoning)liveThink(bodyEl,o.reasoning);
          liveContent(bodyEl,o.content?md(o.content):'<span class="working">working</span>');}
        maybeScroll();
      });
    asst.content=out.content||"(no answer)";
    if(out.reasoning)asst.thinking=out.reasoning;
    asst.meta=recordUsage(out.usage,out.timings,model,(performance.now()-t0)/1000)||model;
  }catch(e){
    if(e.name==="AbortError"||stopRequested){asst.content=(asst.content&&asst.content!=="working"?asst.content+"\n\n":"")+"⏹ stopped";asst.meta="stopped"}
    else{asst.meta="error: "+e.name;if(!asst.content||asst.content==="working")asst.content="⚠ "+e.message}
  }
  save();render();
  const m2=stopRequested?"":$("model2").value;
  if(m2&&m2!==$("model").value){
    const [b2,mod2]=m2.split("|");
    const a2={role:"assistant",content:"",meta:"compare · "+mod2,ts:Date.now()};
    c.msgs.push(a2);render();
    const el2=[...document.querySelectorAll(".msg .body")].at(-1);const t2=performance.now();
    try{
      const out2=await streamChat(b2,mod2,[{role:"system",content:$("sys").value},
        ...c.msgs.slice(0,-2).map(m=>({role:m.role,content:m.content}))],null,o=>{
          a2.content=o.content;if(el2)el2.innerHTML=md(o.content);
        });
      a2.content=out2.content||"(no answer)";
      a2.meta="compare · "+(recordUsage(out2.usage,out2.timings,mod2,(performance.now()-t2)/1000)||mod2);
    }catch(e){a2.content="⚠ "+e.message}
    save();render();
  }
  const wasStopped=stopRequested;endGeneration();save();render();
  if(!wasStopped)autoTitle(c,backend,model);
}
async function autoTitle(c,backend,model){
  if(c.msgs.length!==2||c.titled||generating)return;c.titled=true;
  try{
    const out=await streamChat(backend,model,[{role:"user",content:
      "Give a 3-6 word title for this conversation, title only, no quotes:\n"+
      c.msgs.map(m=>m.role+": "+String(m.content||"").slice(0,300)).join("\n")}],null,null);
    let t=out.content.trim();
    try{const j=JSON.parse(t);if(j&&j.title)t=String(j.title)}catch(e){
      const m=t.match(/"title"\s*:\s*"([^"]+)"/);if(m)t=m[1];}
    t=t.split("\n")[0].replace(/^["']|["']$/g,"").slice(0,60);
    if(t){c.title=t;save();render()}
  }catch(e){}finally{endGeneration()}
}

/* Mode, Plan-then-Execute, Web Search sync */
function applyMode(){
  document.body.classList.remove("mode-chat","mode-code","mode-create");
  document.body.classList.add("mode-"+preset);
  document.querySelectorAll(".preset").forEach(x=>x.classList.toggle("on",x.dataset.p===preset));
  const mi=MODEINFO[preset];
  $("sb-mode").textContent=preset+(planMode?" · plan":"")+(webMode?" · web":"");
  $("input").placeholder=mi.ph;
  $("planbtn").classList.toggle("on",planMode);
  $("planbanner").classList.toggle("open",planMode);
  $("webbtn").classList.toggle("on",webMode);
}
$("planbtn").onclick=()=>{
  planMode=!planMode;
  if(planMode)$("agent").checked=true;
  applyMode();saveSettings();showUsage(null);
};
$("execplanbtn").onclick=()=>{
  planMode=false;
  $("agent").checked=true;
  applyMode();saveSettings();
  const c=cur();
  if(c&&c.msgs.length&&!generating){
    $("input").value="Execute the plan above step by step using tools. Ask for approval before modifying files or running commands.";
    send(false);
  }else $("input").focus();
};
$("webbtn").onclick=()=>{
  webMode=!webMode;
  applyMode();saveSettings();showUsage(null);
};
$("agent").addEventListener("change",()=>{
  if(!$("agent").checked&&planMode){
    planMode=false;
    $("planbtn").classList.remove("on");
  }
  applyMode();saveSettings();showUsage(null);
});
document.querySelectorAll(".preset").forEach(b=>b.onclick=()=>{
  preset=b.dataset.p;$("sys").value=PRESETS[preset];
  $("temp").value=(+MODEINFO[preset].temp).toFixed(2);applyMode();saveSettings();showUsage(null);
});
$("sysbtn").onclick=()=>{const r=$("sysrow");r.style.display=r.style.display==="block"?"none":"block"};
$("export").onclick=()=>{
  const c=cur();if(!c)return;
  const mdText="# "+c.title+"\n\n"+c.msgs.map(m=>"**"+m.role+"**\n\n"+m.content).join("\n\n---\n\n");
  const url=URL.createObjectURL(new Blob([mdText],{type:"text/markdown"}));
  const a=document.createElement("a");a.href=url;a.download=c.title.replace(/[^\w-]+/g,"-")+".md";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
};

/* Attachments */
let pendingImage=null;let pendingImageHash=null;
function setImage(dataUrl){
  if(dataUrl){
    // S07-06 vision gate: local text models cannot see images
    const backend=($("model").value||"").split("|")[0];
    if(backend&&backend!=="litellm")
      uiAlert("⚠ Current model is local text-only and cannot see images. Switch to a LiteLLM vision model (e.g. Gemini) for image turns.");
    // S07-05 downscale to 1280px WebP (strips EXIF)
    const img=new Image();
    img.onload=()=>{
      const scale=Math.min(1,1280/Math.max(img.width,img.height));
      if(scale>=1&&dataUrl.length<1500000)return;
      const cv=document.createElement("canvas");
      cv.width=Math.round(img.width*scale);cv.height=Math.round(img.height*scale);
      cv.getContext("2d").drawImage(img,0,0,cv.width,cv.height);
      pendingImage=cv.toDataURL("image/webp",0.85);
      $("imgchip").innerHTML='<img src="'+esc(pendingImage)+'" style="height:32px;border-radius:6px;vertical-align:middle"> <button class="ghost" data-action="clear-image" title="Remove image">×</button>';
    };
    img.src=dataUrl;
  }
  pendingImage=dataUrl;if(!dataUrl)pendingImageHash=null;
  if(dataUrl)fetch("/api/attach",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({data:dataUrl,mime:(dataUrl.match(/^data:([^;]+)/)||[])[1]||"image/webp"})})
    .then(r=>r.json()).then(j=>{if(j.hash)pendingImageHash=j.hash;
      if(j.deduped)note("Attachment already stored (deduped by hash).")}).catch(()=>{});
  $("imgchip").innerHTML=dataUrl?'<img src="'+esc(dataUrl)+'" style="height:32px;border-radius:6px;vertical-align:middle"> <button class="ghost" data-action="clear-image" title="Remove image">×</button>':"";
}
$("attach").onclick=()=>$("file").click();
$("file").onchange=async e=>{
  const f=e.target.files?.[0];e.target.value="";if(!f)return;
  if(f.type.startsWith("image/")){const r=new FileReader();r.onload=()=>setImage(r.result);r.readAsDataURL(f);return}
  const t=await f.text();
  $("input").value+=($("input").value?"\n":"")+"File: "+f.name+"\n```\n"+t.slice(0,60000)+(t.length>60000?"\n[truncated at 60000 chars]":"")+"\n```\n";
  $("input").dispatchEvent(new Event("input"));
};
document.addEventListener("paste",e=>{
  for(const item of e.clipboardData?.items||[]){
    if(item.type.startsWith("image/")){const f=item.getAsFile();const r=new FileReader();r.onload=()=>setImage(r.result);r.readAsDataURL(f)}
  }
});

/* Inline @file, /cmd, /skill: autocomplete popup */
const SLASH_CMDS=[
  {label:"/help",desc:"Show commands & shortcuts"},
  {label:"/new",desc:"Start a new chat"},
  {label:"/clear",desc:"Clear current chat"},
  {label:"/compact",desc:"Summarize older messages"},
  {label:"/chat",desc:"Switch to Chat mode"},
  {label:"/code",desc:"Switch to Code mode"},
  {label:"/create",desc:"Switch to Create mode"},
  {label:"/plan",desc:"Toggle Plan mode"},
  {label:"/agent",desc:"Toggle Agent tools"},
  {label:"/web",desc:"Toggle Web search (SearXNG)"},
  {label:"/model ",desc:"Switch model by partial name"},
  {label:"/workspace ",desc:"Set active workspace folder"},
  {label:"/folder",desc:"Create sidebar folder/project"},
  {label:"/undo",desc:"Remove last exchange"}
];
let acItems=[],acSel=0,acToken=null,wsFileCache={path:"",ts:0,entries:[]};
function hideAc(){$("acpop").classList.remove("open");acItems=[];acToken=null}
function renderAc(){
  if(!acItems.length)return hideAc();
  acSel=Math.min(acSel,acItems.length-1);
  $("acpop").innerHTML=acItems.map((it,i)=>
    '<div class="acitem'+(i===acSel?" sel":"")+'" data-ac="'+i+'"><span>'+esc(it.label)+'</span><span class="acdesc">'+esc(it.desc||"")+'</span></div>'
  ).join("");
  $("acpop").classList.add("open");
  $("acpop").querySelectorAll(".acitem").forEach(el=>el.onmousedown=e=>{
    e.preventDefault();applyAc(acItems[+el.dataset.ac]);
  });
}
function applyAc(item){
  if(!item||!acToken)return;
  const inp=$("input");
  const before=inp.value.slice(0,acToken.start);
  const after=inp.value.slice(acToken.end);
  inp.value=before+item.insert+after;
  const pos=(before+item.insert).length;
  inp.setSelectionRange(pos,pos);
  hideAc();inp.focus();inp.dispatchEvent(new Event("input"));
}
async function updateAc(){
  const inp=$("input");
  const pos=inp.selectionStart;
  const before=inp.value.slice(0,pos);
  const m=before.match(/(^|\s)(@[\w./~-]*|\/skill:[\w-]*|\/[\w-]*)$/);
  if(!m)return hideAc();
  const tok=m[2];
  acToken={start:pos-tok.length,end:pos,tok};
  acSel=0;
  if(tok.startsWith("/skill:")){
    const q=tok.slice(7).toLowerCase();
    const plugs=pluginCache||await loadPlugins(false);
    acItems=(plugs.skills||[]).filter(s=>s.name.toLowerCase().includes(q)).map(s=>({
      label:"/skill:"+s.name,desc:s.preview||"",insert:"/skill:"+s.name+" "
    }));
    return renderAc();
  }
  if(tok.startsWith("/")){
    const q=tok.toLowerCase();
    acItems=SLASH_CMDS.filter(c=>c.label.toLowerCase().startsWith(q)).map(c=>({
      label:c.label,desc:c.desc,insert:c.label
    }));
    return renderAc();
  }
  if(tok.startsWith("@")){
    const q=tok.slice(1).toLowerCase();
    const ws=activeWorkspace();
    if(wsFileCache.path!==ws||Date.now()-wsFileCache.ts>10000){
      try{
        const j=await (await fetch("/api/files?path="+encodeURIComponent(ws))).json();
        wsFileCache={path:ws,ts:Date.now(),entries:j.entries||[]};
      }catch(e){wsFileCache={path:ws,ts:Date.now(),entries:[]}}
    }
    acItems=wsFileCache.entries
      .filter(e=>e.name.toLowerCase().includes(q))
      .slice(0,12)
      .map(e=>({
        label:(e.dir?"▸ ":"")+e.name,
        desc:e.dir?"folder":Math.round((e.size||0)/1024)+"K",
        insert:"@"+e.name+(e.dir?"/":" ")
      }));
    return renderAc();
  }
  hideAc();
}

$("send").onclick=()=>{if(generating){stopRequested=true;if(aborter)aborter.abort();$("send").textContent="stopping…"}else send(false)};
$("input").addEventListener("keydown",e=>{
  if($("acpop").classList.contains("open")&&acItems.length){
    if(e.key==="ArrowDown"){e.preventDefault();acSel=(acSel+1)%acItems.length;return renderAc()}
    if(e.key==="ArrowUp"){e.preventDefault();acSel=(acSel-1+acItems.length)%acItems.length;return renderAc()}
    if(e.key==="Tab"||(e.key==="Enter"&&!e.shiftKey)){e.preventDefault();return applyAc(acItems[acSel])}
    if(e.key==="Escape"){e.preventDefault();return hideAc()}
  }
  if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();if(!aborter)send(false)}
});
$("input").addEventListener("input",e=>{
  e.target.style.height="auto";
  e.target.style.height=Math.min(e.target.scrollHeight,180)+"px";
  const t=e.target.value;$("tokest").textContent=t?("~"+Math.ceil(t.length/4)+" tok"):"";
  updateAc();
});
$("input").addEventListener("blur",()=>setTimeout(hideAc,150));
$("new").onclick=()=>newChat();

/* Workspace selector & File Panel */
function setWorkspace(p){
  const c=cur();
  const clean=String(p||"~").trim()||"~";
  if(c)c.workspace=clean;
  filePath=clean;
  wsFileCache={path:"",ts:0,entries:[]};
  updateStatusBar();save();
}
$("wsbtn").onclick=async()=>{
  const p=await uiPrompt("Active workspace folder (under ~):",activeWorkspace());
  if(p!==null&&p.trim()){
    setWorkspace(p.trim());
    if($("filepanel").classList.contains("open"))loadFiles(activeWorkspace());
  }
};
async function loadFiles(path){
  filePath=path||activeWorkspace();
  const r=await fetch("/api/files?path="+encodeURIComponent(filePath));
  const j=await r.json();
  if(j.error){$("filelist").innerHTML='<div style="padding:10px;color:#f87171">'+esc(j.error)+"</div>";return}
  filePath=j.path;
  $("filepath").textContent=j.path;
  $("filelist").innerHTML=(j.entries||[]).map(e=>'<div class="f" data-name="'+esc(e.name)+'" data-dir="'+e.dir+'"><span>'+(e.dir?"▸ ":"")+esc(e.name)+'</span><span style="color:#777;font-size:11px">'+(e.dir?"":Math.round(e.size/1024)+"K")+"</span></div>").join("");
  [...$("filelist").children].forEach(el=>el.onclick=async()=>{
    const full=j.path+"/"+el.dataset.name;
    if(el.dataset.dir==="true")return loadFiles(full);
    const rr=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"read_file",args:{path:full},approved:false})});
    const content=(await rr.json()).result;
    openCanvas(el.dataset.name,content,full);
  });
}
$("filesbtn")?.addEventListener("click",()=>{if(window.innerWidth<1600)$("canvas")?.classList.remove("open");$("filepanel").classList.toggle("open");loadFiles(activeWorkspace())});
$("fileclose")?.addEventListener("click",()=>$("filepanel").classList.remove("open"));
$("fileup")?.addEventListener("click",()=>loadFiles(filePath.replace(/\/[^\/]+$/,"")||"~"));
$("filesetws")?.addEventListener("click",()=>{setWorkspace(filePath);uiAlert("Workspace set to "+filePath)});

/* Docked Split-Pane Canvas with Preview / Source toggle, Copy, Download, Attach */
let canvasVersions={};
let canvasState={title:"",content:"",path:"",mode:"preview",isHtml:false};
function renderCanvasBody(){
  $("canvastitle").textContent=canvasState.title+(canvasState.ver?" · v"+canvasState.ver+"/"+(canvasVersions[canvasState.title]||[]).length:"");
  $("cvprevbtn").style.display=canvasState.isHtml?"inline-flex":"none";
  $("cvsrcbtn").style.display=canvasState.isHtml?"inline-flex":"none";
  $("cvprevbtn").classList.toggle("on",canvasState.mode==="preview");
  $("cvsrcbtn").classList.toggle("on",canvasState.mode==="source");
  if(canvasState.isHtml&&canvasState.mode==="preview"){
    $("canvasbody").innerHTML='<iframe sandbox="allow-scripts"></iframe>';
    $("canvasbody").querySelector("iframe").srcdoc=String(canvasState.content);
  }else if(canvasState.mode==="diff"){
    $("canvasbody").innerHTML="<pre><code>"+String(canvasState.content).slice(0,120000).split("\n").map(l=>
      l.startsWith("+")&&!l.startsWith("+++")?'<span class="diff-add">'+esc(l)+"</span>"
      :l.startsWith("-")&&!l.startsWith("---")?'<span class="diff-del">'+esc(l)+"</span>"
      :l.startsWith("@@")?'<span style="color:#06b6d4">'+esc(l)+"</span>":esc(l)).join("\n")+"</code></pre>";
  }else{
    {const raw=String(canvasState.content).slice(0,120000);
    const re=/(#[^\n]*|\/\/[^\n]*)|("[^"\n]*"|'[^'\n]*')|\b(def|class|return|import|from|if|else|elif|for|while|function|const|let|var|async|await|echo|then|fi|do|done|try|except|finally)\b|\b(\d+(?:\.\d+)?)\b/g;
    let last=0,code="";
    for(const m of raw.matchAll(re)){code+=esc(raw.slice(last,m.index));
      code+='<span class="'+(m[1]?"com":m[2]?"str":m[3]?"kw":"num")+'">'+esc(m[0])+"</span>";
      last=m.index+m[0].length}
    code+=esc(raw.slice(last));
    $("canvasbody").innerHTML="<pre><code>"+code+"</code></pre>"}
  }
}
function openCanvas(title,content,path){if(window.innerWidth<1600)$("filepanel")?.classList.remove("open");
  const str=String(content||"");
  const isHtml=/\.(html?|svg)$/i.test(title)||/^\s*(<!doctype html|<html|<svg)/i.test(str);
  const prev=canvasVersions[title]||[];
  if(!prev.length||prev[prev.length-1]!==str)prev.push(str);
  canvasVersions[title]=prev.slice(-10);
  canvasState={title,content:str,path:path||"",mode:isHtml?"preview":"source",isHtml,ver:canvasVersions[title].length};
  renderCanvasBody();
  $("canvas").classList.add("open");
}
function openCodeCanvas(btn,lang){
  const code=btn.closest("pre").querySelector("code")?.textContent||"";
  const ext=lang||"txt";
  openCanvas("artifact."+ext,code,"");
}
$("cvprevbtn").onclick=()=>{canvasState.mode="preview";renderCanvasBody()};
$("cvsrcbtn").onclick=()=>{canvasState.mode="source";renderCanvasBody()};
$("cvcopy").onclick=()=>{navigator.clipboard.writeText(canvasState.content);$("cvcopy").textContent="Copied";setTimeout(()=>$("cvcopy").textContent="Copy",1200)};
$("cvdl").onclick=()=>{
  const url=URL.createObjectURL(new Blob([canvasState.content],{type:canvasState.isHtml?"text/html":"text/plain"}));
  const a=document.createElement("a");a.href=url;a.download=canvasState.title||"artifact.txt";a.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
};
$("cvattach").onclick=()=>{
  $("input").value+=($("input").value?"\n":"")+"@"+(canvasState.path||canvasState.title)+" ";
  $("input").focus();
};
$("cvclose").onclick=()=>$("canvas").classList.remove("open");
async function openGitDiffCanvas(path){
  const p=path||activeWorkspace()||"~";
  try{
    const j=await (await fetch("/api/gitdiff?path="+encodeURIComponent(p))).json();
    if(j.error)throw new Error(j.error);
    const content=(j.stat?"# stat\n"+j.stat+"\n":"")+(j.status?"# status\n"+j.status+"\n":"")+(j.diff||"(clean working tree)");
    openCanvas("git diff · "+p,content,p);
    canvasState.mode="diff";renderCanvasBody();
  }catch(e){uiAlert("Git diff failed: "+e.message)}
}
const _cvdiff=$("cvdiff");if(_cvdiff)_cvdiff.onclick=()=>openGitDiffCanvas();

/* Preview inline HTML/SVG */
function previewHtml(btn){
  const code=btn.closest("pre").querySelector("code").textContent;
  openCanvas("preview.html",code,"");
}

/* Voice (Speaches STT + TTS with clear offline error) */
let _ttsStop=false;
async function speakMsg(i){
  const m=cur()?.msgs[i];if(!m)return;
  if(window._ttsPlaying){_ttsStop=true;window._ttsAudio?.pause();speechSynthesis?.cancel();return}
  // S07-11 skip code/tables/links; S07-01 sentence-chunked queue
  const text=String(m.content||"")
    .replace(/```[\s\S]*?```/g," code block skipped. ")
    .replace(/\|[^\n]*\|/g," ")
    .replace(/https?:\/\/\S+/g," link ")
    .replace(/[#>*`_]/g,"").slice(0,6000);
  const chunks=text.match(/[^.!?\n]+[.!?]?/g)?.map(x=>x.trim()).filter(x=>x.length>2)||[text];
  const grouped=[];let buf="";
  for(const ch of chunks){if((buf+" "+ch).length>300){grouped.push(buf);buf=ch}else buf=(buf+" "+ch).trim()}
  if(buf)grouped.push(buf);
  _ttsStop=false;window._ttsPlaying=true;
  try{
    for(const chunk of grouped){
      if(_ttsStop)break;
      const r=await fetch("/api/tts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:chunk})});
      if(!r.ok)throw new Error("Speaches TTS offline");
      const url=URL.createObjectURL(await r.blob());
      await new Promise(res=>{
        const audio=new Audio(url);window._ttsAudio=audio;
        audio.onended=audio.onerror=()=>{URL.revokeObjectURL(url);res()};
        audio.play().catch(res);
      });
    }
  }catch(e){
    if("speechSynthesis" in window&&!_ttsStop){speechSynthesis.cancel();speechSynthesis.speak(new SpeechSynthesisUtterance(text.slice(0,2000)))}
    else if(!_ttsStop)uiAlert("TTS unavailable: "+e.message);
  }finally{window._ttsPlaying=false}
}
function starMsg(i){const m=cur()?.msgs[i];if(m){m.star=!m.star;save();render()}}
function branchMsg(i){
  const c=cur();if(!c)return;
  const n={id:Date.now()+"-"+Math.random().toString(36).slice(2,5),title:c.title+" (fork)",
    msgs:deepClone(c.msgs.slice(0,i+1)),folderId:c.folderId,workspace:c.workspace,settings:deepClone(c.settings||{})};
  chats.unshift(n);curId=n.id;save();render();
}

let recorder=null,pttDownAt=0,pttHeld=false,pttToggle=false;
async function startRecording(){
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:true});
    recorder=new MediaRecorder(stream);const chunks=[];
    recorder.ondataavailable=e=>chunks.push(e.data);
    recorder.onstop=async()=>{
      stream.getTracks().forEach(t=>t.stop());recorder=null;pttToggle=false;$("mic").textContent="🎤";
      $("input").placeholder="transcribing…";
      try{
        const blob=new Blob(chunks,{type:"audio/webm"});
        const r=await fetch("/api/stt",{method:"POST",body:blob});
        const j=await r.json();
        if(!r.ok)throw new Error(j.error||("STT HTTP "+r.status));
        $("input").value+=(j.text||"");
        $("input").dispatchEvent(new Event("input"));
      }catch(err){
        uiAlert("Voice transcription failed (check Speaches on :8000): "+err.message);
      }finally{applyMode();$("input").focus()}
    };
    recorder.start();$("mic").textContent="⏹";
    // VAD silence cutoff: auto-stop after 1.8s quiet following speech
    try{
      const ac=new AudioContext(),src=ac.createMediaStreamSource(stream),an=ac.createAnalyser();
      an.fftSize=512;src.connect(an);
      const buf=new Uint8Array(an.fftSize);let spoke=false,quietSince=0;
      const tick=()=>{
        if(!recorder){ac.close().catch(()=>{});return}
        an.getByteTimeDomainData(buf);
        let sum=0;for(const v of buf)sum+=(v-128)*(v-128);
        const rms=Math.sqrt(sum/buf.length);
        if(rms>6){spoke=true;quietSince=0}
        else if(spoke&&!quietSince)quietSince=Date.now();
        else if(spoke&&quietSince&&Date.now()-quietSince>1800){recorder.stop();return}
        requestAnimationFrame(tick);
      };tick();
    }catch(e){}
    return;
  }catch(e){}
  const SR=window.SpeechRecognition||window.webkitSpeechRecognition;
  if(!SR)return uiAlert("Voice input is not supported in this browser.");
  const r=new SR();r.interimResults=true;$("mic").textContent="🔴";
  r.onresult=e=>{let t="";for(const res of e.results)t+=res[0].transcript;$("input").value=t;$("input").dispatchEvent(new Event("input"))};
  r.onend=()=>$("mic").textContent="🎤";r.onerror=()=>$("mic").textContent="🎤";
  r.start();
}
// Push-to-talk: hold mic to record, release to transcribe.
// Quick click toggles (record until next click). Silence auto-stops.
$("mic").title="Voice: hold to talk, or click to toggle (silence auto-stops)";
$("mic").addEventListener("pointerdown",e=>{pttDownAt=Date.now();pttHeld=false;
  if(!recorder)startRecording();});
$("mic").addEventListener("pointerup",()=>{
  if(Date.now()-pttDownAt>350){pttHeld=true;if(recorder)recorder.stop()}
});
$("mic").onclick=()=>{
  if(pttHeld){pttHeld=false;return}
  if(pttToggle){pttToggle=false;if(recorder)recorder.stop();return}
  if(recorder)pttToggle=true; // quick click: keep recording until next click
};

/* System, Todos, Export/Import */
async function loadSystem(){
  try{
    const j=await (await fetch("/api/system")).json();
    lastSysInfo=j;
    let h="";
    if(j.vram_total_gb){
      window._vramHist=window._vramHist||[];
      window._vramHist.push(j.vram_used_gb);
      if(window._vramHist.length>40)window._vramHist.shift();
      const pts=window._vramHist.map((v,i)=>Math.round(i/(Math.max(1,window._vramHist.length-1))*150)+","+Math.round(24-(v/j.vram_total_gb)*22)).join(" ");
      h+="VRAM "+j.vram_used_gb+" / "+j.vram_total_gb+' GB<div class="meter"><div style="width:'+Math.min(100,Math.round(j.vram_used_gb/j.vram_total_gb*100))+'%"></div></div>'+
        '<svg width="150" height="26" style="display:block;margin:2px 0"><polyline points="'+pts+'" fill="none" stroke="#22c55e" stroke-width="1.5"/></svg>';
    }
    if(j.ram_total_gb)h+="RAM "+j.ram_used_gb+" / "+j.ram_total_gb+' GB<div class="meter"><div style="width:'+Math.min(100,Math.round(j.ram_used_gb/j.ram_total_gb*100))+'%"></div></div>';
    h+=(j.loaded||[]).map(m=>"loaded: "+esc(m.name)+" · "+m.vram_gb+" GB"+(m.ctx?" · ctx "+m.ctx:"")+
      ' <button class="ghost" data-action="unload-model" data-model="'+esc(m.name)+'" style="padding:1px 6px;font-size:11px">unload</button>').join("<br>")||"no Ollama model loaded";
    h+='<div style="margin-top:8px"><b style="color:#ddd">Ollama models</b><br>'+
      (j.ollama_models||[]).map(m=>esc(m.name)+" · "+m.gb+' GB <button class="ghost" data-action="del-model" data-model="'+esc(m.name)+'" style="padding:0 5px;font-size:11px">delete</button>').join("<br>")+
      '<br><button class="ghost" data-action="pull-model" style="margin-top:6px">Pull model…</button></div>';
    $("syslist").innerHTML=h;
    updateVramBadge();
    try{
      const gi=await (await fetch("/api/gitinfo?path="+encodeURIComponent(activeWorkspace()))).json();
      $("sb-git").textContent=gi.branch?("⎇ "+gi.branch+(gi.dirty?" · "+gi.dirty+" dirty":"")):"";
    }catch(e){}
  }catch(e){$("syslist").textContent="unavailable"}
}
async function loadTodos(){
  try{
    const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"todo",args:{action:"list"},approved:false})});
    const t=(await r.json()).result;
    const panel=$("todopanel");
    if(t&&t!=="(no todos)"){panel.style.display="block";panel.innerHTML="<b>Todos</b><br>"+esc(t).replace(/\n/g,"<br>")}
    else panel.style.display="none";
  }catch(e){}
}
async function pullModel(){
  const name=await uiPrompt("Ollama model to pull (e.g. qwen3:4b):");if(!name)return;
  const sizeMatch=name.match(/(\d+(?:\.\d+)?)b/i);
  const estGb=sizeMatch?parseFloat(sizeMatch[1])*0.62:0;
  const vramWarn=estGb>7.45?"\n\n⚠ ~"+estGb.toFixed(1)+" GB at Q4 — exceeds the RX 480 usable ~7.45 GiB. It will spill to RAM/GTT and crawl.":"";
  if(!await uiConfirm("Pull "+name+"? This downloads it to Bazzite."+vramWarn))return;
  uiAlert("Pulling "+name+" — this can take a while.");
  const r=await fetch("/api/model",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"pull",name,approved:true})});
  const j=await r.json();uiAlert(j.ok?"Pulled "+name:"Pull failed: "+(j.error||""));
  loadSystem();loadBackends();
}
async function delModel(name){
  if(!await uiConfirm("Delete Ollama model "+name+" from disk?"))return;
  const r=await fetch("/api/model",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"delete",name,approved:true})});
  const j=await r.json();if(!j.ok)uiAlert("Delete failed: "+(j.error||""));
  loadSystem();loadBackends();
}
async function unloadModel(name){
  if(!await uiConfirm("Unload "+name+" from VRAM?"))return;
  await fetch("/api/unload",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({model:name})});
  setTimeout(loadSystem,1500);
}
function drawHist(){
  const cv=$("hist");if(!cv)return;const ctx=cv.getContext("2d");
  const hist=lsGet("lac_hist",[]).slice(-30);
  ctx.clearRect(0,0,160,30);if(!hist.length)return;
  const max=Math.max(...hist.map(h=>(h.in||0)+(h.out||0)),1),w=160/30;
  hist.forEach((h,i)=>{const ih=(h.in||0)/max*28,oh=(h.out||0)/max*28;
    ctx.fillStyle="#22c55e";ctx.fillRect(i*w,30-ih-oh,Math.max(1,w-1),ih);
    ctx.fillStyle="#eab308";ctx.fillRect(i*w,30-oh,Math.max(1,w-1),oh);});
}
$("compact").onclick=async()=>{
  const c=cur();if(!c||c.msgs.length<8)return uiAlert("Nothing to compact yet (need 8+ messages).");
  if(!$("model").value)return uiAlert("No backend is up.");
  const [backend,model]=$("model").value.split("|");
  const old=c.msgs.slice(0,-6),keep=c.msgs.slice(-6);
  $("compact").textContent="Compacting…";
  try{
    const out=await streamChat(backend,model,[{role:"user",content:
      "Summarize this conversation compactly, preserving facts, decisions, code, and open tasks:\n\n"+
      old.map(m=>m.role+": "+m.content).join("\n\n").slice(0,40000)}],null,null);
    const audit={ts:Date.now(),msgs_before:c.msgs.length,msgs_compacted:old.length,
      chars_before:old.reduce((n,m)=>n+String(m.content||"").length,0),
      summary_chars:out.content.length,model};
    const audits=lsGet("lac_compact_audit",[]);audits.push(audit);lsSet("lac_compact_audit",audits.slice(-50));
    c.msgs=[{role:"user",content:"[Compacted summary of earlier conversation]\n"+out.content,ts:Date.now()},...keep];
    save();render();showUsage(null);
  }catch(e){uiAlert("Compact failed: "+e.message)}
  $("compact").textContent="Compact";endGeneration();
};
$("help").onclick=()=>{
  const ov=document.createElement("div");ov.className="modalov";ov.id="helpov";
  ov.innerHTML='<div class="modal" role="dialog" aria-label="Help"><div class="modalhead"><b>Help</b><button class="ghost" id="helpclose" aria-label="Close help"><svg class="ico"><use href="#i-x"/></svg></button></div>'+
  '<div class="helpgrid">'+
  [["Enter","send"],["Shift+Enter","newline"],["Esc","stop / close"],["Ctrl+K","new chat"],["Ctrl+P","palette"],["Ctrl+Shift+F","search chats"],["!command","shell"],["@path","attach file"],["/skill:name","skill"],["/new /clear /compact","slash commands"]].map(r=>'<span><kbd>'+r[0]+'</kbd></span><span>'+r[1]+'</span>').join("")+
  '</div></div>';
  document.body.appendChild(ov);
  const close=()=>{ov.remove();document.removeEventListener("keydown",onKey)};
  const onKey=e=>{if(e.key==="Escape")close()};
  document.addEventListener("keydown",onKey);
  ov.addEventListener("click",e=>{if(e.target===ov)close()});
  ov.querySelector("#helpclose").onclick=close;
};
$("expall").onclick=async()=>{
  const btn=$("expall");
  if(btn._u)URL.revokeObjectURL(btn._u);
  const chatsJson=JSON.stringify(chats);
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(chatsJson));
  const checksum=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");
  const manifest={version:2,exported_at:new Date().toISOString(),chats,folders,
    macros:lsGet("lac_macros",{}),checksum};
  const url=URL.createObjectURL(new Blob([JSON.stringify(manifest,null,2)],{type:"application/json"}));
  btn._u=url;
  const a=document.createElement("a");a.href=url;a.download="local-ai-chats.json";a.click();
};
$("impall").onclick=()=>$("impfile").click();
$("impfile").onchange=async e=>{
  const f=e.target.files?.[0];e.target.value="";if(!f)return;
  try{
    let parsed=JSON.parse(await f.text());
    let data=parsed;
    if(parsed&&parsed.version===2){
      data=parsed.chats;
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(data)));
      const checksum=[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,"0")).join("");
      if(parsed.checksum&&checksum!==parsed.checksum)
        throw new Error("checksum mismatch — file corrupted or edited");
      if(Array.isArray(parsed.folders))
        folders=[...parsed.folders.filter(f=>!folders.some(x=>x.id===f.id)),...folders];
      if(parsed.macros)lsSet("lac_macros",{...parsed.macros,...lsGet("lac_macros",{})});
    }
    if(!Array.isArray(data)||!data.length)throw new Error("no chats in file");
    data=data.filter(c=>c&&c.id&&Array.isArray(c.msgs)&&!chats.some(x=>x.id===c.id));
    chats=[...data,...chats];save();render();uiAlert("Imported "+data.length+" chats.");
  }catch(err){uiAlert("Import failed: "+err.message)}
};
$("gear").onclick=()=>{const o=$("settings").classList.toggle("open");$("gear").classList.toggle("on",o)};
let fontPx=Math.round(clampNum(lsGet("lac_font",15),12,20,15));
const applyFont=()=>{document.documentElement.style.setProperty("--msg-font",fontPx+"px");lsSet("lac_font",fontPx)};
applyFont();
$("fontup").onclick=()=>{fontPx=Math.min(20,fontPx+1);applyFont()};
$("fontdown").onclick=()=>{fontPx=Math.max(12,fontPx-1);applyFont()};

document.addEventListener("dragover",e=>e.preventDefault());
document.addEventListener("drop",async e=>{
  e.preventDefault();
  for(const f of e.dataTransfer.files||[]){
    if(f.type.startsWith("image/")){const r=new FileReader();r.onload=()=>setImage(r.result);r.readAsDataURL(f);continue}
    const t=await f.text();
    $("input").value+=($("input").value?"\n":"")+"File: "+f.name+"\n```\n"+t.slice(0,60000)+(t.length>60000?"\n[truncated at 60000 chars]":"")+"\n```\n";
  }
  $("input").dispatchEvent(new Event("input"));
});
["model","think","temp","maxtok"].forEach(id=>$(id)?.addEventListener("change",()=>{saveSettings();showUsage(null)}));
$("search").addEventListener("input",renderSidebar);
$("menubtn").onclick=()=>{const o=$("side").classList.toggle("open");$("scrim").classList.toggle("open",o)};
$("scrim").onclick=()=>{$("side").classList.remove("open");$("scrim").classList.remove("open")};
let _touchX=null;
document.addEventListener("touchstart",e=>{_touchX=e.touches[0].clientX},{passive:true});
document.addEventListener("touchend",e=>{
  if(_touchX==null)return;const dx=e.changedTouches[0].clientX-_touchX;_touchX=null;
  if(dx>70&&e.changedTouches[0].clientX<140){$("side").classList.add("open");$("scrim").classList.add("open");
    $("search")?.focus()}
  if(dx<-70&&$("side").classList.contains("open")){$("side").classList.remove("open");$("scrim").classList.remove("open")}
},{passive:true});
document.addEventListener("keydown",e=>{
  if(e.key!=="Tab"||!$("side").classList.contains("open"))return;
  const els=[...$("side").querySelectorAll("button,input,select,[tabindex]")].filter(x=>x.offsetParent);
  if(!els.length)return;
  const first=els[0],last=els[els.length-1];
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}
});
$("sidebackdrop").onclick=()=>$("side").classList.remove("open");
document.addEventListener("keydown",e=>{
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="k"){e.preventDefault();newChat()}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="p"){e.preventDefault();openPalette()}
  if(e.key==="Escape"&&generating){stopRequested=true;if(aborter)aborter.abort()}
});

/* Command palette */
const PALETTE=[
  ["+ New chat","Ctrl+K",()=>newChat()],
  ["New folder / project","",()=>$("newfolder").click()],
  ["Set workspace folder","",()=>$("wsbtn").click()],
  ["Browse files","",()=>$("filesbtn")?.click()],
  ["Chat mode","",()=>{preset="chat";$("sys").value=PRESETS.chat;$("temp").value="0.7";applyMode();saveSettings()}],
  ["Code mode","",()=>{preset="code";$("sys").value=PRESETS.code;$("temp").value="0.2";applyMode();saveSettings()}],
  ["Create mode","",()=>{preset="create";$("sys").value=PRESETS.create;$("temp").value="0.9";applyMode();saveSettings()}],
  ["Toggle plan mode","",()=>$("planbtn").click()],
  ["Toggle web search","",()=>$("webbtn").click()],
  ["Toggle agent tools","",()=>{$("agent").click()}],
  ["Tools & skills","",()=>$("pluginsbtn").click()],
  ["Compact context","",()=>$("compact").click()],
  ["Export chat (.md)","",()=>$("export").click()],
  ["Settings","",()=>$("gear").click()],
  ["Toggle compact density","",()=>document.body.classList.toggle("compact")],
  ["Clear session approvals","",()=>{sessionAllows.clear();saveSessionAllows();uiAlert("Session approvals cleared.")}],
  ["Remove empty/test chats","",async()=>{
    const targets=chats.filter(c=>c.msgs.length<=2||/test/i.test(c.title));
    if(!targets.length)return uiAlert("No empty/test chats found.");
    if(!await uiConfirm("Remove "+targets.length+" empty or 'test' chats?\n\n"+targets.slice(0,8).map(c=>"• "+c.title).join("\n")))return;
    const before=chats.length;
    targets.forEach(c=>deleteChatRemote(c.id));
    chats=chats.filter(c=>c.msgs.length>2&&!/test/i.test(c.title));
    if(!chats.some(c=>c.id===curId))curId=chats[0]?.id||null;
    save();render();uiAlert("Removed "+(before-chats.length)+" chats.");
  }]
];
let palSel=0;
function renderPalette(){
  const q=$("palinput").value.toLowerCase();
  const items=PALETTE.filter(x=>x[0].toLowerCase().includes(q));
  palSel=Math.min(palSel,Math.max(0,items.length-1));
  $("pallist").innerHTML=items.map((x,i)=>'<div class="item'+(i===palSel?" sel":"")+'" data-i="'+i+'"><span>'+esc(x[0])+'</span><span style="color:#888">'+esc(x[1])+"</span></div>").join("");
  [...$("pallist").children].forEach((el,i)=>el.onclick=()=>{closePalette();items[i][2]()});
  return items;
}
function openPalette(){$("palette").style.display="flex";$("palinput").value="";palSel=0;renderPalette();$("palinput").focus()}
function closePalette(){$("palette").style.display="none"}
$("palinput").addEventListener("input",()=>{palSel=0;renderPalette()});
$("palinput").addEventListener("keydown",e=>{
  const items=renderPalette();
  if(e.key==="ArrowDown"){e.preventDefault();palSel=Math.min(palSel+1,items.length-1);renderPalette()}
  if(e.key==="ArrowUp"){e.preventDefault();palSel=Math.max(palSel-1,0);renderPalette()}
  if(e.key==="Enter"&&items[palSel]){closePalette();items[palSel][2]()}
  if(e.key==="Escape")closePalette();
});
$("palette").onclick=e=>{if(e.target===$("palette"))closePalette()};

/* Scroll-to-bottom & sidebar resize */
$("msgs").addEventListener("scroll",()=>{
  const sc=$("msgs");
  $("scrolldown").style.display=(sc.scrollHeight-sc.scrollTop-sc.clientHeight>350)?"block":"none";
});
$("scrolldown").onclick=()=>{$("msgs").scrollTop=$("msgs").scrollHeight};
(function(){
  const saved=lsGet("lac_sidew",null);
  if(saved){const w=Math.max(180,Math.min(460,parseInt(saved)||260));$("side").style.width=w+"px";$("side").style.minWidth=w+"px"}
  let drag=false;
  $("resizer")?.addEventListener("mousedown",e=>{drag=true;e.preventDefault()});
  document.addEventListener("mousemove",e=>{if(!drag)return;
    const w=Math.max(180,Math.min(460,e.clientX));
    $("side").style.width=w+"px";$("side").style.minWidth=w+"px";lsSet("lac_sidew",w);});
  document.addEventListener("mouseup",()=>drag=false);
})();

/* Startup */
function suggest(el){$("input").value=el.textContent;send(false)}
$("sys").value=PRESETS.chat;
const savedModel=loadSettings();
applyMode();drawHist();showUsage(null);
if(!chats.length)newChat();else{if(!cur())curId=chats[0].id;applyChatSettings(cur());render()}
loadBackends();setInterval(()=>{if(!document.hidden)loadBackends()},30000);
loadSystem();setInterval(()=>{if(!document.hidden)loadSystem()},15000);
loadTodos();setInterval(()=>{if(!document.hidden)loadTodos()},20000);
syncFromServer();
(function(){const inp=$("input"),snd=$("send");
  const upd=()=>{snd.disabled=!inp.value.trim();snd.style.opacity=snd.disabled?.45:1};
  inp.addEventListener("input",upd);upd();setInterval(upd,1000);})();

async function loadActivity(){
  try{
    const r=await fetch("/api/activity");const j=await r.json();
    const el=document.getElementById("activity");if(!el)return;
    const collapsed=[];
    for(const r of (j.activity||[])){
      const last=collapsed[collapsed.length-1];
      if(last&&last.tool===r.tool)last.count=(last.count||1)+1;
      else collapsed.push({...r,count:1});
      if(collapsed.length>=8)break;
    }
    const rows=collapsed;
    if(!rows.length){el.innerHTML="<div class='actempty'>No tool calls yet</div>";return}
    el.innerHTML=rows.map(x=>{
      const write=["write_file","edit_file","run_command","apply_patch","git_write","delegate"].includes(x.tool);
      const dur=x.ms>=1000?(x.ms/1000).toFixed(1)+"s":x.ms+"ms";
      return "<div class='actrow'><span class='actdot "+(write?"write":"read")+"'></span>"+
        "<span class='acttool'>"+esc(x.tool)+"</span>"+
        "<span class='acttime'>"+new Date(x.ts*1000).toLocaleTimeString([],{hour:"numeric",minute:"2-digit"})+"</span>"+
        "<span class='actdur'>"+dur+"</span></div>"}).join("");
  }catch(e){}
}
loadActivity();setInterval(()=>{if(!document.hidden)loadActivity()},10000);

async function revertAllTurn(){
  const c=cur();if(!c)return;
  const cards=[];
  c.msgs.forEach(m=>(m.toolCards||[]).forEach(tc=>{if(tc.backup_path&&tc.path&&tc.status!=="reverted")cards.push(tc)}));
  if(!cards.length)return uiAlert("No revertable edits in this chat.");
  if(!await uiConfirm("Revert "+cards.length+" file edit(s) in this chat?"))return;
  for(const tc of cards){
    await fetch("/api/revert",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({path:tc.path,backup_path:tc.backup_path,approved:true})});
    tc.status="reverted";
  }
  save();render();uiAlert("Reverted "+cards.length+" edit(s).");
}

async function ftsSearch(){
  const q=await uiPrompt("Search all chats (full text):");if(!q)return;
  const r=await fetch("/api/search?q="+encodeURIComponent(q));const j=await r.json();
  if(!j.results?.length)return uiAlert("No matches.");
  const ov=document.createElement("div");ov.className="modalov";
  ov.innerHTML='<div class="modal" style="max-width:640px"><h3>Search: '+esc(q)+'</h3>'+
    j.results.map(x=>'<button class="ghost" style="display:block;width:100%;text-align:left;margin:4px 0" data-fts="'+esc(x.id)+'">'+esc(x.title||"(untitled)")+'</button>').join("")+
    '<button class="ghost" data-fts="">Cancel</button></div>';
  document.body.appendChild(ov);
  ov.addEventListener("click",e=>{
    const b=e.target.closest("[data-fts]");if(!b)return;
    ov.remove();
    const c=chats.find(x=>x.id===b.dataset.fts);
    if(c){curId=c.id;save();render();
      const idx=c.msgs.findIndex(m=>String(m.content||"").toLowerCase().includes(q.toLowerCase()));
      if(idx>=0)setTimeout(()=>{document.querySelectorAll(".msg")[idx]?.scrollIntoView({block:"center"})},50);}
    else if(b.dataset.fts)uiAlert("Chat not in this browser yet — sync first.");
  });
}
document.addEventListener("keydown",e=>{
  if(e.ctrlKey&&e.shiftKey&&e.key.toLowerCase()==="f"){e.preventDefault();ftsSearch()}
});

// Preset-to-model routing: remember model per preset
function presetRoute(p){
  try{
    const routes=JSON.parse(localStorage.getItem("lac_routes")||"{}");
    if(routes[p]&&[...$("model").options].some(o=>o.value===routes[p]))$("model").value=routes[p];
  }catch(e){}
}
document.querySelectorAll(".preset").forEach(b=>b.addEventListener("click",()=>presetRoute(b.dataset.p)));
$("model").addEventListener("change",()=>{
  try{
    const routes=JSON.parse(localStorage.getItem("lac_routes")||"{}");
    routes[preset]=$("model").value;
    localStorage.setItem("lac_routes",JSON.stringify(routes));
  }catch(e){}
});

async function editMemory(){
  const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({name:"memory",args:{action:"list"},approved:false})});
  const j=await r.json();
  openCanvas("memory.md",j.result||"(empty)","~/local-ai-chat/memory.md");
}

function autoCompactCheck(){
  try{
    const c=cur();if(!c||c.msgs.length<12)return;
    const chars=c.msgs.reduce((n,m)=>n+(m.content||"").length,0);
    if(chars>180000&&!generating)$("compact").click();
  }catch(e){}
}
setInterval(autoCompactCheck,60000);

function changeSummary(){
  const c=cur();if(!c)return "";
  const files={};
  c.msgs.forEach(m=>(m.toolCards||[]).forEach(tc=>{
    if(tc.path&&(tc.name==="write_file"||tc.name==="edit_file"))
      files[tc.path]=(files[tc.path]||0)+1;
  }));
  const names=Object.keys(files);
  return names.length?names.length+" file(s) changed: "+names.join(", "):"";
}

// IndexedDB mirror of chats (survives localStorage quota)


// Scroll-lock: only auto-follow streaming when already near the bottom
let followScroll=true;
document.addEventListener("DOMContentLoaded",()=>{
  const sc=$("msgs");if(!sc)return;
  sc.addEventListener("scroll",()=>{
    followScroll=(sc.scrollHeight-sc.scrollTop-sc.clientHeight<160);
  },{passive:true});
});
function maybeScroll(){
  if(followScroll){const sc=$("msgs");sc.scrollTop=sc.scrollHeight}
}
// Tool-result aging: shrink old tool outputs before each agent step
function ageToolResults(msgs){
  const toolIdx=msgs.map((m,i)=>m.role==="tool"?i:-1).filter(i=>i>=0);
  const old=toolIdx.slice(0,-4);
  for(const i of old){
    const c=String(msgs[i].content||"");
    if(c.length>600)msgs[i]={...msgs[i],content:c.slice(0,500)+"\n…[aged tool result truncated]"};
  }
  return msgs;
}

// Client JS error reporter (throttled, best-effort)
let _errSent=0;
function reportClientError(msg,src,line){
  if(Date.now()-_errSent<5000)return;_errSent=Date.now();
  fetch("/api/clienterror",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({msg:String(msg).slice(0,500),src:src||"",line:line||null})}).catch(()=>{});
}
window.addEventListener("error",e=>reportClientError(e.message,e.filename,e.lineno));
window.addEventListener("unhandledrejection",e=>reportClientError("unhandledrejection: "+(e.reason?.message||e.reason),"",null));

// Multi-file change summary card (2+ distinct files in one turn)
function multiFileCard(m){
  const files={};
  (m.toolCards||[]).forEach(tc=>{
    if(tc.path&&(tc.name==="write_file"||tc.name==="edit_file")&&tc.status!=="reverted")
      files[tc.path]=(files[tc.path]||0)+1;
  });
  const names=Object.keys(files);
  if(names.length<1)return "";
  return '<div class="tcard ok" style="padding:10px 12px"><b>'+names.length+' files changed</b>'+
    names.map(n=>'<div style="font-size:12.5px;color:#cbd5e1">'+esc(n)+(files[n]>1?" ×"+files[n]:"")+"</div>").join("")+
    '<button class="ghost" style="margin-top:8px" data-action="revert-all">↩ Revert all edits in chat</button></div>';
}
// Skill / memory editor modal
async function openEditor(title,initial,onSave){
  const v=await modalBox("<b>"+esc(title)+"</b>"+
    "<textarea style='width:100%;height:46vh;background:#070708;border:1px solid #262626;color:#fff;padding:9px;border-radius:8px;margin-top:10px;font-family:monospace;font-size:12.5px'>"+esc(initial)+"</textarea>"+
    "<div style='display:flex;gap:8px;margin-top:12px;justify-content:flex-end'><button class='ghost' data-v=''>Cancel</button>"+
    "<button class='ghost' data-ok='1' style='border-color:#3f3f46;color:#bbf7d0'>Save (backup kept)</button></div>");
  if(v===null||v==="")return;
  await onSave(v);
}
async function editSkill(name){
  if(!name){name=await uiPrompt("Skill name (new or existing):");if(!name)return}
  name=name.replace(/[^\w-]/g,"");
  let text="";
  try{text=(await (await fetch("/api/skill?name="+encodeURIComponent(name))).json()).text||""}catch(e){}
  await openEditor("Skill: "+name,text,async v=>{
    const r=await fetch("/api/skill_save",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name,text:v,approved:true})});
    const j=await r.json();
    uiAlert(j.ok?("Saved skill "+name+" — use /skill:"+name):("Save failed: "+(j.error||r.status)));
  });
}
async function editMemoryFull(){
  const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({name:"memory",args:{action:"read"},approved:false})});
  const j=await r.json();
  await openEditor("Agent memory (memory.md)",j.result==="(memory empty)"?"":(j.result||""),async v=>{
    const r2=await fetch("/api/memory_save",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({text:v,approved:true})});
    const j2=await r2.json();
    uiAlert(j2.ok?"Memory saved.":("Save failed: "+(j2.error||r2.status)));
  });
}

// Central event delegation for generated HTML (CSP migration path:
// data-action attributes instead of inline onclick handlers)
document.addEventListener("click",e=>{
  const el=e.target.closest("[data-action]");
  if(!el)return;
  const act=el.dataset.action,msg=+el.dataset.msg;
  const actions={
    "run-code":()=>runCode(el,el.dataset.lang),
    "preview-html":()=>previewHtml(el),
    "open-canvas":()=>openCodeCanvas(el,el.dataset.lang),
    "copy-pre":()=>copyPre(el),
    "revert-edit":()=>{e.preventDefault();e.stopPropagation();revertEdit(msg,+el.dataset.card,el.dataset.chat)},
    "branch":()=>switchBranch(msg,+el.dataset.delta),
    "copy-msg":()=>copyMsg(msg),
    "edit-msg":()=>editMsg(msg),
    "regen":()=>regenLast(),
    "star-msg":()=>starMsg(msg),
    "speak-msg":()=>speakMsg(msg),
    "fork-msg":()=>branchMsg(msg),
    "suggest":()=>suggest(el),
    "revert-all":()=>revertAllTurn(),
    "close-ctxpop":()=>$("ctxpop").classList.remove("open"),
    "close-plugins":()=>document.getElementById("pluginsmodal")?.remove(),
    "clear-image":()=>setImage(null),
    "unload-model":()=>unloadModel(el.dataset.model),
    "del-model":()=>delModel(el.dataset.model),
    "pull-model":()=>pullModel(),
    "open-line":()=>openPathLine(el.dataset.path,+el.dataset.line),
  };
  if(actions[act])actions[act]();
});

// Offline read-only mode banner
let offlineMode=false;
function setOffline(on,msg){
  offlineMode=!!on;
  const b=$("offlinebar");if(!b)return;
  b.style.display=on?"block":"none";
  if(msg)b.textContent="⚠ "+msg;
  const sendBtn=$("send");if(sendBtn)sendBtn.disabled=!!on;
}
window.addEventListener("offline",()=>setOffline(true,"Browser offline — read-only mode."));
window.addEventListener("online",()=>{setOffline(false);loadBackends()});

// Single-thread standalone HTML export
function exportHtml(){
  const c=cur();if(!c)return;
  const body=c.msgs.map(m=>'<div class="msg '+esc(m.role)+'"><div class="who">'+
    (m.role==="user"?"You":"Agent")+'</div>'+md(m.content||"")+"</div>").join("\n");
  const html="<!DOCTYPE html><html><head><meta charset='utf-8'><title>"+esc(c.title||"chat")+
    "</title><style>body{background:#070708;color:#e5e5e5;font-family:system-ui;max-width:820px;margin:24px auto;padding:0 16px}"+
    ".msg{margin:14px 0;padding:12px 16px;border:1px solid #262626;border-radius:12px}.who{color:#9ca3af;font-size:12px;margin-bottom:6px}"+
    "pre{background:#0d0d10;padding:10px;border-radius:8px;overflow:auto}code{font-family:monospace}</style></head><body><h2>"+
    esc(c.title||"chat")+"</h2>"+body+"</body></html>";
  const url=URL.createObjectURL(new Blob([html],{type:"text/html"}));
  const aEl=document.createElement("a");aEl.href=url;
  aEl.download=(c.title||"chat").replace(/[^\w-]+/g,"-")+".html";aEl.click();
  setTimeout(()=>URL.revokeObjectURL(url),4000);
}

// Starred-message jump rail
function jumpRail(){
  const c=cur();if(!c)return;
  const stars=c.msgs.map((m,i)=>({m,i})).filter(x=>x.m.star);
  if(!stars.length)return uiAlert("No starred messages in this chat. Star one with ☆.");
  modalBox("<b>⭐ Starred messages</b>"+stars.map(x=>
    "<div style='padding:8px 0;border-bottom:1px solid #262626;cursor:pointer' data-jump='"+x.i+"'>"+
    esc((x.m.content||"").slice(0,110))+"</div>").join(""),
    ov=>ov.querySelectorAll("[data-jump]").forEach(el=>el.onclick=()=>{
      ov._res(null);
      const target=document.querySelectorAll("#msgwrap .msg")[+el.dataset.jump];
      if(target){target.scrollIntoView({behavior:"smooth",block:"center"});
        target.style.outline="2px solid #eab308";setTimeout(()=>target.style.outline="",1600)}
    }));
}
// Log folding: pasted >120-line logs become a collapsible attachment block
document.addEventListener("paste",e=>{
  const t=e.clipboardData?.getData("text")||"";
  if(t.split("\n").length<=120)return;
  if(document.activeElement!==$("input"))return;
  e.preventDefault();
  const lines=t.split("\n");
  const folded="<details><summary>pasted log ("+lines.length+" lines)</summary>\n\n```\n"+t+"\n```\n</details>";
  const inp=$("input");
  inp.value=(inp.value?inp.value+"\n":"")+folded;
  inp.dispatchEvent(new Event("input"));
  uiAlert("Long log folded into a collapsible block ("+lines.length+" lines).");
});

// S06-09 idle VRAM auto-unload (opt-in via /idle N, default off)
let lastActivityAt=Date.now();
document.addEventListener("keydown",()=>lastActivityAt=Date.now(),true);
setInterval(async()=>{
  const mins=lsGet("lac_idle_min",0);
  if(!mins||generating)return;
  if(Date.now()-lastActivityAt<mins*60000)return;
  const loaded=lastSysInfo?.loaded||[];
  for(const m of loaded){
    await fetch("/api/unload",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({model:m.name})});
  }
  if(loaded.length){lastActivityAt=Date.now();setTimeout(loadSystem,1500)}
},60000);

// S12-02 path:line links in tool output -> canvas excerpt
function linkifyPathLines(html){
  return html.replace(/((?:~|\/)[\w./~-]+\.[A-Za-z]{1,5}):(\d{1,6})/g,
    '<button class="ghost" style="padding:0 4px;font-size:11px" data-action="open-line" data-path="$1" data-line="$2">$1:$2</button>');
}
async function openPathLine(path,line){
  const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({name:"read_file",args:{path,start_line:Math.max(1,line-15),end_line:line+15},approved:false})});
  const j=await r.json();
  openCanvas(path+":"+line,j.result||"(empty)",path);
}

// restore syntax theme
(function(){const t=lsGet("lac_syntheme","default");
  if(t&&t!=="default")document.body.classList.add("syn-"+t)})();

// S10-09 canvas resizer
(function(){
  const grip=$("canvasgrip"),cv=$("canvas");
  const saved=lsGet("lac_canvas_w",0);
  if(saved)cv.style.width=saved+"px";
  let dragging=false;
  grip.addEventListener("pointerdown",e=>{dragging=true;grip.setPointerCapture(e.pointerId);e.preventDefault()});
  grip.addEventListener("pointermove",e=>{
    if(!dragging)return;
    const w=Math.max(320,Math.min(window.innerWidth-200,window.innerWidth-e.clientX));
    cv.style.width=w+"px";lsSet("lac_canvas_w",w);
  });
  grip.addEventListener("pointerup",()=>dragging=false);
})();
// S10-12 sticky last-prompt header
$("msgs").addEventListener("scroll",()=>{
  const c=cur();const bar=$("stickyprompt");
  if(!c||$("msgs").scrollTop<400){bar.style.display="none";return}
  const lastUser=[...c.msgs].reverse().find(m=>m.role==="user");
  if(!lastUser){bar.style.display="none";return}
  bar.textContent="↳ "+String(lastUser.content||"").replace(/\s+/g," ").slice(0,160);
  bar.style.display="block";
});

// retry-with-model select (delegated; inline onchange blocked by CSP)
document.addEventListener("change",e=>{
  const sel=e.target.closest?.("[data-retry]");
  if(sel)retryWithModel(+sel.dataset.retry,sel);
});
// show-earlier for lazy render
document.addEventListener("click",e=>{
  if(e.target.closest?.('[data-action="show-earlier"]')){
    const c=cur();if(c){c._showAll=true;render()}
  }
});
// S02-04 per-chat composer drafts
(function(){
  const inp=$("input");
  let lastChat=null;
  inp.addEventListener("input",()=>{
    const c=cur();if(!c)return;
    const drafts=lsGet("lac_drafts",{});
    if(inp.value)drafts[c.id]=inp.value;else delete drafts[c.id];
    lsSet("lac_drafts",drafts);
  });
  setInterval(()=>{
    const c=cur();const id=c?c.id:null;
    if(id!==lastChat){
      lastChat=id;
      const drafts=lsGet("lac_drafts",{});
      inp.value=(id&&drafts[id])||"";
      inp.dispatchEvent(new Event("input",{bubbles:true}));
    }
  },600);
})();


/* ---- Compare tab: two chats side by side, synced scroll, one prompt to both ---- */
let _cmpSyncing=false;
function cmpPaneHtml(side){
  return '<div class="cmppane" id="cmp-'+side+'">'+
    '<div class="cmphead"><span class="cmpside">'+(side==="L"?"LEFT":"RIGHT ▶")+'</span>'+
    '<select class="cmpchat" aria-label="Chat '+side+'"></select>'+
    '<button class="ghost cmpnew" title="Fresh empty chat in this pane">+ New</button>'+
    '<button class="ghost cmpfork" title="Fork this pane chat">Fork</button>'+
    '<button class="ghost cmpexport" title="Export this pane chat as markdown">Export</button>'+
    '<select class="cmpmodel" aria-label="Model '+side+'"></select></div>'+
    '<div class="cmpstatus" hidden><div class="neonbar"></div></div>'+
    '<div class="cmpmsgs"></div></div>';
}
function cmpRenderPane(side){
  const pane=$("cmp-"+side);if(!pane)return;
  const chatId=pane.querySelector(".cmpchat").value;
  const c=chats.find(x=>x.id===chatId);
  const box=pane.querySelector(".cmpmsgs");
  const html=c?c.msgs.map((m,i)=>'<div class="msg '+esc(m.role)+(String(m.meta||"").startsWith("compare")?" cmpmsg":"")+'">'+
    '<div class="meta"><b>'+esc(m.role)+'</b>'+(m.meta?' <span>'+esc(m.meta)+'</span>':"")+'</div>'+
    '<div class="body">'+md(String(m.content||""))+'</div>'+
    (m.toolCards&&m.toolCards.length?renderToolCards(m.toolCards,i,c.id):"")+'</div>').join("")
    :'<div style="padding:16px;color:#888">No chat selected.</div>';
  if(box._lastHtml===html)return;  // no change: don't flash/re-scroll
  const nearBottom=box.scrollHeight-box.scrollTop-box.clientHeight<120;
  box._lastHtml=html;box.innerHTML=html;
  if(nearBottom)box.scrollTop=box.scrollHeight;
}
function cmpSetStatus(side,state){
  const el=$("cmp-"+side)?.querySelector(".cmpstatus");if(!el)return;
  if(!state){el.hidden=true;el.dataset.state="";return}
  el.hidden=false;
  const kind=state.startsWith("thinking")?"thinking":
    state.startsWith("queued")?"queued":
    state.startsWith("error")?"error":
    state.startsWith("done")?"done":"working";
  el.dataset.state=kind;
  el.title=state;  // color is the status; text only as tooltip
  if(kind==="done")setTimeout(()=>{if(el.dataset.state==="done")cmpSetStatus(side,null)},2500);
}
function cmpFreshChat(side){
  const c={id:Date.now()+"-"+Math.random().toString(36).slice(2,6),
    title:"New chat ("+(side==="L"?"left":"right")+")",msgs:[],
    settings:chatSettings(),workspace:activeWorkspace()||"~"};
  chats.unshift(c);save();
  for(const s of ["L","R"]){
    const sel=$("cmp-"+s)?.querySelector(".cmpchat");if(!sel)continue;
    const keep=s===side?c.id:sel.value;
    sel.innerHTML=chats.filter(x=>!x.child).map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join("");
    sel.value=keep;
  }
  cmpRenderPane(side);renderSidebar();
  return c;
}
function openCompare(leftId,rightQuery){
  document.getElementById("cmpview")?.remove();
  const others=chats.filter(x=>x.id!==leftId);
  const right=others.find(x=>rightQuery&&x.title.toLowerCase().includes(rightQuery.toLowerCase()))||others[0];
  const v=document.createElement("div");v.id="cmpview";
  v.innerHTML='<div class="cmpbar"><b>⚖ Compare</b>'+
    '<label><input type="checkbox" id="cmpsync" checked> sync scroll</label>'+
    '<label title="Same as main chat: agent tools, delegate, approvals"><input type="checkbox" id="cmpagent"> Agent</label>'+
    '<label title="Web search tools only"><input type="checkbox" id="cmpweb"> Web</label>'+
    '<label title="Each chat gets its own isolated sandbox dir; tools and shell cannot see the real home or the other pane"><input type="checkbox" id="cmpsandbox"> Sandbox</label>'+
    '<span style="color:#888;font-size:12px">one prompt below sends to both panes</span>'+
    '<button class="ghost" id="cmpclose" style="margin-left:auto">× Close</button></div>'+
    '<div class="cmppanes">'+cmpPaneHtml("L")+cmpPaneHtml("R")+'</div>'+
    '<div class="cmpcomposer"><textarea id="cmpinput" rows="2" placeholder="Prompt for both sides… (Enter sends, Shift+Enter newline)"></textarea>'+
    '<button id="cmpsend">Send to both</button></div>';
  document.body.appendChild(v);
  for(const side of ["L","R"]){
    const pane=$("cmp-"+side);
    const cs=pane.querySelector(".cmpchat");
    cs.innerHTML=chats.filter(x=>!x.child).map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join("");
    const savedChat=(lsGet("lac_cmp_panes",{})[side]||{}).chat;
    cs.value=side==="L"?leftId:
      (savedChat&&chats.some(x=>x.id===savedChat)?savedChat:(right?right.id:leftId));
    const ms=pane.querySelector(".cmpmodel");
    ms.innerHTML=$("model").innerHTML;
    const savedCmp=lsGet("lac_cmp_panes",{});
    ms.value=(savedCmp[side]&&savedCmp[side].model)||
      (side==="L"?$("model").value:($("model2").value||$("model").value));
    if(!ms.value)ms.value=$("model").value;
    ms.onchange=()=>{const s=lsGet("lac_cmp_panes",{});
      s[side]={...(s[side]||{}),model:ms.value};lsSet("lac_cmp_panes",s)};
    cs.onchange=()=>{const s=lsGet("lac_cmp_panes",{});
      s[side]={...(s[side]||{}),chat:cs.value};lsSet("lac_cmp_panes",s);
      cmpRenderPane(side)};
    pane.querySelector(".cmpnew").onclick=()=>cmpFreshChat(side);
    pane.querySelector(".cmpfork").onclick=()=>{
      const src=chats.find(x=>x.id===cs.value);if(!src)return;
      const copy=JSON.parse(JSON.stringify(src));
      copy.id=Date.now()+"-"+Math.random().toString(36).slice(2,6);copy.title=src.title+" (fork)";
      chats.unshift(copy);cs.innerHTML=chats.filter(x=>!x.child).map(x=>'<option value="'+esc(x.id)+'">'+esc(x.title)+'</option>').join("");
      cs.value=copy.id;save();cmpRenderPane(side);};
    pane.querySelector(".cmpexport").onclick=()=>{
      const src=chats.find(x=>x.id===cs.value);if(!src)return;
      const mdText="# "+src.title+"\n\n"+src.msgs.map(m=>"## "+m.role+"\n\n"+m.content).join("\n\n");
      const aEl=document.createElement("a");
      aEl.href=URL.createObjectURL(new Blob([mdText],{type:"text/markdown"}));
      aEl.download=src.title.replace(/[^\w-]+/g,"-")+".md";aEl.click();};
    const box=pane.querySelector(".cmpmsgs");
    box.onscroll=()=>{
      if(_cmpSyncing||!$("cmpsync").checked)return;
      const other=$("cmp-"+(side==="L"?"R":"L"))?.querySelector(".cmpmsgs");
      if(!other)return;
      _cmpSyncing=true;
      const ratio=box.scrollTop/Math.max(1,box.scrollHeight-box.clientHeight);
      other.scrollTop=ratio*Math.max(0,other.scrollHeight-other.clientHeight);
      requestAnimationFrame(()=>_cmpSyncing=false);
    };
    cmpRenderPane(side);
  }
  try{sandboxMode=localStorage.getItem("lac_sandbox")==="1"}catch(e){}
  $("cmpagent").checked=$("agent").checked;$("cmpweb").checked=webMode;
  $("cmpagent").onchange=e=>{$("agent").checked=e.target.checked};
  $("cmpsandbox").checked=sandboxMode;
  $("cmpsandbox").onchange=e=>{sandboxMode=e.target.checked;
    try{localStorage.setItem("lac_sandbox",sandboxMode?"1":"")}catch(_){}};
  $("cmpweb").onchange=e=>{webMode=e.target.checked};
  $("cmpclose").textContent=location.pathname==="/compare"?"× Close tab":"× Close";
  $("cmpclose").onclick=()=>{if(location.pathname==="/compare"){window.close()}v.remove();render();renderSidebar()};
  const send=async()=>{
    const text=$("cmpinput").value.trim();if(!text)return;
    const sides=["L","R"].map(s=>{const p=$("cmp-"+s);return{side:s,
      chat:chats.find(x=>x.id===p.querySelector(".cmpchat").value),
      mv:p.querySelector(".cmpmodel").value}});
    if(!sides[0].chat||!sides[1].chat)return;
    if(sides[0].chat.id===sides[1].chat.id)sides[1].chat=cmpFreshChat("R");
    $("cmpinput").value="";$("cmpsend").disabled=true;
    const bothLocal=sides.every(s=>!s.mv.startsWith("litellm|"));
    const runSide=async({side,chat,mv})=>{
      const [backend,model]=mv.split("|");
      chat.msgs.push({role:"user",content:text,ts:Date.now()});
      if($("agent").checked||webMode){
        // Normal chat, not gutted: same agentSend pipeline (tools,
        // delegate, approvals, tool cards) against this pane's chat.
        cmpRenderPane(side);cmpSetStatus(side,"working");
        const prevCur=curId;curId=chat.id;
        const tick=setInterval(()=>{cmpRenderPane(side);
          const last=chat.msgs[chat.msgs.length-1];
          cmpSetStatus(side,last&&last.thinking&&last.content==="working"?"thinking":"working")},600);
        try{await agentSend(chat,backend,model,webMode&&!$("agent").checked);
          cmpSetStatus(side,"done");}
        catch(e){cmpSetStatus(side,"error")}
        clearInterval(tick);curId=prevCur;
        save();cmpRenderPane(side);render();renderSidebar();
        return;
      }
      const asst={role:"assistant",content:"working",meta:"compare · "+model,ts:Date.now()};
      chat.msgs.push(asst);cmpRenderPane(side);cmpSetStatus(side,"working");
      const t0=performance.now();
      try{
        const out=await streamChat(backend,model,[{role:"system",content:$("sys").value},
          ...chat.msgs.slice(0,-1).map(m=>({role:m.role,content:m.content}))],null,o=>{
            asst.content=o.content;
            cmpSetStatus(side,o.reasoning&&!o.content?"thinking":"working");
            const bodies=$("cmp-"+side)?.querySelectorAll(".cmpmsgs .msg .body");
            const el=bodies&&bodies[bodies.length-1];
            if(el)el.innerHTML=o.content?md(o.content):'<span class="working">working</span>';
          });
        asst.content=out.content||"(no answer)";
        asst.meta="compare · "+(recordUsage(out.usage,out.timings,model,(performance.now()-t0)/1000)||model);
        cmpSetStatus(side,"done");
      }catch(e){asst.content="⚠ "+e.message;cmpSetStatus(side,"error");}
      save();cmpRenderPane(side);
    };
    if(bothLocal||$("agent").checked||webMode){
      // RX 480 8 GiB holds one model: run left, unload, then right.
      cmpSetStatus("R",bothLocal?"queued — waiting for left (one local model at a time)":"queued — waiting for left");
      await runSide(sides[0]);
      if(bothLocal){
        try{await fetch("/api/unload",{method:"POST",headers:{"Content-Type":"application/json"},
          body:JSON.stringify({model:sides[0].mv.split("|")[1]})})}catch(e){}
      }
      await runSide(sides[1]);
    }else{
      await Promise.all(sides.map(runSide));
    }
    $("cmpsend").disabled=false;save();renderSidebar();
    for(const s of sides){const [b,m]=s.mv.split("|");autoTitle(s.chat,b,m)}
  };
  $("cmpsend").onclick=send;
  $("cmpinput").onkeydown=e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();send()}};
  $("cmpinput").focus();
}
document.getElementById("comparebtn")?.addEventListener("click",()=>{
  window.open("/compare?left="+encodeURIComponent(cur()?.id||""),"_blank");
});
if(location.pathname==="/compare"){
  document.title="⚖ Compare · Local AI Chat";
  const leftId=new URLSearchParams(location.search).get("left")||"";
  const tryOpen=()=>{
    if($("model").options.length>1&&chats.length){openCompare(leftId||cur()?.id,"")}
    else setTimeout(tryOpen,400);
  };
  setTimeout(tryOpen,600);
}


/* Delegation visibility: live banner while a subagent runs */
function delegateBanner(task,model,running,failed){
  let el=document.getElementById("delegatebanner");
  if(!el){el=document.createElement("div");el.id="delegatebanner";document.body.appendChild(el)}
  el.className=running?"running":(failed?"failed":"done");
  el.innerHTML='<div class="neonbar"></div><div class="dbtext">'+
    (running?'<b>DELEGATED</b> — subagent working':'<b>DELEGATED</b> — subagent '+(failed?'failed':'done ✓'))+
    ' <span class="dbmodel">'+esc(model)+'</span><div class="dbtask">'+esc(task.slice(0,140))+'</div></div>';
  el.hidden=false;
  document.querySelectorAll(".msg.assistant").forEach((m,i,all)=>{
    if(i===all.length-1)m.classList.toggle("delegating",!!running);});
  if(!running)setTimeout(()=>{if(el.className!=="running")el.hidden=true},failed?8000:4000);
}

if(lsGet("lac_wide",false))document.body.classList.add("wide");

// Gemini Batch 7: prompt history (Up/Down in empty composer) + code fold
let _histIdx=-1;
$("input")?.addEventListener("keydown",e=>{
  const c=cur();if(!c)return;
  const mine=c.msgs.filter(m=>m.role==="user").map(m=>m.content);
  if(!mine.length)return;
  if(e.key==="ArrowUp"&&!$("input").value.trim()){
    e.preventDefault();_histIdx=mine.length-1;$("input").value=mine[_histIdx];}
  else if(e.key==="ArrowUp"&&_histIdx>0){
    e.preventDefault();_histIdx--;$("input").value=mine[_histIdx];}
  else if(e.key==="ArrowDown"&&_histIdx>=0){
    e.preventDefault();_histIdx++;
    $("input").value=_histIdx<mine.length?mine[_histIdx]:"";
    if(_histIdx>=mine.length)_histIdx=-1;}
});
document.addEventListener("click",e=>{
  const pre=e.target.closest(".body pre");
  if(pre&&!e.target.closest("button"))pre.classList.toggle("expanded");
});

// Minimap rail: one tick per message, click jumps
function renderMinimap(){
  let mm=document.getElementById("minimap");
  if(!mm){mm=document.createElement("div");mm.id="minimap";document.body.appendChild(mm);
    mm.addEventListener("click",e=>{const i=e.target.dataset?.i;
      if(i!=null){const c=cur();const off=(c&&c.msgs.length>60&&!c._showAll)?c.msgs.length-60:0;document.querySelectorAll(".msg")[+i-off]?.scrollIntoView({block:"center"});}});}
  const c=cur();const msgs=c?c.msgs:[];
  mm.innerHTML=msgs.map((m,i)=>'<i class="'+m.role+'" data-i="'+i+'" title="'+esc(String(m.content||"").slice(0,60))+'"></i>').join("");
  mm.style.display=msgs.length>4?"flex":"none";
}
setInterval(()=>{if(!document.hidden)renderMinimap()},4000);

// Canvas version scrubber + editable save-back
function canvasGoVer(d){
  const vs=canvasVersions[canvasState.title]||[];if(!vs.length)return;
  const v=Math.min(vs.length,Math.max(1,(canvasState.ver||vs.length)+d));
  canvasState.ver=v;canvasState.content=vs[v-1];renderCanvasBody();
}
$("cvprevver")?.addEventListener("click",()=>canvasGoVer(-1));
$("cvnextver")?.addEventListener("click",()=>canvasGoVer(1));
$("cvedit")?.addEventListener("click",async()=>{
  if(!canvasState.path)return uiAlert("Canvas has no file path to save back to.");
  await openEditor("Edit "+canvasState.path,canvasState.content,async t=>{
    const r=await fetch("/api/tool",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({name:"write_file",args:{path:canvasState.path,content:t},approved:true,
        workspace:activeWorkspace(),sandbox:sandboxMode?cur()?.id:null})});
    const j=await r.json();uiAlert("Canvas save: "+(j.result||"done"));
    openCanvas(canvasState.title,t,canvasState.path);});
});
// Follow-up chips under last assistant message
function renderFollowups(){
  document.getElementById("followups")?.remove();
  const c=cur();if(!c||generating)return;
  const last=c.msgs[c.msgs.length-1];
  if(!last||last.role==="user")return;
  const d=document.createElement("div");d.id="followups";
  d.style.cssText="display:flex;gap:6px;padding:6px 12px;flex-wrap:wrap";
  for(const [label,prompt] of [["✓ Verify","/verify"],["Continue","Continue."],["Explain simpler","Explain that more simply."],["Checkpoint","/checkpoint"]]){
    const b=document.createElement("button");b.className="ghost";b.textContent=label;
    b.onclick=()=>{$("input").value=prompt;send()};
    d.appendChild(b);}
  $("msgs")?.appendChild(d);
}
setInterval(()=>{if(!document.hidden)renderFollowups()},1000);

// Store as authority for UI flags: sync globals -> store, subscribe logs
setInterval(()=>{
  const s=store.state;
  if(s.preset!==preset)store.dispatch("preset",preset);
  if(s.plan!==planMode)store.dispatch("plan",planMode);
  if(s.web!==webMode)store.dispatch("web",webMode);
  if(s.generating!==generating)store.dispatch("generating",generating);
},1000);
// agentSend context wrapper: explicit ctx, restores globals after
async function agentSendCtx(ctx){
  const prev={curId,preset,planMode,webMode};
  if(ctx.chat)curId=ctx.chat.id;
  if(ctx.preset)preset=ctx.preset;
  if(ctx.plan!=null)planMode=ctx.plan;
  try{return await agentSend(ctx.chat,ctx.backend,ctx.model,ctx.webOnly,ctx.branchBid,ctx.branchIdx);}
  finally{curId=prev.curId;preset=prev.preset;planMode=prev.planMode;webMode=prev.webMode;}
}

setTimeout(()=>{try{renderMinimap();renderFollowups()}catch(e){}},1500);

/* dock filepanel inside workspace on desktop */
try{document.getElementById("workspace")?.appendChild(document.getElementById("filepanel"))}catch(e){}

document.addEventListener("keydown",e=>{if(e.key==="Escape")document.querySelector("[data-action=close-plugins]")?.click()});

/* global Escape stack */
document.addEventListener("keydown",e=>{
  if(e.key!=="Escape")return;
  const pop=document.getElementById("ctxpop");
  if(pop?.classList.contains("open")){pop.classList.remove("open");return}
  const sr=document.getElementById("sysrow");
  if(sr&&sr.style.display==="block"){sr.style.display="none";return}
  const cv=document.getElementById("canvas");
  if(cv?.classList.contains("open")){cv.classList.remove("open");return}
  const st=document.getElementById("settings");
  if(st&&(st.classList.contains("open")||st.offsetParent!==null)){st.classList.remove("open");document.getElementById("gear")?.classList.remove("on");st.style.display="";return}
  const fp=document.getElementById("filepanel");
  if(fp?.classList.contains("open")){fp.classList.remove("open");return}
});

try{document.body.appendChild(document.getElementById("ctxpop"))}catch(e){}
