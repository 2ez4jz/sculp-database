import test from 'node:test';import assert from 'node:assert/strict';import webpush from 'web-push';
import {createDatabase} from './support/cloud-database.mjs';
const id=n=>`35000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const role=async(db,r)=>db.exec('reset role;set role '+r);
const api=async(db,n,action,data={})=>{await role(db,'service_role');return (await db.query('select sculpy_push_api($1,$2,$3,$4) d',[action,id(n),id(n+100),data])).rows[0].d;};
const server=async(db,action,data={})=>{await role(db,'service_role');return (await db.query('select sculpy_push_server($1,$2) d',[action,data])).rows[0].d;};
async function fixture(db){
 await db.exec("set time zone 'America/Toronto'");
 await db.exec(`create schema vault;create table vault.secrets(id uuid primary key default gen_random_uuid(),decrypted_secret text,name text);
 create view vault.decrypted_secrets as select * from vault.secrets;
 create function vault.create_secret(secret text,name text,description text default '') returns uuid language plpgsql as $$declare x uuid;begin insert into vault.secrets(decrypted_secret,name) values(secret,name) returning id into x;return x;end$$;`);
 const worker=(await db.query("select vault.create_secret($1,'fictional-worker','fixture') id",['a'.repeat(64)])).rows[0].id;
 await db.query('update sculpy_private.push_config set worker_secret_id=$1 where id',[worker]);
 for(const [n,r] of [[1,'operations'],[2,'owner'],[3,'artist'],[4,'read_only']]){
  await db.query('insert into auth.users(id) values($1)',[id(n)]);
  await db.query('insert into profiles(id,display_name,role) values($1,$2,$3)',[id(n),`Fictional Push User ${n}`,r]);
  await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[id(n+100),id(n)]);
 }
 const keys=webpush.generateVAPIDKeys();await server(db,'identity',keys);
 await api(db,1,'global',{enabled:true,overdueHours:24,repeatHours:0});
 for(const n of [1,2,3]){
  await api(db,n,'state');await api(db,n,'subscribe',{subscription:{endpoint:`https://fcm.googleapis.com/fcm/send/FICTIONAL-${n}`,keys:{p256dh:'B'.repeat(87),auth:'C'.repeat(22)}},label:'Fictional browser'});
 }
 return keys;
}
async function lead(db,n){
 await role(db,'service_role');
 const payload={submission_id:id(n),name:'Fictional Private Client',email:`push${n}@example.test`,service:'Bridal',location:'Fictional private address',event_date:'2027-08-01',party_size:1,details:'Fictional private customer notes'};
 await db.query('select sculpy_submit_website_enquiry($1,$2)',[payload,'a'.repeat(64)]);
 await role(db,'postgres');const row=(await db.query('select id from website_enquiries where submission_id=$1',[id(n)])).rows[0];return {payload,id:row.id};
}
test('push queue: private APIs, explicit opt-in, website dedupe, generic payloads, retry leases, reminders and session/role revocation',async()=>{
 const db=await createDatabase();try{
  const keys=await fixture(db);
  assert(!(await server(db,'authorize_worker',{key:'b'.repeat(64)})).authorized);assert((await server(db,'authorize_worker',{key:'a'.repeat(64)})).authorized);
  await role(db,'authenticated');
  await assert.rejects(()=>db.query("select sculpy_push_api('state',$1,$2,'{}')",[id(1),id(101)]),e=>e.code==='42501');
  await assert.rejects(()=>db.query('select * from sculpy_private.push_devices'),e=>e.code==='42501');
  await role(db,'anon');await assert.rejects(()=>db.query("select sculpy_push_server('claim','{}')"),e=>e.code==='42501');
  const state=await api(db,1,'state');assert(state.preferences.enabled);assert.equal(state.publicKey,keys.publicKey);
  assert(!JSON.stringify(state).includes(keys.privateKey));assert(!JSON.stringify(state).includes('endpoint'));assert(!('quiet_start' in state.preferences));
  await assert.rejects(()=>api(db,2,'global',{enabled:true,overdueHours:1,repeatHours:0}),e=>e.code==='42501');
  const enquiry=await lead(db,201);
  await role(db,'service_role');await db.query('select sculpy_submit_website_enquiry($1,$2)',[enquiry.payload,'a'.repeat(64)]);
  await role(db,'postgres');
  assert.equal((await db.query("select count(*)::int n from sculpy_private.push_notifications where kind='new_enquiry'")).rows[0].n,2);
  assert.equal((await db.query('select count(*)::int n from sculpy_private.push_notifications where recipient_id=$1',[id(3)])).rows[0].n,0);
  let batch=await server(db,'claim');assert.equal(batch.items.length,2);
  const prepared=await server(db,'prepare',batch.items[0]);assert.equal(prepared.notification.title,'收到新的婚礼询盘');
  assert.deepEqual(Object.keys(prepared.notification).sort(),['body','id','kind','title']);assert(!JSON.stringify(prepared.notification).includes('Private'));
  await server(db,'finish',{...batch.items[0],result:'accepted',code:'http_201'});
  const old=batch.items[1];await server(db,'finish',{...old,result:'retry',code:'http_503',retryAfter:60});
  await role(db,'postgres');await db.query("update sculpy_private.push_deliveries set next_attempt_at=now()-interval '1 second' where id=$1",[old.id]);
  batch=await server(db,'claim');assert.equal(batch.items.length,1);assert.notEqual(batch.items[0].lease,old.lease);
  assert((await server(db,'finish',{...old,result:'accepted',code:'http_201'})).ignored);
  await server(db,'finish',{...batch.items[0],result:'accepted',code:'http_201'});
  await role(db,'postgres');await db.query("update website_enquiries set first_contact_at=now()-interval '23 hours',handled_by=$2 where id=$1",[enquiry.id,id(2)]);
  await server(db,'tick');await role(db,'postgres');assert.equal((await db.query("select count(*)::int n from sculpy_private.push_notifications where kind='overdue'")).rows[0].n,0);
  await db.query("update website_enquiries set first_contact_at=now()-interval '25 hours' where id=$1",[enquiry.id]);
  await server(db,'tick');await server(db,'tick');await role(db,'postgres');
  assert.equal((await db.query("select count(*)::int n from sculpy_private.push_notifications where kind='overdue'")).rows[0].n,0);
  await db.query("update website_enquiries set status='contacted' where id=$1",[enquiry.id]);
  await db.query("update website_enquiries set status='pending',first_contact_at=now()-interval '8 days' where id=$1",[enquiry.id]);
  await api(db,1,'global',{enabled:true,overdueHours:1,repeatHours:24});
  await server(db,'tick');assert.equal((await server(db,'claim')).items.length,0);
  const history=await api(db,2,'history');assert.equal(history.items.length,1);assert.equal(history.items[0].kind,'new_enquiry');
  assert.equal((await api(db,2,'open',{id:history.items[0].id})).id,enquiry.id);await assert.rejects(()=>api(db,3,'open',{id:history.items[0].id}),e=>e.code==='42501');
  // Simulate a legacy follow-up already queued before the rollout.
  await role(db,'postgres');
  const legacy=(await db.query("insert into sculpy_private.push_notifications(recipient_id,kind,enquiry_id,event_key,title) values($1,'overdue',$2,'old-reminder','旧提醒') returning id",[id(2),enquiry.id])).rows[0];
  await db.query("insert into sculpy_private.push_deliveries(notification_id,device_id) select $1,id from sculpy_private.push_devices where user_id=$2",[legacy.id,id(2)]);
  assert.equal((await server(db,'claim')).items.length,0);
  await role(db,'postgres');
  assert.equal((await db.query("select status from sculpy_private.push_deliveries where notification_id=$1",[legacy.id])).rows[0].status,'cancelled');
  await role(db,'postgres');await db.query('delete from auth.sessions where id=$1',[id(102)]);
  await assert.rejects(()=>api(db,2,'state'),e=>e.code==='42501');
  const second=await lead(db,202);batch=await server(db,'claim');assert.equal(batch.items.length,1,'signed-out owner receives no new work push');
  await role(db,'postgres');await db.query("update profiles set role='artist' where id=$1",[id(1)]);
  assert.deepEqual(await server(db,'prepare',batch.items[0]),{});assert.equal((await api(db,1,'history')).items.length,0,'demoted user cannot view old business notices');
  assert(second.id);
 }finally{await db.close();}
});

