// Static mirror mock API for visual audit. No backend, no real data.
(function(){
const now=Date.now();
const chats=[
 {id:"m1",title:"Audit harness",pinned:true,updatedAt:now-36e5,msgs:[
   {role:"user",content:"Audit the interface and fix what you find.",ts:now-36e5},
   {role:"assistant",content:"Working through it.\n\n```python\ndef check(ui):\n    return ui.consistent()\n```\n\n| Area | State |\n|---|---|\n| Sidebar | grouped |\n| Transcript | neutral |",ts:now-35e5,meta:"MiMo · 42 tok/s"}]},
 {id:"m2",title:"Python Clock Script Made",updatedAt:now-72e5,msgs:[
   {role:"user",content:"Make a clock script",ts:now-72e5},
   {role:"assistant",content:"Done — `clock.py` prints the current time.",ts:now-71e5}]},
 {id:"m3",title:"New chat",updatedAt:now-864e5,msgs:[]},
 {id:"m4",title:"Compare left vs right",updatedAt:now-2*864e5,msgs:[
   {role:"user",content:"Which model is faster?",ts:now-2*864e5},
   {role:"assistant",content:"Left, by about 20%.",ts:now-2*864e5+6e4}]}
];
try{localStorage.setItem("lac_chats",JSON.stringify(chats));
    localStorage.setItem("lac_cur","m1");}catch(e){}
const J=o=>new Response(JSON.stringify(o),{headers:{"Content-Type":"application/json"}});
const models={backends:[
 {id:"llama",name:"llama.cpp router",up:true,ms:1,models:["MiMo-V2.6-Distill-Qwen-9B-Q4_K_M","Phi-4-mini-instruct-Q5_K_M","Qwen_Qwen3.5-9B-Q4_K_M"]},
 {id:"litellm",name:"LiteLLM (free, external)",up:true,ms:19,models:["coding-free","general-free"]},
 {id:"ollama",name:"Ollama",up:false,ms:0,models:[]},
 {id:"lmstudio",name:"LM Studio",up:false,ms:0,models:[]}]};
const realFetch=window.fetch.bind(window);
window.fetch=async(url,opts)=>{
  const u=String(url);
  if(!u.includes("/api/"))return realFetch(url,opts);
  if(u.includes("/api/chats")&&(!opts||opts.method!=="POST"))return J({chats,source:"mock"});
  if(u.includes("/api/models")||u.includes("/api/backends"))return J(models);
  if(u.includes("/api/system"))return J({vram_used_gb:7.16,vram_total_gb:8.59,ram_used_gb:8.9,ram_total_gb:15.4,loaded:"MiMo-V2.6-Distill-Qwen-9B-Q4_K_M",n_ctx:32768,ollama_running:false,llama_running:true});
  if(u.includes("/api/activity"))return J({activity:[
    {tool:"read_file",ts:now-6e4,ms:12},{tool:"todo",ts:now-12e4,ms:3},
    {tool:"run_command",ts:now-3e5,ms:840},{tool:"search_files",ts:now-6e5,ms:45}]});
  if(u.includes("/api/health"))return J({ok:true});
  if(u.includes("/api/files"))return J({entries:[{name:"server.py",dir:false,size:106199},{name:"static",dir:true},{name:"README.md",dir:false,size:1102}]});
  if(u.includes("/api/tools")||u.includes("/api/capabilities"))return J({tools:[],skills:["review","fix-bug","refactor"],mcp:[]});
  if(u.includes("/api/diagnostics"))return J({ok:true,mock:true});
  return J({ok:true,result:"(mock mirror — no backend)",chats});
};
})();
