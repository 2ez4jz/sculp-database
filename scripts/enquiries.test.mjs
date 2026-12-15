import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountWebsiteEnquiries} from '../src/pages/login/enquiries.js';

const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
function setup({uncertain=false,fields={},getBrief=async()=>({data:[]})}={}){
 const dom=new JSDOM('<main></main>',{url:'https://fixture.test'});
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const root=dom.window.document.querySelector('main');
 const lead={id:'59000000-0000-4000-8000-000000000001',revision:1,name:'Fixture customer',email:'customer@example.test',service:'Bridal',status:'pending',entry_channel:'website',first_contact_at:'2026-11-20T15:00:00Z',notes:'Existing note',details:'Original requirements',attribution_source:'instagram',...fields};
 const requests=[],converted=[],opened=[];
 const supabase={from(table){const filters=[];const q={select:()=>q,eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},order:()=>q,limit:()=>q,then(resolve,reject){if(table==='enquiry_ai_briefs')return getBrief(lead).then(resolve,reject);const rows=table==='profiles'?[]:[lead].filter(l=>filters.every(([k,v])=>k==='is_test'||(Array.isArray(v)?v.includes(l[k]):l[k]===v)));return Promise.resolve({data:structuredClone(rows)}).then(resolve);}};return q;},rpc:async(name,args)=>{
  assert.equal(name,'sculpy_wedding_command');requests.push(structuredClone(args));
  Object.assign(lead,{notes:args.p_payload.reason,status:args.p_payload.status,lost_reason:args.p_payload.lostReason,revision:2});
  if(uncertain){uncertain=false;throw Error('Lost acknowledgment');}
  return {data:{leadId:lead.id,revision:2}};
 }};
 const app=mountWebsiteEnquiries({root,supabase,onConvert:l=>converted.push(l),onOpenBooking:id=>opened.push(id)});
 return {root,lead,requests,converted,opened,app,dom,close(){app.destroy();dom.window.close();}};
}

test('name toggles a short AI preview and unmodified message, with conversion and no notes editor',async()=>{
 const original='First line\n<img src=x onerror="fail()"> & <b>hello</b>\n'+'a'.repeat(3000);
 const x=setup({fields:{original_details:original,location:'Venue & Co',party_size:4},
  getBrief:async l=>({data:[{enquiry_id:l.id,state:'ready',brief:'四人妆发 · 询价 <script>test</script>'}]})});try{
  await tick();
  const card=x.root.querySelector('[data-lead-id]');
  const message=card.querySelector('[data-enquiry-message]');
  assert.equal(message.textContent,original);
  const title=card.querySelector('button[data-more]');
  assert.equal(title.querySelector('strong').textContent,x.lead.name);
  assert.equal(title.getAttribute('aria-expanded'),'false');
  assert.equal(title.querySelector('[data-ai-label]').hidden,false);
  assert.equal(title.querySelector('[data-brief]').textContent,'四人妆发 · 询价 <script>test</script>');
  assert.equal(title.querySelector('script'),null);
  assert(!title.textContent.includes('First line'));
  assert.equal(message.closest('[hidden]'),card.querySelector('[data-extra]'));
  assert.equal(message.querySelector('img,b'),null);
  assert.match(card.querySelector('.enquiry-facts').textContent,/Venue & Co · 4 人/);
  assert.equal(card.querySelector('[data-quick-notes],[data-save-notes],[name=reason]'),null);
  assert.equal(card.querySelector('[data-extra]').hidden,true);
  assert.equal(card.querySelector('.enquiry-communication').open,false);
  assert.equal(card.querySelector('.comm-lead-profile').open,false);
  const convert=card.querySelector('[data-convert]');
  assert(convert.closest('[hidden]'));
  title.click();
  assert.equal(title.getAttribute('aria-expanded'),'true');
  assert.equal(convert.closest('[hidden]'),null);
  convert.click();assert.deepEqual(x.converted,[x.lead]);
  assert.equal(x.converted[0].original_details,original);
  assert.equal(card.querySelector('[data-extra]').hidden,false);
  assert.match(card.querySelector('.enquiry-history').textContent,/Existing note/);
  title.click();assert.equal(card.querySelector('[data-extra]').hidden,true);
  assert.equal(x.requests.length,0);
 }finally{x.close();}
});

test('message falls back to requirements, never to staff notes; linked leads open the booking',async()=>{
 const x=setup({fields:{original_details:'  ',booking_id:'linked'}});try{
  await tick();
  assert.equal(x.root.querySelector('[data-enquiry-message]').textContent,x.lead.details);
  x.root.querySelector('[data-more]').click();x.root.querySelector('[data-convert]').click();
  assert.deepEqual(x.opened,['linked']);assert.equal(x.converted.length,0);
  assert.equal(x.root.querySelector('[data-fail-lead]'),null);
  x.lead.details='';
  assert.equal(await x.app.openLead(x.lead.id),true);
  assert.equal(x.root.querySelector('[data-extra]').hidden,false);
  assert.equal(x.root.querySelector('[data-enquiry-message]').textContent,'客户未填写留言');
  assert.equal(x.requests.length,0);
 }finally{x.close();}
});

