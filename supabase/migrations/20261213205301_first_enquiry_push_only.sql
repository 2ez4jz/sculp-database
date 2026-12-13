begin;

-- The website INSERT trigger owns the single new-enquiry event per recipient.
-- Both enqueue and dispatch consult this gate, including for older queued alerts.
create or replace function sculpy_private.push_can_receive(p_recipient uuid, p_kind text, p_enquiry uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists (
   select 1 from public.profiles p where p.id = p_recipient and p.active
     and (p_kind = 'test' or (p.role in ('operations','owner') and (
       p_kind = 'marketing_mention' or (p_kind = 'new_enquiry' and exists (
         select 1 from public.website_enquiries e
         where e.id = p_enquiry and not e.is_test and e.entry_channel = 'website' and e.status = 'pending'
       ))
     )))
 );
$$;

create or replace function sculpy_private.push_server(p_action text,p_data jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare c sculpy_private.push_config; stored text; secret_id uuid;
 delivery_row sculpy_private.push_deliveries; notice_row sculpy_private.push_notifications; device_row sculpy_private.push_devices; ids jsonb; delay_seconds integer;
 agenda record; agenda_payload jsonb:='{}';
begin
 select * into c from sculpy_private.push_config where id;
 if p_action='authorize_worker' then
  if c.worker_secret_id is null then return jsonb_build_object('authorized',false);end if;
  select decrypted_secret into stored from vault.decrypted_secrets where id=c.worker_secret_id;
  return jsonb_build_object('authorized',stored is not null and stored=p_data->>'key');
 elsif p_action='identity' then
  select * into c from sculpy_private.push_config where id for update;
  if c.vapid_secret_id is null then
   if coalesce(p_data->>'publicKey','') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_data->>'privateKey','') !~ '^[A-Za-z0-9_-]{43}$' then return '{}'::jsonb;end if;
   select vault.create_secret(p_data->>'privateKey','sculpy-vapid-private','SCULPY Web Push server identity') into secret_id;
   update sculpy_private.push_config set public_key=p_data->>'publicKey',vapid_secret_id=secret_id where id;
   c.public_key=p_data->>'publicKey';c.vapid_secret_id=secret_id;
  end if;
  select decrypted_secret into stored from vault.decrypted_secrets where id=c.vapid_secret_id;
  return jsonb_build_object('publicKey',c.public_key,'privateKey',stored);
 elsif p_action='tick' then
  delete from sculpy_private.push_notifications
   where kind='system_notice' and not system_workspace and system_expires_at<=now();
  if not c.enabled then return jsonb_build_object('enabled',false);end if;
  begin
   perform sculpy_private.enqueue_itinerary_reminders();
  exception when others then
   insert into sculpy_private.push_errors(source,code) values('itinerary-scheduler',sqlstate);
  end;
  update sculpy_private.push_config set last_tick_at=now() where id;
  return jsonb_build_object('enabled',true);
 elsif p_action='claim' then
  update sculpy_private.push_deliveries set status='failed',last_code='lease_expired'
   where status='sending' and leased_until<now() and attempts>=5;
  update sculpy_private.push_deliveries set status='cancelled',last_code='no_longer_authorized' where status in ('pending','sending') and not sculpy_private.push_delivery_allowed(id);
  with due as (
    select d.id from sculpy_private.push_deliveries d join sculpy_private.push_notifications n on n.id=d.notification_id
    where (d.status='pending' and d.next_attempt_at<=now() or d.status='sending' and d.leased_until<now()) and d.attempts<5
    order by d.next_attempt_at,d.id for update of d skip locked limit 10
   ), claimed as (update sculpy_private.push_deliveries d set status='sending',attempts=attempts+1,lease=gen_random_uuid(),leased_until=now()+interval '2 minutes'
    from due where d.id=due.id returning d.id,d.lease
  ) select coalesce(jsonb_agg(claimed),'[]') into ids from claimed;
  return jsonb_build_object('items',ids);
 elsif p_action='prepare' then
  select * into delivery_row from sculpy_private.push_deliveries where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid and status='sending' and leased_until>now();
  if not found then return '{}'::jsonb;end if;
  if not sculpy_private.push_delivery_allowed(delivery_row.id) then
   update sculpy_private.push_deliveries set status='cancelled',last_code='no_longer_authorized' where id=delivery_row.id;return '{}'::jsonb;
  end if;
  select * into notice_row from sculpy_private.push_notifications where id=delivery_row.notification_id;
  select * into device_row from sculpy_private.push_devices where id=delivery_row.device_id;
  if notice_row.kind='itinerary' then
   select * into agenda from sculpy_private.current_itinerary_reminder(notice_row);
   if not found then return '{}'::jsonb; end if;
   agenda_payload=jsonb_build_object('itinerary',jsonb_build_object('title',agenda.title,'moment',agenda.moment,
    'alert',agenda.alert,'category',agenda.category,'time',to_char(agenda.local_time,'MM-DD HH24:MI'),
    'zone',agenda.local_zone,'clockTime',to_char(agenda.clock_time,'MM-DD HH24:MI'),'clockZone',agenda.clock_zone,
    'place',agenda.place,'flight',agenda.flight_number,
    'ttl',least(300,greatest(0,floor(extract(epoch from (delivery_row.expires_at-clock_timestamp())))))::integer));
  end if;
  return jsonb_build_object('notification',jsonb_build_object('id',notice_row.id,'kind',notice_row.kind,'title',notice_row.title,'body','请打开 Sculpy 查看。')||agenda_payload||case when notice_row.kind='system_notice' then
     jsonb_build_object('body',notice_row.system_body,'expiresAt',notice_row.system_expires_at,
       'ttl',greatest(0,floor(extract(epoch from (notice_row.system_expires_at-clock_timestamp())))::integer))
     else '{}'::jsonb end,
   'subscription',jsonb_build_object('endpoint',device_row.endpoint,'keys',jsonb_build_object('p256dh',device_row.p256dh,'auth',device_row.auth_key)));
 elsif p_action='finish' then
  select * into delivery_row from sculpy_private.push_deliveries where id=(p_data->>'id')::uuid and lease=(p_data->>'lease')::uuid and status='sending' for update;
  if not found then return jsonb_build_object('ignored',true);end if;
  if p_data->>'result'='accepted' then
   update sculpy_private.push_deliveries set status='accepted',accepted_at=now(),last_code=p_data->>'code' where id=delivery_row.id;
  elsif p_data->>'result'='gone' then
   update sculpy_private.push_devices set active=false,updated_at=now() where id=delivery_row.device_id;
   update sculpy_private.push_deliveries set status='cancelled',last_code='subscription_expired' where device_id=delivery_row.device_id and status in ('pending','sending');
  elsif p_data->>'result'='retry' and delivery_row.attempts<5 then
   delay_seconds=greatest(30*power(2,delivery_row.attempts-1)::integer,least(3600,greatest(0,coalesce((p_data->>'retryAfter')::integer,0))));
   update sculpy_private.push_deliveries set status='pending',next_attempt_at=now()+make_interval(secs=>delay_seconds),last_code=left(p_data->>'code',40) where id=delivery_row.id;
  else update sculpy_private.push_deliveries set status='failed',last_code=left(coalesce(p_data->>'code','failed'),40) where id=delivery_row.id;
  end if;
  if p_data->>'result'<>'accepted' then insert into sculpy_private.push_errors(source,code) values('push-service',left(coalesce(p_data->>'code','failed'),40));end if;
  return jsonb_build_object('ok',true);
 end if;
 raise exception 'Unknown server action' using errcode='22023';
end$$;

update sculpy_private.push_deliveries d
set status = 'cancelled', last_code = 'enquiry_followup_disabled'
from sculpy_private.push_notifications n
where n.id = d.notification_id and n.kind = 'overdue' and d.status in ('pending','sending');

commit;