test('push settings: failed enqueue cannot block website intake; preferences, endpoint reassignment and expiry are checked',async()=>{
 const db=await createDatabase();try{
  await fixture(db);
  const oldDevice=(await api(db,2,'state')).devices[0];await role(db,'postgres');
  await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[id(152),id(2)]);
  await role(db,'service_role');await db.query("select sculpy_push_api('logout',$1,$2,$3)",[id(2),id(152),{deviceId:oldDevice.id}]);
  assert(!(await api(db,2,'state')).devices[0].active,'logout also revokes this device if it was bound to an older login');
  await api(db,2,'subscribe',{subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/FICTIONAL-2',keys:{p256dh:'B'.repeat(87),auth:'C'.repeat(22)}}});
  await api(db,1,'preferences',{enabled:false,new_enquiry:true,overdue:true});
  await role(db,'postgres');assert.equal((await db.query('select count(*)::int n from sculpy_private.push_devices where user_id=$1 and active',[id(1)])).rows[0].n,0);
  await assert.rejects(()=>api(db,3,'subscribe',{subscription:{endpoint:'http://127.0.0.1/private',keys:{p256dh:'B'.repeat(87),auth:'C'.repeat(22)}}}),e=>e.code==='22023');
  await role(db,'postgres');await db.exec(`create function sculpy_private.break_push_insert() returns trigger language plpgsql as $$begin raise exception 'fixture queue failure';end$$;
   create trigger break_push_insert before insert on sculpy_private.push_notifications for each row execute function sculpy_private.break_push_insert();`);
  const enq=await lead(db,203);assert(enq.id);await role(db,'postgres');
  assert.equal((await db.query("select count(*)::int n from sculpy_private.push_errors where source='website-trigger'")).rows[0].n,1);
  await db.exec('drop trigger break_push_insert on sculpy_private.push_notifications');
  const device=(await api(db,2,'state')).devices[0];await api(db,2,'test',{deviceId:device.id});
  await assert.rejects(()=>api(db,2,'test',{deviceId:device.id}),e=>e.code==='P0429');
  const claim=await server(db,'claim');assert.equal(claim.items.length,1);
  await server(db,'finish',{...claim.items[0],result:'gone',code:'http_410'});
  assert(!(await api(db,2,'state')).devices[0].active);
  await role(db,'postgres');await db.query('update auth.sessions set not_after=now()-interval \'1 second\' where id=$1',[id(103)]);
  await assert.rejects(()=>api(db,3,'state'),e=>e.code==='42501');
 }finally{await db.close();}
});

test('two PostgreSQL workers cannot claim the same push delivery',{skip:!process.env.SCULPY_TEST_DATABASE_URL},async()=>{
 const db=await createDatabase();let a,b;try{
  await fixture(db);await lead(db,204);
  a=await db.connect();b=await db.connect();await a.exec('set role service_role');await b.exec('set role service_role');
  const results=await Promise.all([a,b].map(c=>c.query("select sculpy_push_server('claim','{}') d")));
  const ids=results.flatMap(r=>r.rows[0].d.items.map(x=>x.id));assert.equal(ids.length,2);assert.equal(new Set(ids).size,2);
 }finally{await a?.end();await b?.end();await db.close();}
});

test('itinerary warnings follow the Nov 23 clock change and hotel checkout time',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);
  await role(db,'postgres');
  await db.query("update profiles set username='sculp_jz' where id=$1",[id(1)]);
  await role(db,'authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(1)]);
  await db.exec(`insert into public.miranda_schedule(title,category,starts_local,ends_local,start_timezone,end_timezone,reminder_start_minutes,reminder_evening) values
   ('Toronto morning','work','2026-11-22 08:00',null,'America/Toronto','America/Toronto',null,'auto'),
   ('China morning','flight','2026-11-23 07:00',null,'Asia/Shanghai','Asia/Shanghai',null,'auto'),
   ('West Coast flight','flight','2026-11-22 16:30',null,'America/Los_Angeles','America/Los_Angeles',null,'auto'),
   ('China hotel','hotel','2026-11-23 15:00','2026-11-24 08:00','Asia/Shanghai','Asia/Shanghai',null,'auto'),
   ('Night only','work','2026-11-23 10:00',null,'Asia/Shanghai','Asia/Shanghai',0,'always'),
   ('Evening off','work','2026-11-24 07:00',null,'Asia/Shanghai','Asia/Shanghai',null,'off')`);
  await db.exec("insert into public.miranda_schedule(title,category,starts_local,all_day) values('Date only','todo','2026-11-23 00:00',true)");
  await role(db,'postgres');
  const {rows}=await db.query(`select a.title,r.moment,r.alert,r.clock_zone,
    to_char(a.agenda_start_local,'YYYY-MM-DD HH24:MI') as agenda_start,
    to_char(r.due_at at time zone 'UTC','YYYY-MM-DD HH24:MI') as due_utc
   from public.miranda_schedule a cross join lateral sculpy_private.itinerary_reminders(a) r
   order by a.title,r.alert,r.moment`);
  const alert=(title,moment,kind)=>rows.find(x=>x.title===title&&x.moment===moment&&x.alert===kind);
  assert.equal(alert('Toronto morning','start','evening').due_utc,'2026-11-22 03:00');
  assert.equal(alert('Toronto morning','start','evening').clock_zone,'America/Toronto');
  assert.equal(alert('China morning','start','evening').due_utc,'2026-11-22 14:00');
  assert.equal(alert('China morning','start','evening').clock_zone,'Asia/Shanghai');
  assert.equal(alert('China morning','start','before').due_utc,'2026-11-22 20:00');
  assert.equal(alert('West Coast flight','start','evening').agenda_start,'2026-11-23 08:30');
  assert.equal(alert('West Coast flight','start','evening').due_utc,'2026-11-22 14:00');
  assert.equal(alert('China hotel','start','evening'),undefined);
  assert.equal(alert('China hotel','end','evening').due_utc,'2026-11-23 14:00');
  assert.equal(alert('China hotel','end','before').due_utc,'2026-11-23 23:00');
  assert.equal(alert('Night only','start','evening').due_utc,'2026-11-22 14:00');
  assert.equal(alert('Night only','start','before'),undefined);
  assert.equal(alert('Evening off','start','evening'),undefined);
  assert(!rows.some(x=>x.title==='Date only'));
 }finally{await db.close();}
});