test('manual enquiries capture the customer message and require confirmation without asking for notes',async()=>{
 const x=setup();try{
  await tick();x.app.openNew();
  const form=x.root.querySelector('[data-new] form');
  assert.equal(form.querySelector('[name=reason]'),null);
  form.elements.name.value='Manual lead';form.elements.contact.value='fixture';
  form.elements.details.value='Sunday afternoon';
  form.requestSubmit();assert.equal(x.requests.length,0);
  form.elements.confirmed.checked=true;form.requestSubmit();await tick();
  assert.equal(x.requests[0].p_payload.details,'Sunday afternoon');
  assert.equal(x.requests[0].p_payload.reason,'手动新增询盘');
 }finally{x.close();}
});

test('profile changes retain existing notes verbatim and still need confirmation',async()=>{
 const x=setup({fields:{notes:'  Existing note\nSecond line  '}});try{
  await tick();
  const form=x.root.querySelector('.comm-lead-profile form');
  form.elements.status.value='qualified';form.requestSubmit();assert.equal(x.requests.length,0);
  form.elements.confirmed.checked=true;form.requestSubmit();await tick();
  assert.equal(x.requests[0].p_payload.status,'qualified');
  assert.equal(x.requests[0].p_payload.reason,'  Existing note\nSecond line  ');
 }finally{x.close();}
});

test('failure requires an explicit reason and does not overwrite notes or submit other edits',async()=>{
 const x=setup();try{
  await tick();
  x.root.querySelector('[data-more]').click();x.root.querySelector('input[name=email]').value='unconfirmed@example.test';
  x.root.querySelector('[data-fail-lead]').click();x.root.querySelector('[data-confirm-failure]').click();
  assert.equal(x.requests.length,0);
  const reason=x.root.querySelector('[data-failure-reason]');reason.value='其他原因';reason.dispatchEvent(new x.dom.window.Event('change'));
  x.root.querySelector('[data-confirm-failure]').click();assert.equal(x.requests.length,0);
  x.root.querySelector('[data-failure-note]').value='Schedule unavailable';
  x.root.querySelector('[data-confirm-failure]').click();await tick();
  assert.equal(x.requests[0].p_payload.status,'lost');assert.equal(x.requests[0].p_payload.lostReason,'Schedule unavailable');
  assert.equal(x.requests[0].p_payload.email,'customer@example.test');
  assert.equal(x.lead.notes,'Existing note');
 }finally{x.close();}
});

test('lost failure acknowledgment can be retried from the list with the same request',async()=>{
 const x=setup({uncertain:true,fields:{notes:null}});try{
  await tick();x.root.querySelector('[data-more]').click();x.root.querySelector('[data-fail-lead]').click();
  x.root.querySelector('[data-failure-reason]').value='未回复';
  x.root.querySelector('[data-confirm-failure]').click();await tick();
  assert.equal(x.app.canLeave(),false);
  assert.equal(x.root.querySelector('[data-convert]').disabled,true);
  assert.equal(x.requests[0].p_payload.reason,'标记失败：未回复');
  x.root.querySelector('[data-confirm-failure]').click();await tick();
  assert.deepEqual(x.requests[0],x.requests[1]);assert.equal(x.app.canLeave(),true);
 }finally{x.close();}
});

test('missing summaries show saved facts with no AI label, and details stay available',async()=>{
 const x=setup({fields:{location:'Toronto',party_size:3},getBrief:async()=>{throw Error('offline');}});try{
  await tick();assert.equal(x.root.querySelector('[data-ai-label]').hidden,true);
  assert.equal(x.root.querySelector('[data-brief]').textContent,'Bridal · 3 人 · Toronto');
  x.root.querySelector('[data-more]').click();
  assert.equal(x.root.querySelector('[data-enquiry-message]').textContent,x.lead.details);
  assert.equal(x.root.querySelector('[data-extra]').hidden,false);
 }finally{x.close();}
});

test('a stale summary cannot replace a refreshed result, and arriving text preserves the open profile',async()=>{
 const resolvers=[];
 const x=setup({getBrief:()=>new Promise(resolve=>resolvers.push(resolve))});try{
  await tick();await x.app.refresh();await tick();
  x.root.querySelector('[data-more]').click();
  const input=x.root.querySelector('input[name=contact]');input.value='unconfirmed change';
  const response=brief=>({data:[{enquiry_id:x.lead.id,state:'ready',brief}]});
  resolvers[1](response('新摘要'));await tick();resolvers[0](response('过时摘要'));await tick();
  assert.equal(x.root.querySelector('[data-brief]').textContent,'新摘要');
  assert.equal(x.root.querySelector('[data-extra]').hidden,false);
  assert.equal(x.root.querySelector('input[name=contact]').value,'unconfirmed change');
 }finally{x.close();}
});
