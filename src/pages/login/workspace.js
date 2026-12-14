import {mountPersonalSchedule,canManagePersonalSchedule} from './personal-schedule.js?v=calendar-review-20261129';
import {mountEmailCenter} from './gmail.js?v=gmail-setup-20261112';
import {mountCommunicationPanel} from '../../components/communication/panel.js?v=communication-drop-box-20261102';
import {mountBookingBusiness} from './booking-business.js?v=cloud-write-20261022';
import {mountWeddingDashboard} from './wedding-dashboard.js?v=23';
import { mountWebsiteEnquiries } from './enquiries.js?v=enquiry-message-20261214';
import { mountCloudIntake } from './intake.js?v=24';
import { mountOrderEditor } from './order-editor.js?v=cloud-write-20261022';
import { mountMonthlyReport } from './monthly-report.js';
import { createChatPanel } from "../../components/chat/panel.js?v=team-20261121";
import { cloudChatAdapter } from "../../services/chat.js?v=team-20261121";
import {mountOsFoundation} from './os-foundation.js?v=shared-work-20261121';
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function mountCloudWorkspace({ root, supabase, profile, onPageChange }) {
  const businessAdmin = ["operations", "owner"].includes(profile.role);
  let destroyed = false,
    version = 0,
    offset = 0,
    current = { id: "global", label: "全局工作助手" };
  const panel = createChatPanel({
    adapter: cloudChatAdapter(supabase, profile),
    getScope: () => current,
    onReference: (id) => { void openOrder(id).catch(()=>{}); },
  });
  root.innerHTML = `<div class="cloud-workspace-actions">${businessAdmin?'<button type="button" class="auth-primary" data-new-booking>新建订单</button>':''}<button class="auth-secondary" data-global>与 Sculpy 聊一聊 ↗</button></div><div class="comm-inbox" hidden><h3>待整理沟通</h3><p class="cloud-note">集中处理最新的沟通记录，核对后整理归档。</p><div class="comm-inbox-list" data-inbox></div></div><div data-intake-root></div><section data-order-detail hidden></section><section class="cloud-orders" data-orders-section><h3>我的订单</h3><p class="cloud-note">查看服务安排、客户需求与沟通记录。</p><form data-search><input aria-label="搜索云端订单" placeholder="单号、客户、日期、场地或化妆师"><button class="auth-secondary">查找订单</button></form><p data-order-status role="status"></p><div data-orders></div><div><button data-prev>上一页</button> <button data-next>下一页</button></div></section>${["operations", "owner"].includes(profile.role) ? '<details class="company-rules"><summary>公司角色与工作规则</summary><p class="cloud-note">所有人的对话都会读取；请勿填写密码或限制共享的资料。</p><textarea maxlength="8000" aria-label="公司角色与工作规则"></textarea><button data-save-rules>保存公司规则</button><p data-rules-status role="status"></p></details>' : ""}`;
  const $ = (s) => root.querySelector(s);
  $("[data-global]").onclick = () => {
    current = { id: "global", label: "全局工作助手" };
    panel.open();
  };
  const osRoot = document.createElement('div');
  let foundation=null,emailCenter=null,orderEmails=null,personalSchedule=null;
  const personalRoot=document.createElement('section');
  if(canManagePersonalSchedule(profile)){
    root.append(personalRoot);
    personalSchedule=mountPersonalSchedule({root:personalRoot,supabase,profile,onWorkTask:openPlannerTask,onMarketing:openPlannerMarketing,onWorkChange:()=>foundation?.refresh()});
  }
  if(businessAdmin)root.prepend(osRoot);
  const reportRoot = document.createElement('section');
  let report = null, editor = null, business = null, communication = null;
  if (businessAdmin) {
    $('[data-orders-section]').after(reportRoot);
    report = mountWeddingDashboard({root:reportRoot,supabase});
  }
  const enquiriesRoot=document.createElement('div');
  let enquiries=null;
  if(businessAdmin){$('.cloud-workspace-actions').after(enquiriesRoot);enquiries=mountWebsiteEnquiries({root:enquiriesRoot,supabase,onConvert:lead=>newOrder({lead}),onOpenBooking:id=>void openOrder(id).catch(()=>{}),onCommunicationChange:refreshInbox,onSaved:()=>foundation?.refresh()});
    const quick=document.createElement('button');quick.type='button';quick.className='auth-primary';quick.dataset.quickLead='';quick.textContent='新建客户询盘';quick.onclick=()=>{if(showPage('crm'))enquiries.openNew();};$('.cloud-workspace-actions').prepend(quick);void refreshInbox();}
  const canLeave=()=>[editor,business,intake,enquiries,communication,foundation,emailCenter,orderEmails,personalSchedule].every(part=>!part?.canLeave||part.canLeave());
  const beforeUnload=event=>{if(!canLeave()){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',beforeUnload);
  let detailVersion = 0;
  async function openOrder(id) {
    if ((editor && !editor.canLeave()) || (business && !business.canLeave()) || (communication && !communication.canLeave()) || (foundation && !foundation.canLeave()) || (emailCenter && !emailCenter.canLeave()) || (orderEmails && !orderEmails.canLeave())) {
      const status = business && !business.canLeave()?root.querySelector('[data-business-status]'):root.querySelector('[data-edit-status]');
      if(status)status.textContent='修改仍在保存或尚未收到确认，请先重试同一笔修改。';
      return;
    }
    if(!showPage('orders'))return;
    orderEmails?.destroy();orderEmails=null;
    editor?.destroy(); editor=null; business?.destroy();business=null;communication?.destroy();communication=null;
    const mine = ++detailVersion;
    const detail = $("[data-order-detail]");
    detail.hidden = false;
    detail.textContent = "正在重新读取订单…";
    const {data,error} = await supabase.rpc("sculpy_order_detail", {p_booking_id:id});
    if(destroyed || mine !== detailVersion) return;
    if(error || !data?.bookings?.length){detail.textContent="订单读取失败或权限已变化，请重新查询。";throw Error("Order read failed");}
    const b=data.bookings[0];
    current={id,label:(b.order_number?b.order_number+" · ":"")+b.client+" · "+b.service};
    detail.innerHTML=`<h3>${esc(b.order_number)} · ${esc(b.client)} · ${esc(b.service)}</h3><p>${esc(new Date(b.starts_at).toLocaleString('zh-CN',{timeZone:'America/Toronto'}))} · 多伦多时间</p><p>${esc(b.venue||'地点待定')} · ${esc(b.artists.join(' / ')||'人员待定')}</p><p>服务需求：${esc(b.service_details||'待补充')}</p>${['operations','owner'].includes(profile.role)?`<p>预算：${b.budget_cad==null?'未填写':esc(b.budget_cad)+' CAD'} · 成交价：${b.price_cad==null?'未确定':esc(b.price_cad)+' CAD'}</p>`:''}<p>状态：${esc({inquiry:'待确认需求',confirmed:'已确认',completed:'已完成',cancelled:'已取消'}[b.status]||b.status)}</p>${data.intake?`<details><summary>查看原始记录与时间</summary><p>录入：${esc(new Date(data.intake.recordedAt).toLocaleString('zh-CN'))} · 保存：${esc(new Date(data.intake.savedAt).toLocaleString('zh-CN'))}</p><pre>${esc(data.intake.rawText)}</pre></details>`:''}<button type="button" data-discuss>与 Sculpy 讨论这笔订单</button>`;
    detail.querySelector('[data-discuss]').onclick=()=>{current={id,label:(b.order_number?b.order_number+" · ":"")+b.client+" · "+b.service};panel.open()};
    if(businessAdmin){const task=document.createElement('button');task.type='button';task.textContent='为此订单添加任务';task.onclick=()=>foundation?.openTask({bookingId:id,label:(b.order_number||'')+' · '+b.client});detail.append(task);}
    if(businessAdmin){const emailRoot=document.createElement('div');detail.append(emailRoot);orderEmails=mountEmailCenter({root:emailRoot,supabase,bookingId:id,onTask:x=>foundation?.openTask(x),onClient:openClientEmails});const commRoot=document.createElement('div');detail.append(commRoot);communication=mountCommunicationPanel({root:commRoot,supabase,type:'booking',id,onChange:refreshInbox});}
    detail.scrollIntoView({block:'start',behavior:'smooth'});
    if(businessAdmin && data.edit) {
      const businessRoot=document.createElement('div');detail.append(businessRoot);
      business=mountBookingBusiness({root:businessRoot,supabase,bookingId:id,onSaved:async savedId=>{business?.destroy();business=null;await load();await openOrder(savedId);void report?.refresh();void foundation?.refresh();}});
      const editRoot=document.createElement('div');detail.append(editRoot);
      editor=mountOrderEditor({root:editRoot,supabase,bookingId:id,edit:data.edit,
        onSaved:async savedId=>{await load();await openOrder(savedId);void foundation?.refresh();}});
    }
  }
  const intake = ["operations","owner"].includes(profile.role) ? mountCloudIntake({root:$("[data-intake-root]"),supabase,onSaved:async id=>{await load();await openOrder(id);void enquiries?.refresh();void refreshInbox();void foundation?.refresh();void foundation?.refreshClients();}}) : null;
  function newOrder(options) {
    if(showPage('orders')) intake.open(options);
  }
  function showLead(id) {
    if(showPage('crm')) void enquiries.openLead(id);
  }
  if (businessAdmin) $("[data-new-booking]").onclick = () => newOrder();
  if(businessAdmin)foundation=mountOsFoundation({root:osRoot,supabase,profile,
    onOrder:id=>void openOrder(id).catch(()=>{}),
    onLead:showLead,
    onNewOrder:()=>newOrder(),onClientEmails:openClientEmails,
    onNavigate:showPage,
  });
  if(businessAdmin){const note=document.createElement('p');note.className='cloud-note';note.textContent='沟通中心：询盘和订单的沟通记录已接入。外部邮件尚未接入。';$('.comm-inbox h3').after(note);}
  const emailRoot=document.createElement('div');emailRoot.dataset.gmailCenter='';
  function openClientEmails(id){if(!canLeave())return;showPage('communications');emailCenter?.destroy();emailCenter=mountEmailCenter({root:emailRoot,supabase,clientId:id,onTask:x=>foundation?.openTask(x),onClient:openClientEmails});emailRoot.scrollIntoView({block:'start'});}
  if(businessAdmin){root.append(emailRoot);emailCenter=mountEmailCenter({root:emailRoot,supabase,onTask:x=>foundation?.openTask(x),onClient:openClientEmails});}
  // Page isolation: hidden categories remain mounted (and retain their state), but
  // are never reachable by scrolling down from the currently selected section.
  let activePage='dashboard';
  const pageGroups={
    dashboard:[osRoot.querySelector('[data-os-home]'),$('.cloud-workspace-actions')],
    crm:[osRoot.querySelector('[data-os-clients]'),enquiriesRoot],
    orders:[$('[data-orders-section]'),$('[data-order-detail]'),$('[data-intake-root]')],
    calendar:[osRoot.querySelector('[data-os-calendar]')],
    personal:personalSchedule?[personalRoot]:[],
    communications:[$('.comm-inbox'),emailRoot],
    finance:[reportRoot],marketing:[osRoot.querySelector('[data-os-marketing]')],
    ai:[],settings:[],
  };
  const aiPage=document.createElement('section');aiPage.className='cloud-orders';aiPage.innerHTML='<h3>AI 分析与助手</h3><p class="cloud-note">与 Sculpy 讨论工作室运营、订单和获客。</p>';
  const aiButton=$('[data-global]');if(aiButton)aiPage.append(aiButton);
  root.append(aiPage);pageGroups.ai.push(aiPage);
  const companyRules=$('.company-rules');if(companyRules)pageGroups.settings.push(companyRules);
  const allPages=[...new Set(Object.values(pageGroups).flat().filter(Boolean))];
  function openPlannerTask(task){
    if(!showPage('calendar'))return false;
    foundation.openTaskEditor(task);
    return true;
  }
  function openPlannerMarketing(id){
    if(!showPage('marketing'))return false;
    foundation.openMarketingPost(id);
    return true;
  }
  function showPage(page,{refreshPersonal=true}={}){
    if(!pageGroups[page]||(page==='personal'&&!personalSchedule)||!canLeave())return false;
    activePage=page;
    if(page==='marketing'&&pageGroups.marketing[0]){pageGroups.marketing[0].hidden=false;void foundation?.refreshMarketing();}
    for(const element of allPages)element.classList.toggle('workspace-page-inactive',!pageGroups[page].includes(element));
    if(page==='personal'&&refreshPersonal)void personalSchedule?.refresh();
    else personalSchedule?.closeCalendar();
    onPageChange?.(page);
    return true;
  }
  let initialPage = businessAdmin ? 'dashboard' : 'orders';
  if (personalSchedule) initialPage = 'personal';
  showPage(initialPage);
  async function refreshInbox(){
    if(!businessAdmin||destroyed)return;
    try{const {data,error}=await supabase.rpc('sculpy_communication_inbox',{});
    if(destroyed)return;const host=$('[data-inbox]');host.parentElement.hidden=false;
    if(error||!Array.isArray(data)){host.textContent='待整理列表暂时无法读取，请稍后刷新。';return;}
    host.innerHTML=data.length?data.map(x=>`<button type="button" data-inbox-id="${esc(x.id)}" data-inbox-type="${esc(x.type)}">${esc(x.label)} · ${x.pending} 条待整理 ↗</button>`).join(''):'<p class="cloud-note">暂无待整理记录。可以从客户询盘或订单详情留下第一条沟通。</p>';
    host.querySelectorAll('button').forEach(b=>b.onclick=()=>b.dataset.inboxType==='lead'?showLead(b.dataset.inboxId):void openOrder(b.dataset.inboxId).catch(()=>{}));
    }catch{if(!destroyed){$('[data-inbox]').parentElement.hidden=false;$('[data-inbox]').textContent='待整理列表暂时无法读取，请稍后刷新。';}}
  }
  async function load() {
    const mine = ++version;
    $("[data-order-status]").textContent = "正在加载订单…";
    const { data, error } = await supabase.rpc("sculpy_context", {
      p_booking_id: null,
      p_query: $("[data-search] input").value.trim(),
      p_offset: offset,
    });
    if (destroyed || mine !== version) return;
    if (error) {
      $("[data-order-status]").textContent = "订单读取失败，请稍后重试。";
      return;
    }
    $("[data-order-status]").textContent = data.total
      ? `找到 ${data.total} 个订单`
      : "暂无可查看的云端订单。管理员需要先录入订单并分配化妆师。";
    $("[data-orders]").innerHTML = data.bookings
      .map(
        (b) =>
          `<button class="cloud-order" data-booking="${esc(b.id)}"><strong>${esc(b.order_number)} · ${esc(b.client)} · ${esc(b.service || "服务待定")}</strong><small>${esc(new Date(b.starts_at).toLocaleString("zh-CN", { timeZone: "America/Toronto" }))} · ${esc(b.venue || "地点待定")}</small><small>${esc(b.artists.join(" / ") || "人员待定")} · 点击查看与讨论 ↗</small></button>`,
      )
      .join("");
    $("[data-prev]").disabled = offset === 0;
    $("[data-next]").disabled = offset + 30 >= data.total;
    root.querySelectorAll("[data-booking]").forEach(
      (button) =>
        (button.onclick = () => {
          void openOrder(button.dataset.booking).catch(()=>{});
        }),
    );
  }
  $("[data-search]").onsubmit = (e) => {
    e.preventDefault();
    offset = 0;
    void load().catch(() => { if(!destroyed) $("[data-order-status]").textContent="网络异常，请重新查询。"; });
  };
  $("[data-prev]").onclick = () => {
    offset = Math.max(0, offset - 30);
    void load().catch(() => { if(!destroyed) $("[data-order-status]").textContent="网络异常，请重新查询。"; });
  };
  $("[data-next]").onclick = () => {
    offset += 30;
    void load().catch(() => { if(!destroyed) $("[data-order-status]").textContent="网络异常，请重新查询。"; });
  };
  if ($(".company-rules")) {
    supabase
      .from("sculpy_company_rules")
      .select("content")
      .eq("id", true)
      .single()
      .then(({ data, error }) => {
        if (destroyed) return;
        if (error) $("[data-rules-status]").textContent = "公司规则读取失败。";
        else $(".company-rules textarea").value = data.content;
      });
    $("[data-save-rules]").onclick = async () => {
      const button = $("[data-save-rules]");
      button.disabled = true;
      const { data, error } = await supabase
        .from("sculpy_company_rules")
        .update({
          content: $(".company-rules textarea").value,
          updated_at: new Date().toISOString(),
        })
        .eq("id", true)
        .select("id");
      if (destroyed) return;
      $("[data-rules-status]").textContent =
        error || !data?.length
          ? "保存失败，请重试。"
          : "已保存，下次对话开始使用。";
      button.disabled = false;
    };
  }
  void load().catch(() => {
    if (!destroyed)
      $("[data-order-status]").textContent = "网络异常，请重新查询。";
  });
  return {
    canLeave,
    async openNotificationTarget(target){
      if(!target||!['lead','booking','marketing','itinerary','agenda_mention'].includes(target.type))throw Error('无效通知目标');
      if(!canLeave())throw Error('请先完成当前保存');
      if(target.type==='itinerary'||target.type==='agenda_mention'){
        if(!personalSchedule||!showPage('personal',{refreshPersonal:false})||!await personalSchedule.openReminder(target))throw Error('该行程目前不可查看');
      }else if(target.type==='marketing'){
        if(!businessAdmin||!Number.isInteger(target.postId)||target.postId<1||target.postId>24)throw Error('社媒任务不可查看');
        showPage('marketing');
        foundation?.openMarketingPost(target.postId);
      }else if(target.type==='lead'){
        showPage('crm');
        if(!enquiries||await enquiries.openLead(target.id)===false)throw Error('询盘当前不可查看');
      }else{showPage('orders');await openOrder(target.id);}
    },
    showPage,
    destroy() {
      destroyed = true;
      window.removeEventListener('beforeunload',beforeUnload);
      version++;
      detailVersion++;
      enquiries?.destroy();
      intake?.destroy();
      editor?.destroy();
      business?.destroy();
      communication?.destroy();
      foundation?.destroy();emailCenter?.destroy();orderEmails?.destroy();personalSchedule?.destroy();
      report?.destroy();
      panel.destroy();
    },
  };
}