test('itinerary push queues once for opted-in recipients, uses current location and rejects stale delivery',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);
  await role(db,'postgres');
  await db.query("update profiles set username=case when id=$1 then 'sculp_jz' else 'sculp_miranda' end where id in ($1,$2)",[id(1),id(2)]);
  const preferences={enabled:true,new_enquiry:true,overdue:true,itinerary:true};
  await api(db,1,'preferences',preferences);
  await api(db,3,'preferences',preferences);
  assert.equal((await api(db,1,'state')).preferences.itinerary,true);
  assert.equal((await api(db,2,'state')).preferences.itinerary,false);
  assert.equal((await api(db,3,'state')).preferences.itinerary,false);
  async function author(){await role(db,'authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(1)]);}
  const insert=async(n,title,offset)=>{
   await author();
   await db.query(`insert into public.miranda_schedule(id,title,category,starts_local,start_timezone,location,notes,reference,reminder_evening)
    values($1,$2,'work',(now()+make_interval(mins=>$3)) at time zone 'Asia/Shanghai','Asia/Shanghai','Fixture address','PRIVATE NOTE','PRIVATE CODE','off')`,[id(n),title,offset]);
  };
  await insert(51,'Early appointment',29);
  await insert(52,'Too late to send',-1);
  await server(db,'tick');await server(db,'tick');
  await role(db,'postgres');
  const {rows}=await db.query("select id,recipient_id,itinerary_id from sculpy_private.push_notifications where kind='itinerary'");
  assert.equal(rows.length,1);
  assert.equal(rows[0].recipient_id,id(1));assert.equal(rows[0].itinerary_id,id(51));
  const claim=await server(db,'claim');assert.equal(claim.items.length,1);
  await author();
  await db.query("update public.miranda_schedule set location='New fictional venue' where id=$1",[id(51)]);
  const prepared=await server(db,'prepare',claim.items[0]);
  assert.equal(prepared.notification.itinerary.place,'New fictional venue');
  assert.equal(prepared.notification.itinerary.title,'Early appointment');
  assert(prepared.notification.itinerary.ttl>0);
  assert(!JSON.stringify(prepared.notification).includes('PRIVATE'));
  await server(db,'finish',{...claim.items[0],result:'accepted',code:'http_201'});
  const link=await api(db,1,'open',{id:rows[0].id});
  assert(Number.isFinite(Date.parse(link.eventAt)));assert.equal(link.type,'itinerary');assert.equal(link.id,id(51));assert.match(link.date,/^\d{4}-\d{2}-\d{2}$/);
  await assert.rejects(()=>api(db,2,'open',{id:rows[0].id}),e=>e.code==='42501');

  await insert(53,'Rescheduled after queuing',29);
  await server(db,'tick');
  const next=await server(db,'claim');assert.equal(next.items.length,1);
  await author();
  await db.query("update public.miranda_schedule set starts_local=starts_local+interval '1 day' where id=$1",[id(53)]);
  assert.deepEqual(await server(db,'prepare',next.items[0]),{});
  await role(db,'postgres');
  assert.equal((await db.query('select status from sculpy_private.push_deliveries where id=$1',[next.items[0].id])).rows[0].status,'cancelled');
 }finally{await db.close();}
});

