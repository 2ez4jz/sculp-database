import {mountCommunicationPanel} from '../../components/communication/panel.js?v=communication-drop-box-20261102';
import {intakeRpc,cloudWriteFailure} from '../../services/cloud-intake.js?v=cloud-write-20261022';
import {esc,today} from './wedding-dashboard.js';
const sources={unknown:'尚未确认',instagram:'Instagram',google:'Google 搜索',xiaohongshu:'小红书',wechat:'微信',referral:'熟人/客户推荐',planner:'婚礼策划师推荐',direct:'直接访问',other:'其他'};
const states={pending:'待处理',contacted:'已联系',qualified:'跟进中',quoted:'已报价',won:'已成交',lost:'失败',spam:'无效询盘'};
const services={wedding:'婚礼',trial:'试妆',event:'活动',personal:'个人造型',commercial:'商业',photoshoot:'拍摄',education:'课程'};
export function mountWebsiteEnquiries({root,supabase,onConvert,onOpenBooking,onCommunicationChange,onSaved}){
 const document=root.ownerDocument;
 const FormData=document.defaultView.FormData;
 const receivedAt=new Intl.DateTimeFormat('zh-CN',{timeZone:'America/Toronto',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
 let alive=true,version=0,owners=[],activeFilter='open',briefTimer;
 const writes=new Set(),panels=new Map();
 const canLeave=()=>writes.size===0&&[...panels.values()].every(p=>p.canLeave());
 root.innerHTML=`<section class="cloud-orders" id="website-enquiries"><div class="enquiry-toolbar"><h3>询盘管理</h3><span data-status role="status"></span><button type="button" class="auth-secondary" data-new-lead>手动新增询盘</button><select data-filter aria-label="询盘状态"><option value="open">待处理和跟进中</option><option value="all">全部</option><option value="won">已成交</option><option value="lost">失败</option><option value="spam">无效</option></select><button type="button" class="auth-secondary" data-refresh>刷新</button></div><div data-new></div><div data-list></div></section>`;
 const $=s=>root.querySelector(s);
 // Load the optional AI result separately. A late response only changes the
 // preview text, never rebuilds an open form or replaces the original message.
 async function loadBriefs(cards,mine,attempt=0){
  if(!alive||mine!==version||!cards.size)return;
  const ids=[...cards.keys()],waiting=new Map();
  try{
   for(let start=0;start<ids.length;start+=50){
    const {data,error}=await supabase.from('enquiry_ai_briefs').select('enquiry_id,state,brief').in('enquiry_id',ids.slice(start,start+50));
    if(!alive||mine!==version||error)return;
    for(const row of data||[]){
     const card=cards.get(row.enquiry_id);
     if(!card)continue;
     if(row.state==='ready'&&row.brief?.trim()){
      card.querySelector('[data-brief]').textContent=row.brief.trim();
      card.querySelector('[data-ai-label]').hidden=false;
     }else if(row.state==='queued'||row.state==='running')waiting.set(row.enquiry_id,card);
    }
   }
   if(waiting.size&&attempt<5){
    briefTimer=setTimeout(()=>void loadBriefs(waiting,mine,attempt+1),[2000,3500,6000,10000,18000][attempt]);
   }
  }catch{/* The saved service and party information remain visible. */}
 }
 async function load({requestedLead=null,focusId=requestedLead}={}){
  if(!alive)return;
  const status=$('[data-status]'),filter=$('[data-filter]');
  if(!canLeave()){
   filter.value=activeFilter;
   status.textContent='请先处理未保存的记录或重试正在保存的询盘。';
   return;
  }
  clearTimeout(briefTimer);
  const mine=++version;
  status.textContent='正在加载询盘…';
  let q=supabase.from('website_enquiries_business').select('*').eq('is_test',false).order('first_contact_at',{ascending:false}).limit(150);
  if(requestedLead)q=q.eq('id',requestedLead);
  activeFilter=filter.value;
  if(activeFilter==='open')q=q.in('status',['pending','contacted','qualified','quoted']);
  else if(activeFilter!=='all')q=q.eq('status',activeFilter);
  try{
   const {data,error}=await q;
   if(!alive||mine!==version||!canLeave())return;
   if(error)throw error;
   status.textContent=data.length===150?'最近 150 条':data.length?data.length+' 条':'暂无询盘';
   panels.forEach(p=>p.destroy());panels.clear();
   const list=$('[data-list]'),cards=new Map();
   list.replaceChildren();
   for(const lead of data){
    const card=document.createElement('article');
    card.className='cloud-intake';
    list.append(card);
    renderForm(card,lead,requestedLead===lead.id);
    if(lead.original_details?.trim()||lead.details?.trim())cards.set(lead.id,card);
    if(focusId===lead.id)card.scrollIntoView({block:'start',behavior:'smooth'});
   }
   void loadBriefs(cards,mine);
   return !requestedLead||data.some(l=>l.id===requestedLead);
  }catch(e){
   if(alive&&mine===version)status.textContent='读取失败：'+e.message;
   return false;
  }
 }
 function renderForm(card,lead={},showExtra=false){
  const isNew=!lead.id;
  const profile=`<form>
   <div class="intake-fields"><label>姓名<input name="name" required maxlength="160" value="${esc(lead.name)}"></label>
    <label>邮箱（或填写其他联系方式）<input name="email" type="email" maxlength="254" value="${esc(lead.email)}"></label>
    <label>微信 / 电话<input name="contact" maxlength="240" value="${esc(lead.contact)}"></label>
    <label>原始服务需求<input name="service" maxlength="120" required value="${esc(lead.service||'婚礼')}"></label>
    <label>服务分类<select name="serviceType"><option value="">待分类</option>${Object.entries(services).map(([k,v])=>`<option value="${k}" ${lead.service_type===k?'selected':''}>${v}</option>`).join('')}</select></label>
    <label>婚礼 / 服务日期<input name="eventDate" type="date" value="${esc(lead.event_date)}"></label>
    <label>首次询盘日期<input name="firstContact" type="date" max="${today()}" value="${esc((lead.first_contact_at?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto'}).format(new Date(lead.first_contact_at)):today()))}" required></label>
    <label>进展<select name="status">${Object.entries(states).map(([k,v])=>`<option value="${k}" ${lead.status===k?'selected':''}>${v}</option>`).join('')}</select></label>
    <label>实际获客来源<select name="source">${Object.entries(sources).map(([k,v])=>`<option value="${k}" ${lead.attribution_source===k?'selected':''}>${v}</option>`).join('')}</select></label>
    <label>来源补充<input name="sourceDetail" maxlength="300" value="${esc(lead.attribution_detail)}"></label>
    <label>报价 CAD<input name="quote" type="number" min="0" step="0.01" value="${esc(lead.quoted_amount)}"></label>
    <label>负责人<select name="owner"><option value="">待分配</option>${owners.map(o=>`<option value="${esc(o.id)}" ${lead.handled_by===o.id?'selected':''}>${esc(o.display_name)}</option>`).join('')}</select></label>
    <label>最后联系日期<input name="lastContact" type="date" max="${today()}" value="${lead.last_contact_at?esc(new Intl.DateTimeFormat('en-CA',{timeZone:'America/Toronto'}).format(new Date(lead.last_contact_at))):''}"></label>
    <label>未成交原因<input name="lostReason" maxlength="1000" value="${esc(lead.lost_reason)}"></label>
   </div>
   <label>${isNew?'客户留言':'服务需求'}<textarea name="details" maxlength="4500">${esc(lead.details)}</textarea></label>
   <div class="w23-actions"><input data-order-query aria-label="查找正式订单" placeholder="输入单号或客户姓名"><button type="button" data-find-order>查找正式订单</button></div>
   <label>关联正式合同<select name="bookingId"><option value="">未关联</option>${lead.booking_id?`<option value="${esc(lead.booking_id)}" selected>已关联 ${esc(lead.booking_id)}</option>`:''}</select></label>
   <p data-order-result class="cloud-note">已成交必须关联已确认的正式合同；同客户多笔订单请分别核对。</p>
   <label class="intake-consent"><input type="checkbox" name="confirmed" required>已核对询盘进展及订单关联</label>
   <button type="submit" data-save-lead>保存询盘</button><p data-result role="status"></p>
  </form>`;
  if(isNew){
   card.innerHTML=`<details open><summary>新增其他渠道询盘</summary>${profile}</details>`;
  }else{
   card.dataset.leadId=lead.id;
   const message=lead.original_details?.trim()||lead.details?.trim();
   const channel=({website:'官网',manual:'手动录入'})[lead.entry_channel]||lead.entry_channel;
   const facts=[lead.event_date,lead.location,lead.party_size&&`${lead.party_size} 人`,lead.timing,lead.artist].filter(Boolean);
   const contact=[lead.email,lead.contact,lead.contact_method].filter(Boolean);
   const tracking=[lead.utm_source,lead.utm_medium,lead.utm_campaign].some(Boolean)
    ?`UTM ${lead.utm_source||'—'} / ${lead.utm_medium||'—'} / ${lead.utm_campaign||'—'}`:'';
   const origin=[tracking,lead.landing_referrer].filter(Boolean);
   const fallback=[lead.service,lead.party_size&&`${lead.party_size} 人`,lead.location].filter(Boolean).join(' · ');
   card.innerHTML=`
    <button type="button" data-more aria-expanded="false" aria-controls="lead-extra-${esc(lead.id)}">
     <span class="enquiry-heading">
      <strong>${esc(lead.name)}</strong>
      <span class="${lead.status==='pending'?'enquiry-pending':'enquiry-state'}">${esc(states[lead.status]||lead.status)}</span>
     </span>
     <span class="enquiry-preview"><span data-ai-label hidden>AI</span><span data-brief>${esc(fallback||(message?'查看客户留言':'客户未填写留言'))}</span></span>
     <span class="enquiry-date">${lead.event_date?`<time datetime="${esc(lead.event_date)}" aria-label="服务日期 ${esc(lead.event_date)}">${esc(lead.event_date)}</time>`:''}</span>
    </button>
    <div data-extra id="lead-extra-${esc(lead.id)}" hidden>
    <div class="enquiry-facts">${esc([lead.service,...facts].filter(Boolean).join(' · '))}</div>
    <div class="enquiry-time">${esc([channel,lead.first_contact_at&&receivedAt.format(new Date(lead.first_contact_at))].filter(Boolean).join(' · '))}</div>
    <div class="enquiry-actions" data-lead-conversion>
     <button type="button" data-convert class="auth-primary">${lead.booking_id?'查看关联订单':'转订单'}</button>
     ${lead.booking_id||lead.status==='lost'?'':'<button type="button" data-fail-lead aria-expanded="false">标记失败</button>'}
    </div>
    <div data-failure-fields hidden>
     <label>失败原因<select data-failure-reason><option value="">选择原因</option><option>未回复</option><option>拒绝</option><option>其他原因</option></select></label>
     <label data-failure-note-wrap hidden>具体原因<input data-failure-note maxlength="900"></label>
     <div class="w23-actions"><button type="button" data-confirm-failure>确认失败</button><button type="button" data-cancel-failure>取消</button></div>
    </div>
    <p role="status" data-quick-result></p>
    <div data-enquiry-message class="enquiry-message${message?'':' is-empty'}" aria-label="客户留言" dir="auto">${esc(message||'客户未填写留言')}</div>
     ${contact.length?`<p>${esc(contact.join(' · '))}</p>`:''}
     ${lead.notes?.trim()?`<p class="enquiry-history">历史备注　${esc(lead.notes)}</p>`:''}
     ${lead.lost_reason?`<p>未成交原因　${esc(lead.lost_reason)}</p>`:''}
     ${origin.length?`<p class="cloud-note">${esc(origin.join(' · '))}</p>`:''}
     <details class="enquiry-communication"><summary>沟通记录</summary><div data-communication></div></details>
     <details class="comm-lead-profile"><summary>客户资料与询盘进展</summary>${profile}</details>
    </div>`;
  }
  const form=card.querySelector('form'),msg=card.querySelector('[data-result]');
  const quickStatus=card.querySelector('[data-quick-result]');
  let pending=null,saving=false,searchVersion=0,saved=false,needsRefresh=false;
  if(!isNew){
   const more=card.querySelector('[data-more]'),extra=card.querySelector('[data-extra]');
   function showDetails(open){
    extra.hidden=!open;
    more.setAttribute('aria-expanded',String(open));
   }
   more.onclick=()=>showDetails(extra.hidden);
   if(showExtra)showDetails(true);
   const communication=card.querySelector('.enquiry-communication');
   communication.addEventListener('toggle',()=>{
    if(alive&&card.isConnected&&communication.open&&!panels.has(lead.id)){
     panels.set(lead.id,mountCommunicationPanel({root:card.querySelector('[data-communication]'),supabase,type:'lead',id:lead.id,onChange:onCommunicationChange}));
    }
   });
   card.querySelector('[data-convert]').onclick=()=>{
    if(!canLeave()){quickStatus.textContent='请先完成当前保存或处理未保存的沟通记录。';return;}
    lead.booking_id?onOpenBooking?.(lead.booking_id):onConvert?.(lead);
   };
   const fail=card.querySelector('[data-fail-lead]');
   const fields=card.querySelector('[data-failure-fields]');
   const reason=card.querySelector('[data-failure-reason]');
   const other=card.querySelector('[data-failure-note]');
   function showFailure(open){
    fields.hidden=!open;
    fail.setAttribute('aria-expanded',String(open));
    quickStatus.textContent='';
    if(open)reason.focus();
    else fail.focus();
   }
   if(fail){
    fail.onclick=()=>showFailure(fields.hidden);
    card.querySelector('[data-cancel-failure]').onclick=()=>showFailure(false);
    reason.onchange=()=>{other.parentElement.hidden=reason.value!=='其他原因';};
    card.querySelector('[data-confirm-failure]').onclick=()=>{
     const lostReason=reason.value==='其他原因'?other.value.trim():reason.value;
     if(!lostReason){quickStatus.textContent='请选择失败原因，选择其他原因时请填写具体原因。';return;}
     void save(lostReason);
    };
   }
  }
  const setResult=text=>{msg.textContent=text;if(quickStatus)quickStatus.textContent=text;};
  const lock=disabled=>{
   for(const control of form.elements)control.disabled=disabled;
   card.querySelectorAll('.enquiry-actions button,[data-failure-fields] :is(input,select,button)').forEach(el=>el.disabled=disabled);
  };
  if(isNew){
   const advanced=document.createElement('details');advanced.className='comm-lead-profile';advanced.innerHTML='<summary>补充日期、来源与负责人（可稍后填写）</summary>';
   const grid=document.createElement('div');grid.className='intake-fields';
   [...form.querySelector('.intake-fields').children].slice(4).forEach(el=>grid.append(el));advanced.append(grid);form.querySelector('.intake-fields').after(advanced);
   advanced.append(card.querySelector('[data-find-order]').parentElement,form.elements.bookingId.closest('label'),card.querySelector('[data-order-result]'));
  }
  const writeToken={};
  // Marking a lead lost must not confirm unrelated edits in the profile.
  const original=isNew?null:Object.fromEntries(new FormData(form));
  form.oninput=()=>form.elements.confirmed.checked=false;form.elements.confirmed.oninput=e=>e.stopPropagation();
  card.querySelector('[data-find-order]').onclick=async()=>{const mine=++searchVersion,query=card.querySelector('[data-order-query]').value.trim();try{const r=await intakeRpc(supabase,'sculpy_context',{p_booking_id:null,p_query:query,p_offset:0});if(!alive||!card.isConnected||mine!==searchVersion||saving||pending||saved||needsRefresh||card.querySelector('[data-order-query]').value.trim()!==query)return;form.elements.confirmed.checked=false;form.elements.bookingId.innerHTML='<option value="">未关联</option>'+r.bookings.filter(b=>['confirmed','completed'].includes(b.status)).map(b=>`<option value="${esc(b.id)}">${esc(b.order_number)} · ${esc(b.client)} · ${esc(b.service)} · ${esc(b.starts_at.slice(0,10))}</option>`).join('');card.querySelector('[data-order-result]').textContent='请选择对应合同（最多显示30条，必要时按单号细查）。';}catch(e){if(alive)card.querySelector('[data-order-result]').textContent=e.message;}};
  form.onsubmit=e=>{e.preventDefault();void save();};
  async function save(lostReason){
   if(saving||saved||needsRefresh||!alive)return;
   if(!pending){
    const values=lostReason?{...original,status:'lost',lostReason}:Object.fromEntries(new FormData(form));
    // The existing RPC requires reason and persists it in notes. Retain the stored text verbatim.
    const reason=lead.notes?.trim()?lead.notes:isNew?'手动新增询盘':values.status==='lost'?`标记失败：${values.lostReason||''}`:'更新询盘资料与进展';
    const payload={confirmed:true,reason,
     ...Object.fromEntries(['name','email','contact','service','serviceType','source','sourceDetail','status','lostReason'].map(k=>[k,values[k]||null])),
     quote:values.quote||null,eventDate:values.eventDate||null,owner:values.owner||null,lastContact:values.lastContact||null,
     firstContact:values.firstContact||null,bookingId:values.bookingId||null,details:values.details||'',
     ...(lead.id?{id:lead.id,revision:lead.revision}:{})};
    pending={p_request_id:crypto.randomUUID(),p_action:'save_lead',p_payload:payload};
   }
   saving=true;searchVersion++;writes.add(writeToken);lock(true);setResult('保存中…');try{
    const result=await intakeRpc(supabase,'sculpy_wedding_command',pending);
    pending=null;saved=true;saving=false;writes.delete(writeToken);
    if(!alive)return;
    setResult('询盘已保存。');
    void Promise.resolve().then(()=>onSaved?.()).catch(()=>{});
    if(isNew)$('[data-new]').replaceChildren();
    await load({focusId:result.leadId});
   }
   catch(error){
    if(!alive)return;
    const failure=cloudWriteFailure(error);
    if(failure==='refresh'){
     pending=null;needsRefresh=true;
     setResult(error.message+' 请刷新询盘，按最新权限和内容核对；本次未保存。');
    }else if(failure==='rejected'){
     pending=null;lock(false);form.elements.confirmed.checked=false;
     if(lostReason)card.querySelector('[data-confirm-failure]').textContent='确认失败';
     setResult(error.message);
    }else{
     const retry=lostReason?card.querySelector('[data-confirm-failure]'):form.querySelector('[data-save-lead]');
     retry.disabled=false;
     if(lostReason)retry.textContent='重试保存';
     setResult('未收到成功确认，请重试同一笔询盘。');
    }
   }
   finally{saving=false;if(!pending)writes.delete(writeToken);}
  }
 }
 $('[data-new-lead]').onclick=()=>{if(!canLeave()){$('[data-status]').textContent='请先完成或重试正在保存的询盘。';return;}renderForm($('[data-new]'));};$('[data-refresh]').onclick=()=>void load();$('[data-filter]').onchange=()=>void load();
 supabase.from('profiles').select('id,display_name,role,active').in('role',['owner','operations']).eq('active',true).then(({data})=>{if(alive){owners=data||[];void load();}}).catch(()=>{if(alive)void load();});
 return {canLeave,refresh:load,openNew(){if(canLeave()){renderForm($('[data-new]'));$('[data-new]').scrollIntoView({block:'start',behavior:'smooth'});}},async openLead(id){if(!canLeave())return false;$('[data-filter]').value='all';const found=await load({requestedLead:id});if(found===false)$('[data-status]').textContent='此询盘不存在或当前账号无权查看。';return found;},destroy(){alive=false;version++;clearTimeout(briefTimer);panels.forEach(p=>p.destroy());panels.clear();}};
}
