import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PGlite} from '@electric-sql/pglite';
import {makeHandler,redact} from '../supabase/functions/sculpy-enquiry-brief/handler.js';

const ticket=crypto.randomUUID();
const env=name=>({SUPABASE_URL:'https://fictional.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'svc',OPENAI_API_KEY:'model'})[name];
const request=(token=ticket)=>new Request('https://example.test',{method:'POST',headers:{'x-brief-ticket':token}});
test('summary worker rejects invalid and already consumed tickets before inference',async()=>{
 const requests=[];
 const run=makeHandler(env,async(url,init)=>{requests.push({url,init});return Response.json([]);});
 assert.equal((await run(request('not-a-ticket'))).status,401);
 assert.equal(requests.length,0);
 assert.equal((await run(request())).status,403);
 assert.equal(requests.length,1);
 assert.match(requests[0].url,/state=eq.queued/);
 assert.equal(requests[0].init.method,'PATCH');
});
test('worker uses original message, strips contact data, stores one short line and never returns the text',async()=>{
 let finished,source;
 const run=makeHandler(env,async(url,options)=>{
  if(url.includes('api.openai.com')){
   source=JSON.parse(options.body);
   return Response.json({output_text:JSON.stringify({brief:'新娘和两位妈妈妆发',timing:'',ask:'询档期及报价'})});
  }
  if(url.includes('website_enquiries?')){
   assert.match(url,/select=original_details,details$/);
   return Response.json([{original_details:'Bridal + two moms. test@example.test 416-555-0100',details:'This is a later edit'}]);
  }
  assert(url.includes(ticket));
  if(url.includes('state=eq.running'))finished=JSON.parse(options.body);
  return Response.json([{enquiry_id:crypto.randomUUID()}]);
 });
 const r=await run(request());assert.equal(r.status,204);assert.equal(await r.text(),'');
 assert.match(source.input,/two moms/);assert.doesNotMatch(source.input,/example.test|555|later edit/);
 assert.equal(source.store,false);
 assert.deepEqual(finished,{state:'ready',brief:'新娘和两位妈妈妆发 · 询档期及报价',ticket:null});
 assert.equal(redact('wechat: account123 10:30am'),'[联系方式] 10:30am');
});
test('unusable model output is marked failed and never changes the lead',async()=>{
 let finished;
 const run=makeHandler(env,async(url,options)=>{
  if(url.includes('api.openai.com'))return Response.json({output_text:'{}'});
  if(url.includes('website_enquiries?')){assert.equal(options.method,'GET');return Response.json([{details:'please quote'}]);}
  if(url.includes('state=eq.running'))finished=JSON.parse(options.body);
  return Response.json([{enquiry_id:crypto.randomUUID()}]);
 });
 assert.equal((await run(request())).status,502);assert.deepEqual(finished,{state:'failed',ticket:null});
});

test('only changed, active, non-test messages submit one opaque job, with role and stale-write protection',async()=>{
 const db=new PGlite();
 const id=crypto.randomUUID();
 const read=async query=>(await db.query(query)).rows;
 try{
  await db.exec(`
   create role authenticated;create role anon;create role service_role bypassrls;
   create schema net;create schema sculpy_private;
   create table public.website_enquiries(id uuid primary key,original_details text,details text,is_test boolean default false,status text default 'pending');
   create view public.website_enquiries_business with(security_invoker=true) as select * from public.website_enquiries where not is_test;
   grant select on public.website_enquiries,public.website_enquiries_business to authenticated;
   create function public.is_business_admin() returns boolean language sql as $$ select current_setting('test.admin',true)='yes' $$;
   create table net.jobs(headers jsonb,body jsonb);
   create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) returns bigint language plpgsql as $$
    begin insert into net.jobs values(headers,body);return 1;end;$$;
  `);
  await db.exec(readFileSync(new URL('../supabase/migrations/20261215000907_enquiry_ai_briefs.sql',import.meta.url),'utf8'));
  await db.exec(`
   insert into sculpy_private.enquiry_brief_worker(endpoint) values('https://fictional.supabase.co/functions/v1/sculpy-enquiry-brief');
   insert into public.website_enquiries(id,original_details,details) values('${id}','original text','private details'),(gen_random_uuid(),null,' ');
   insert into public.website_enquiries(id,details,is_test,status) values(gen_random_uuid(),'spam',true,'spam'),(gen_random_uuid(),'closed',false,'lost');
   update public.website_enquiries set details='later edit',status='qualified' where id='${id}';
  `);
  const jobs=await read('select * from net.jobs');
  assert.equal(jobs.length,1);assert.deepEqual(jobs[0].body,{});
  assert(!JSON.stringify(jobs[0]).includes(id));
  const first=jobs[0].headers['x-brief-ticket'];
  await db.exec(`update public.website_enquiries set original_details='changed message' where id='${id}'`);
  assert.equal((await read('select * from net.jobs')).length,2);
  await db.exec('set role service_role;');
  assert.equal((await read(`update public.enquiry_ai_briefs set state='running' where ticket='${first}' returning enquiry_id`)).length,0);
  await db.exec("update public.enquiry_ai_briefs set state='ready',ticket=null,brief='客户询价';reset role;set role authenticated;");
  assert.equal((await read('select brief from public.enquiry_ai_briefs')).length,0);
  await db.exec("set test.admin='yes'");
  assert.equal((await read('select brief from public.enquiry_ai_briefs'))[0].brief,'客户询价');
  await assert.rejects(read('select ticket from public.enquiry_ai_briefs'));
  await assert.rejects(read("update public.enquiry_ai_briefs set brief='overwrite'"));
  await db.exec("reset role;set role anon;");
  await assert.rejects(read('select brief from public.enquiry_ai_briefs'));
  await db.exec("reset role;drop function net.http_post(text,jsonb,jsonb,int);insert into public.website_enquiries(id,details) values(gen_random_uuid(),'fallback');");
  assert.equal((await read("select id from public.website_enquiries where details='fallback'")).length,1);
 }finally{await db.close();}
});