test('notification device overview is read-only for the named active JZ administrator',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);await role(db,'postgres');
  await db.query("update profiles set username=case id when $1 then 'sculp_jz' else 'sculp_miranda' end where id in ($1,$2)",[id(1),id(2)]);
  await db.query("update auth.sessions set user_agent='Mozilla/5.0 (iPhone) Version/17.0 Mobile Safari/604.1' where id=$1",[id(102)]);
  await db.query("update auth.sessions set not_after=now()-interval '1 minute' where id=$1",[id(103)]);
  const asUser=async n=>{await role(db,'authenticated');await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(n)]);};
  const list=async()=>(await db.query('select public.sculpy_jz_notification_devices() as response')).rows[0].response;
  await asUser(1);
  let result=await list();assert.equal(result.systemEnabled,true);assert.equal(result.devices.length,2);
  const phone=result.devices.find(d=>d.account==='sculp_miranda');
  assert.equal(phone.platform,'iPhone');assert.equal(phone.browser,'Safari');assert.equal(phone.itinerary,false);
  assert.deepEqual(Object.keys(phone).sort(),['account','browser','enabled','itinerary','marketing','name','newEnquiry','overdue','platform','ref'].sort());
  assert.equal(phone.ref.length,8);assert(!JSON.stringify(result).includes('FICTIONAL-'));
  await role(db,'postgres');await db.query('update sculpy_private.push_devices set active=false where user_id=$1',[id(2)]);
  await db.query('update sculpy_private.push_config set enabled=false');await asUser(1);
  result=await list();assert.equal(result.systemEnabled,false);assert.equal(result.devices.length,1);
  for(const n of [2,3]){await asUser(n);await assert.rejects(list,e=>e.code==='42501');}
  await role(db,'postgres');await db.query("update profiles set role='operations' where id=$1",[id(4)]);
  await asUser(4);await assert.rejects(list,e=>e.code==='42501');
  await role(db,'postgres');await db.query('update profiles set active=false where id=$1',[id(1)]);
  await asUser(1);await assert.rejects(list,e=>e.code==='42501');
  await role(db,'anon');await assert.rejects(list,e=>e.code==='42501');
 }finally{await db.close();}
});

