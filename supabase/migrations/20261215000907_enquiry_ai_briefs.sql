-- Generated text is separate from customer messages, internal notes, and order inputs.
-- Leave dispatch disabled on test databases and during initial deployment.
create table sculpy_private.enquiry_brief_worker (
 singleton boolean primary key default true check (singleton),
 endpoint text not null check (endpoint ~ '^https://[a-z0-9]+[.]supabase[.]co/functions/v1/sculpy-enquiry-brief$')
);
revoke all on sculpy_private.enquiry_brief_worker from public,anon,authenticated;
alter table sculpy_private.enquiry_brief_worker enable row level security;

create table public.enquiry_ai_briefs (
 enquiry_id uuid primary key references public.website_enquiries(id) on delete cascade,
 source_hash bytea not null,
 queued_at timestamptz not null default now(),
 ticket uuid unique,
 state text not null check (state in ('queued','running','ready','failed')),
 brief text check (length(btrim(brief)) between 1 and 48),
 check ((state='ready')=(brief is not null)),
 check ((state in ('queued','running'))=(ticket is not null))
);
alter table public.enquiry_ai_briefs enable row level security;
revoke all on public.enquiry_ai_briefs from public,anon,authenticated,service_role;
grant select(enquiry_id,state,brief) on public.enquiry_ai_briefs to authenticated;
grant select,update(state,brief,ticket) on public.enquiry_ai_briefs to service_role;
create policy "read summaries of visible enquiries" on public.enquiry_ai_briefs
 for select to authenticated using (
  (select public.is_business_admin()) and exists (
   select 1 from public.website_enquiries_business e where e.id=enquiry_id and not e.is_test and e.status<>'spam'
  )
);

-- Called only by the database owner or the write trigger below. No lead ID,
-- service credential, or message text is sent in the webhook.
create function sculpy_private.queue_enquiry_brief(p_id uuid, p_retry boolean default false)
returns boolean language plpgsql set search_path='' as $$
declare url text; body text; digest bytea; job uuid; lead_status text;
begin
 select endpoint into url from sculpy_private.enquiry_brief_worker where singleton;
 if url is null then return false; end if;
 select coalesce(nullif(btrim(e.original_details,E' \t\r\n'),''),nullif(btrim(e.details,E' \t\r\n'),'')),e.status
 into body,lead_status from public.website_enquiries_business e
 where e.id=p_id and not e.is_test and e.status<>'spam';
 if body is null then
  delete from public.enquiry_ai_briefs where enquiry_id=p_id;
  return false;
 end if;
 digest:=sha256(convert_to(body,'UTF8'));
 if lead_status not in ('pending','contacted','qualified','quoted') then
  delete from public.enquiry_ai_briefs where enquiry_id=p_id and source_hash<>digest;
  return false;
 end if;
 insert into public.enquiry_ai_briefs as b(enquiry_id,source_hash,state,ticket)
 values(p_id,digest,'queued',gen_random_uuid())
 on conflict(enquiry_id) do update set source_hash=excluded.source_hash,brief=null,
  state='queued',ticket=excluded.ticket,queued_at=now()
 where b.source_hash<>excluded.source_hash or
  (p_retry and (b.state='failed' or (b.state in ('queued','running') and b.queued_at<now()-interval '10 minutes')))
 returning ticket into job;
 if job is null then return false; end if;
 perform net.http_post(url:=url,headers:=jsonb_build_object('Content-Type','application/json','x-brief-ticket',job),
  body:='{}'::jsonb,timeout_milliseconds:=80000);
 return true;
end $$;
revoke all on function sculpy_private.queue_enquiry_brief(uuid,boolean) from public,anon,authenticated;

create function sculpy_private.on_enquiry_brief_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' then
  if new.original_details is not distinct from old.original_details and new.details is not distinct from old.details
   and new.is_test=old.is_test and new.status=old.status then return new; end if;
 end if;
 perform sculpy_private.queue_enquiry_brief(new.id);
 return new;
exception when others then
 -- A failure in the optional worker must never block receipt of the enquiry.
 raise warning 'Could not enqueue enquiry summary (%)',sqlstate;
 return new;
end $$;
revoke all on function sculpy_private.on_enquiry_brief_change() from public,anon,authenticated;
create trigger queue_enquiry_brief after insert or update of details,original_details,is_test,status
 on public.website_enquiries for each row execute function sculpy_private.on_enquiry_brief_change();
