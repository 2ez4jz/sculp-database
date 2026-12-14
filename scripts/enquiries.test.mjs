import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {mountWebsiteEnquiries} from '../src/pages/login/enquiries.js';

const tick=()=>new Promise(resolve=>setTimeout(resolve,15));
function setup({uncertain=false,fields={}}={}){
 const dom=new JSDOM('<main></main>',{url:'https://fixture.test'});
 dom.window.HTMLElement.prototype.scrollIntoView=()=>{};
 const root=dom.window.document.querySelector('main');
 const lead={id:'59000000-0000-4000-8000-000000000001',revision:1,name:'Fixture customer',email:'customer@example.test',service:'Bridal',status:'pending',entry_channel:'website',first_contact_at:'2026-11-20T15:00:00Z',notes:'Existing note',details:'Original requirements',attribution_source:'instagram',...fields};
 const requests=[],converted=[],opened=[];
 const supabase={from(table){const filters=[];const q={select:()=>q,eq(k,v){filters.push([k,v]);return q;},in(k,v){filters.push([k,v]);return q;},order:()=>q,limit:()=>q,then(resolve){const rows=table==='profiles'?[]:[lead].filter(l=>filters.every(([k,v])=>k==='is_test'||(Array.isArray(v)?v.includes(l[k]):l[k]===v)));return Promise.resolve({data:structuredClone(rows)}).then(resolve);}};return q;},rpc:async(name,args)=>{
  assert.equal(name,'sculpy_wedding_command');requests.push(structuredClone(args));
  Object.assign(lead,{notes:args.p_payload.reason,status:args.p_payload.status,lost_reason:args.p_payload.lostReason,revision:2});
  if(uncertain){uncertain=false;throw Error('Lost acknowledgment');}
  return {data:{leadId:lead.id,revision:2}};
 }};
 const app=mountWebsiteEnquiries({root,supabase,onConvert:l=>converted.push(l),onOpenBooking:id=>opened.push(id)});
 return {root,lead,requests,converted,opened,app,dom,close(){app.destroy();dom.window.close();}};
}

test('list shows the unmodified message safely outside details, with conversion and no notes editor',async()=>{
 const original='First line\n<img src=x onerror="fail()"> & <b>hello</b>\n'+'a'.repeat(3000);
 const x=setup({fields:{original_details:original,location:'Venue & Co',party_size:4}});try{
  await tick();
  const card=x.root.querySelector('[data-lead-id]');
  const message=card.querySelector('[data-enquiry-message]');
  assert.equal(message.textContent,original);
  assert.equal(message.closest('details,[hidden]'),null);
  assert.equal(message.querySelector('img,b'),null);
  assert.match(card.querySelector('.enquiry-facts').textContent,/Venue & Co · 4 人/);
  assert.equal(card.querySelector('[data-quick-notes],[data-save-notes],[name=reason]'),null);
  assert.equal(card.querySelector('[data-extra]').hidden,true);
  assert.equal(card.querySelector('.enquiry-communication').open,false);
  assert.equal(card.querySelector('.comm-lead-profile').open,false);
  const convert=card.querySelector('[data-convert]');
  assert.equal(convert.closest('details,[hidden]'),null);
  convert.click();assert.deepEqual(x.converted,[x.lead]);
  card.querySelector('[data-more]').click();
  assert.equal(card.querySelector('[data-extra]').hidden,false);
  assert.match(card.querySelector('.enquiry-history').textContent,/Existing note/);
  assert.equal(x.requests.length,0);
 }finally{x.close();}
});

test('message falls back to requirements, never to staff notes; linked leads open the booking',async()=>{
 const x=setup({fields:{original_details:'  ',booking_id:'linked'}});try{
  await tick();
  assert.equal(x.root.querySelector('[data-enquiry-message]').textContent,x.lead.details);
  x.root.querySelector('[data-convert]').click();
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
  x.root.querySelector('input[name=email]').value='unconfirmed@example.test';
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
  await tick();x.root.querySelector('[data-fail-lead]').click();
  x.root.querySelector('[data-failure-reason]').value='未回复';
  x.root.querySelector('[data-confirm-failure]').click();await tick();
  assert.equal(x.app.canLeave(),false);
  assert.equal(x.root.querySelector('[data-convert]').disabled,true);
  assert.equal(x.requests[0].p_payload.reason,'标记失败：未回复');
  x.root.querySelector('[data-confirm-failure]').click();await tick();
  assert.deepEqual(x.requests[0],x.requests[1]);assert.equal(x.app.canLeave(),true);
 }finally{x.close();}
});