test('agenda mention queues only the recipient and opens the linked comment',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);
  await role(db,'postgres');
  await db.query("update public.profiles set username=case when id=$1 then 'sculp_jz' else 'sculp_miranda' end where id in ($1,$2)",[id(1),id(2)]);
  await role(db,'authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(1)]);
  const write=(n,body)=>db.query("insert into public.miranda_day_comments(id,agenda_day,body) values($1,'2026-11-22',$2)",[id(n),body]);
  await write(501,'Ordinary comment');
  await write(502,'@Miranda Private comment');
  await assert.rejects(()=>write(502,'@Miranda Private comment'),e=>e.code==='23505');
  const jz=await api(db,1,'history');
  const miranda=await api(db,2,'history');
  assert.equal(jz.items.length,0);
  assert.equal(miranda.items.length,1);
  const [notice]=miranda.items;
  assert.equal(notice.kind,'agenda_mention');
  assert.equal(notice.deliveries.length,1);
  await assert.rejects(()=>api(db,1,'open',{id:notice.id}),e=>e.code==='42501');
  const {items}=await server(db,'claim');
  assert.equal(items.length,1);
  const prepared=await server(db,'prepare',items[0]);
  assert.equal(prepared.notification.kind,'agenda_mention');
  assert(!JSON.stringify(prepared.notification).includes('Private comment'));
  assert.deepEqual(await api(db,2,'open',{id:notice.id}),
   {type:'agenda_mention',id:id(502),date:'2026-11-22'});
 }finally{await db.close();}
});

test('temporary system notices are private, expire, and use the subscribed device queue',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);
  await role(db,'postgres');
  await db.query("update profiles set username=case when id=$1 then 'sculp_jz' else 'sculp_miranda' end where id in ($1,$2)",[id(1),id(2)]);
  await db.query(`insert into sculpy_private.push_notifications(id,recipient_id,kind,title,event_key,system_body,created_at,system_expires_at)
   values($1,$2,'system_notice','Test notice','test-active','Fixture text',now(),now()+interval '12 hours'),
   ($3,$2,'system_notice','Expired','test-expired','Expired fixture',now()-interval '13 hours',now()-interval '1 hour')`,[id(601),id(1),id(602)]);
  await db.query(`insert into sculpy_private.push_deliveries(notification_id,device_id,expires_at)
   select $1,id,now()+interval '12 hours' from sculpy_private.push_devices where user_id=$2`,[id(601),id(1)]);
  await role(db,'authenticated');
  for(const [actor,expected] of [[1,1],[2,0],[3,0]]){
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(actor)]);
   const {rows}=await db.query('select body from public.sculpy_active_system_notices()');
   assert.equal(rows.length,expected);
   if(expected)assert.equal(rows[0].body,'Fixture text');
  }
  await assert.rejects(()=>api(db,2,'open',{id:id(601)}),e=>e.code==='42501');
  await assert.rejects(()=>api(db,1,'open',{id:id(602)}),e=>e.code==='42501');
  assert.deepEqual(await api(db,1,'open',{id:id(601)}),{type:'system_notice'});
  const {items}=await server(db,'claim');
  assert.equal(items.length,1);
  const {notification}=await server(db,'prepare',items[0]);
  assert.equal(notification.body,'Fixture text');
  assert(notification.ttl>0&&notification.ttl<=43200);
 }finally{await db.close();}
});

test('one-time admin push is JZ-only, idempotent, targeted and excluded from workspace and history',async()=>{
 const db=await createDatabase();
 try{
  await fixture(db);
  await role(db,'postgres');
  await db.query("update profiles set username=case when id=$1 then 'sculp_jz' else 'sculp_miranda' end where id in ($1,$2)",[id(1),id(2)]);
  await role(db,'authenticated');
  const actor=n=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[id(n)]);
  const send=()=>db.query("select sculpy_send_system_push($1,'miranda','Fixture title','Fixture body') result",[id(700)]);
  await actor(2);
  await assert.rejects(send,e=>e.code==='42501');
  await actor(1);
  for(let i=0;i<2;i++)assert.deepEqual((await send()).rows[0].result,{sculp_miranda:1});
  await actor(2);
  assert.equal((await db.query('select * from sculpy_active_system_notices()')).rows.length,0);
  assert.equal((await api(db,2,'history')).items.length,0);
  const {items}=await server(db,'claim');
  assert.equal(items.length,1);
  assert.equal((await server(db,'prepare',items[0])).notification.body,'Fixture body');
 }finally{await db.close();}
});
