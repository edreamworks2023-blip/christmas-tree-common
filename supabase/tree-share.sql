-- 星河圣诞树匿名二维码分享：独立表、私有 Storage 桶与事务 RPC
-- 与其他项目完全隔离，使用 tree_share_* / tree_shares / tree-share-photos。
begin;

create table if not exists public.tree_share_capacity (
  id text primary key,
  credential_hash text,
  used_bytes bigint not null default 0 check (used_bytes >= 0),
  reserved_bytes bigint not null default 0 check (reserved_bytes >= 0),
  clearing boolean not null default false
);
insert into public.tree_share_capacity (id) values ('global') on conflict do nothing;

create table if not exists public.tree_share_quota (
  source_hash text not null,
  day date not null,
  slot smallint not null check (slot between 0 and 19),
  primary key (source_hash, day, slot)
);

create table if not exists public.tree_shares (
  share_id uuid primary key,
  owner_id uuid not null,
  management_hash text not null check (length(management_hash) = 64),
  snapshot jsonb not null check (octet_length(snapshot::text) <= 262144),
  updated_at timestamptz not null default now()
);
create index if not exists tree_shares_owner on public.tree_shares (owner_id);

create table if not exists public.tree_share_sessions (
  share_id uuid primary key,
  target_id uuid not null,
  owner_id uuid not null,
  management_hash text not null,
  manifest jsonb not null,
  total_bytes bigint not null check (total_bytes between 0 and 20000000),
  state text not null default 'draft' check (state in ('draft', 'published', 'cancelled', 'retired')),
  last_active timestamptz not null default now()
);
create index if not exists tree_share_sessions_owner on public.tree_share_sessions (owner_id, target_id);

create table if not exists public.tree_share_objects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  bytes integer not null check (bytes between 1 and 307200),
  storage_path text not null unique,
  state text not null check (state in ('pending', 'ready', 'deleting', 'deleted')),
  upload_session_id uuid,
  charged_as text not null default 'reserved' check (charged_as in ('used', 'reserved'))
);
create unique index if not exists tree_share_objects_owner_hash
  on public.tree_share_objects (owner_id, sha256)
  where state <> 'deleted';

create table if not exists public.tree_share_object_refs (
  session_id uuid not null references public.tree_share_sessions(share_id),
  file_id text not null,
  object_id uuid not null references public.tree_share_objects(id),
  primary key (session_id, file_id)
);
create index if not exists tree_share_object_refs_object on public.tree_share_object_refs (object_id);

create table if not exists public.tree_share_cleanup (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  object_id uuid references public.tree_share_objects(id),
  storage_path text not null unique,
  bytes bigint not null check (bytes >= 0),
  charged_as text not null check (charged_as in ('used', 'reserved')),
  done boolean not null default false
);
create index if not exists tree_share_cleanup_owner on public.tree_share_cleanup (owner_id) where not done;
create index if not exists tree_share_cleanup_object on public.tree_share_cleanup (object_id);

create table if not exists public.tree_share_revoked_targets (
  target_id uuid primary key,
  owner_id uuid not null,
  revoked_at timestamptz not null default now()
);
create index if not exists tree_share_revoked_owner on public.tree_share_revoked_targets (owner_id);

alter table public.tree_share_capacity enable row level security;
alter table public.tree_share_quota enable row level security;
alter table public.tree_shares enable row level security;
alter table public.tree_share_sessions enable row level security;
alter table public.tree_share_objects enable row level security;
alter table public.tree_share_object_refs enable row level security;
alter table public.tree_share_cleanup enable row level security;
alter table public.tree_share_revoked_targets enable row level security;

revoke all on
  public.tree_share_capacity,
  public.tree_share_quota,
  public.tree_shares,
  public.tree_share_sessions,
  public.tree_share_objects,
  public.tree_share_object_refs,
  public.tree_share_cleanup,
  public.tree_share_revoked_targets
from public, anon, authenticated;

grant select, insert, update, delete on
  public.tree_share_capacity,
  public.tree_share_quota,
  public.tree_shares,
  public.tree_share_sessions,
  public.tree_share_objects,
  public.tree_share_object_refs,
  public.tree_share_cleanup,
  public.tree_share_revoked_targets
to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tree-share-photos', 'tree-share-photos', false, 307200, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = 307200,
      allowed_mime_types = array['image/jpeg'];

create or replace function public.tree_share_transaction(p_action text, p_input jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  g public.tree_share_capacity%rowtype;
  b public.tree_share_capacity%rowtype;
  s public.tree_share_sessions%rowtype;
  o public.tree_share_objects%rowtype;
  c public.tree_share_cleanup%rowtype;
  old public.tree_shares%rowtype;
  browser uuid := (p_input->>'browserId')::uuid;
  sid uuid := (p_input->>'shareId')::uuid;
  target uuid;
  obj uuid;
  entry jsonb;
  amount bigint := 0;
  slots integer;
  result jsonb;
  revoked jsonb := '[]';
begin
  select * into strict g from public.tree_share_capacity where id = 'global' for update;
  if browser is null or p_input->>'browserHash' is null then
    raise exception '匿名凭证无效';
  end if;

  insert into public.tree_share_capacity (id, credential_hash)
  values (browser::text, p_input->>'browserHash')
  on conflict do nothing;

  select * into strict b from public.tree_share_capacity where id = browser::text for update;
  if b.credential_hash is distinct from p_input->>'browserHash' then
    raise exception '匿名凭证无效';
  end if;

  if p_action in ('begin', 'finish') and b.clearing then
    raise exception '云端分享正在清理中，请完成清理后重试';
  end if;

  if p_action = 'begin' then
    target := coalesce((p_input->>'targetId')::uuid, sid);
    if exists (select 1 from public.tree_share_revoked_targets where target_id = target) then
      raise exception '此分享链接已失效，请重新分享';
    end if;

    select * into old from public.tree_shares where share_id = target;
    if found and (old.owner_id is distinct from browser or old.management_hash is distinct from p_input->>'managementHash') then
      raise exception '无权更新此分享';
    end if;

    select * into s from public.tree_share_sessions where share_id = sid;
    if found then
      if s.owner_id <> browser
         or s.management_hash is distinct from p_input->>'managementHash'
         or s.target_id <> target
         or s.manifest is distinct from p_input->'manifest' then
        raise exception '上传会话不匹配';
      end if;
      if s.state not in ('draft', 'published') then
        raise exception '上传会话已关闭';
      end if;
    else
      select count(*) into slots
      from public.tree_share_quota
      where source_hash = p_input->>'sourceHash' and day = current_date;
      if slots >= 20 then
        raise exception '今天生成海报次数较多，请明天再试';
      end if;
      insert into public.tree_share_quota values (p_input->>'sourceHash', current_date, slots);

      insert into public.tree_share_sessions (share_id, target_id, owner_id, management_hash, manifest, total_bytes)
      values (sid, target, browser, p_input->>'managementHash', p_input->'manifest', (p_input->'manifest'->>'totalBytes')::bigint);

      for entry in
        select value from jsonb_array_elements(p_input->'manifest'->'files') order by value->>'sha256'
      loop
        select * into o
        from public.tree_share_objects
        where owner_id = browser and sha256 = entry->>'sha256' and state <> 'deleted'
        for update;

        if found then
          if o.bytes <> (entry->>'bytes')::integer then
            raise exception '照片与上传清单不符';
          end if;
          if o.state = 'deleting' then
            raise exception '照片正在清理，请稍后重试';
          end if;
        else
          obj := gen_random_uuid();
          insert into public.tree_share_objects (id, owner_id, sha256, bytes, storage_path, state)
          values (obj, browser, entry->>'sha256', (entry->>'bytes')::integer, browser::text || '/' || obj::text || '.jpg', 'pending')
          returning * into o;
          amount := amount + o.bytes;
        end if;
        insert into public.tree_share_object_refs values (sid, entry->>'fileId', o.id);
      end loop;

      if b.used_bytes + b.reserved_bytes + amount > 20000000 then
        raise exception '此匿名浏览器累计分享超过 20MB';
      end if;
      if g.used_bytes + g.reserved_bytes + amount > 900000000 then
        raise exception '全站分享空间达到 900MB 上限';
      end if;

      update public.tree_share_capacity
      set reserved_bytes = reserved_bytes + amount
      where id in ('global', browser::text);
    end if;

    return jsonb_build_object(
      'shareId', sid,
      'newBytes', amount,
      'uploadedIds', coalesce((
        select jsonb_agg(r.file_id order by r.file_id)
        from public.tree_share_object_refs r
        join public.tree_share_objects x on x.id = r.object_id
        where r.session_id = sid and x.state = 'ready'
      ), '[]'::jsonb),
      'reusedIds', coalesce((
        select jsonb_agg(r.file_id order by r.file_id)
        from public.tree_share_object_refs r
        join public.tree_share_objects x on x.id = r.object_id
        where r.session_id = sid and x.state = 'ready'
      ), '[]'::jsonb)
    );
  end if;

  if p_action in ('upload-start', 'upload-done', 'upload-failed', 'finish', 'cancel') then
    select * into s from public.tree_share_sessions where share_id = sid for update;
    if not found or s.owner_id <> browser or s.management_hash is distinct from p_input->>'managementHash' then
      raise exception '分享管理凭证无效';
    end if;

    if p_action like 'upload-%' then
      select x.* into o
      from public.tree_share_objects x
      join public.tree_share_object_refs r on r.object_id = x.id
      where r.session_id = sid and r.file_id = p_input->>'fileId'
      for update of x;

      if not found or o.bytes <> (p_input->>'bytes')::integer or o.sha256 is distinct from p_input->>'sha256' then
        raise exception '照片与上传清单不符';
      end if;

      if p_action = 'upload-start' then
        if s.state <> 'draft' or b.clearing then
          raise exception '上传会话已关闭';
        end if;
        if o.state = 'ready' then
          return jsonb_build_object('ready', true, 'path', o.storage_path);
        end if;
        if o.state <> 'pending' then
          raise exception '照片正在清理，请稍后重试';
        end if;
        if o.upload_session_id is not null then
          raise exception '该照片正在上传，请稍后重试';
        end if;
        update public.tree_share_objects set upload_session_id = sid where id = o.id;
        return jsonb_build_object('ready', false, 'path', o.storage_path);
      else
        if o.upload_session_id is distinct from sid then
          if o.state = 'ready' then
            return jsonb_build_object('ready', true);
          end if;
          raise exception '上传会话不匹配';
        end if;
        if p_action = 'upload-done' and o.state = 'pending' then
          update public.tree_share_objects set state = 'ready', charged_as = 'used' where id = o.id;
          update public.tree_share_capacity
          set reserved_bytes = reserved_bytes - o.bytes,
              used_bytes = used_bytes + o.bytes
          where id in ('global', browser::text);
        end if;
        update public.tree_share_objects set upload_session_id = null where id = o.id;
      end if;
    elsif p_action = 'finish' then
      if exists (select 1 from public.tree_share_revoked_targets where target_id = s.target_id) then
        raise exception '此分享链接已失效，请重新分享';
      end if;
      if s.state not in ('draft', 'published') then
        raise exception '上传会话已关闭';
      end if;
      if s.state = 'draft' then
        if (select count(*) from public.tree_share_object_refs where session_id = sid) <> jsonb_array_length(s.manifest->'files')
           or exists (
             select 1 from public.tree_share_object_refs r
             join public.tree_share_objects x on x.id = r.object_id
             where r.session_id = sid and x.state <> 'ready'
           ) then
          raise exception '照片尚未全部上传';
        end if;

        select * into old from public.tree_shares where share_id = s.target_id;
        if found and (old.owner_id is distinct from browser or old.management_hash is distinct from s.management_hash) then
          raise exception '无权更新此分享';
        end if;

        update public.tree_share_sessions
        set state = 'retired'
        where target_id = s.target_id and share_id <> sid and state = 'published';

        insert into public.tree_shares (share_id, owner_id, management_hash, snapshot)
        values (
          s.target_id,
          browser,
          s.management_hash,
          s.manifest || jsonb_build_object(
            'objects',
            coalesce(
              (select jsonb_object_agg(r.file_id, x.storage_path)
               from public.tree_share_object_refs r
               join public.tree_share_objects x on x.id = r.object_id
               where r.session_id = sid),
              '{}'::jsonb
            )
          )
        )
        on conflict (share_id) do update
          set snapshot = excluded.snapshot,
              updated_at = now();

        update public.tree_share_sessions set state = 'published', last_active = now() where share_id = sid;
      end if;
      result := jsonb_build_object('shareId', s.target_id);
    else
      if s.state = 'published' then
        raise exception '已发布分享不能取消';
      end if;
      update public.tree_share_sessions set state = 'cancelled' where share_id = sid;
      result := jsonb_build_object('cancelled', true);
    end if;
  elsif p_action in ('revoke', 'clear') then
    if p_action = 'clear' then
      update public.tree_share_capacity set clearing = true where id = browser::text;
    elsif not exists (select 1 from public.tree_shares where share_id = sid and owner_id = browser)
      and not exists (select 1 from public.tree_share_sessions where owner_id = browser and (target_id = sid or share_id = sid))
      and not exists (select 1 from public.tree_share_revoked_targets where owner_id = browser and target_id = sid) then
      raise exception '无权管理此分享';
    end if;

    insert into public.tree_share_revoked_targets (target_id, owner_id)
    select target_id, browser from public.tree_share_sessions
    where owner_id = browser and (p_action = 'clear' or target_id = sid or share_id = sid)
    union
    select share_id, browser from public.tree_shares
    where owner_id = browser and (p_action = 'clear' or share_id = sid)
    on conflict do nothing;

    select coalesce(jsonb_agg(target_id), '[]'::jsonb) into revoked
    from public.tree_share_revoked_targets
    where owner_id = browser
      and (p_action = 'clear'
           or target_id = sid
           or target_id in (select target_id from public.tree_share_sessions where share_id = sid and owner_id = browser));

    delete from public.tree_shares
    where owner_id = browser
      and share_id in (select value::text::uuid from jsonb_array_elements_text(revoked));

    update public.tree_share_sessions
    set state = 'cancelled'
    where owner_id = browser
      and (p_action = 'clear' or target_id in (select value::uuid from jsonb_array_elements_text(revoked)))
      and state <> 'cancelled';

    result := jsonb_build_object('revokedIds', revoked, 'freedBytes', 0);
  elsif p_action = 'cleanup-done' then
    select * into c
    from public.tree_share_cleanup
    where id = (p_input->>'cleanupId')::uuid and owner_id = browser
    for update;
    if not found then
      raise exception '无权管理此分享';
    end if;
    if not c.done then
      if c.charged_as = 'used' then
        update public.tree_share_capacity set used_bytes = used_bytes - c.bytes where id in ('global', browser::text);
      else
        update public.tree_share_capacity set reserved_bytes = reserved_bytes - c.bytes where id in ('global', browser::text);
      end if;
      update public.tree_share_cleanup set done = true where id = c.id;
      update public.tree_share_objects set state = 'deleted' where id = c.object_id;
    end if;
    result := jsonb_build_object('freedBytes', case when c.done then 0 else c.bytes end);
  elsif p_action not in ('quota', 'list', 'cleanup-list') then
    raise exception '不支持的请求';
  end if;

  delete from public.tree_share_object_refs r
  using public.tree_share_sessions z, public.tree_share_objects x
  where r.session_id = z.share_id
    and r.object_id = x.id
    and z.owner_id = browser
    and z.state in ('cancelled', 'retired')
    and x.upload_session_id is null;

  for o in
    select * from public.tree_share_objects x
    where owner_id = browser
      and state in ('pending', 'ready')
      and upload_session_id is null
      and not exists (select 1 from public.tree_share_object_refs r where r.object_id = x.id)
    order by sha256
    for update
  loop
    update public.tree_share_objects set state = 'deleting' where id = o.id;
    insert into public.tree_share_cleanup (owner_id, object_id, storage_path, bytes, charged_as)
    values (browser, o.id, o.storage_path, o.bytes, o.charged_as)
    on conflict do nothing;
  end loop;

  update public.tree_share_capacity
  set clearing = false
  where id = browser::text
    and clearing
    and used_bytes = 0
    and reserved_bytes = 0
    and not exists (select 1 from public.tree_share_cleanup where owner_id = browser and not done);

  select * into b from public.tree_share_capacity where id = browser::text;
  select * into g from public.tree_share_capacity where id = 'global';

  entry := jsonb_build_object(
    'browserUsed', b.used_bytes,
    'browserReserved', b.reserved_bytes,
    'browserLimit', 20000000,
    'globalUsed', g.used_bytes,
    'globalReserved', g.reserved_bytes,
    'globalLimit', 900000000,
    'clearing', b.clearing,
    'cleanupPending',
      exists (select 1 from public.tree_share_cleanup where owner_id = browser and not done)
      or exists (
        select 1 from public.tree_share_objects x
        join public.tree_share_object_refs r on r.object_id = x.id
        join public.tree_share_sessions z on z.share_id = r.session_id
        where x.owner_id = browser and x.upload_session_id is not null and z.state = 'cancelled'
      )
  );

  if p_action = 'quota' then
    return entry;
  end if;

  if p_action = 'cleanup-list' then
    return jsonb_build_object(
      'files',
      coalesce((
        select jsonb_agg(jsonb_build_object('id', id, 'path', storage_path))
        from public.tree_share_cleanup
        where owner_id = browser and not done
      ), '[]'::jsonb)
    );
  end if;

  if p_action = 'list' then
    return jsonb_build_object(
      'quota', entry,
      'cleanupPending', entry->'cleanupPending',
      'shares', coalesce((
        select jsonb_agg(v order by (v->>'updatedAt') desc)
        from (
          select jsonb_build_object(
            'shareId', share_id,
            'kind', 'published',
            'greeting', coalesce(snapshot->>'greeting', 'Merry Christmas'),
            'themeId', coalesce(snapshot->>'themeId', 'pinkGold'),
            'photoCount', coalesce(jsonb_array_length(snapshot->'photos'), 0),
            'updatedAt', updated_at
          ) v
          from public.tree_shares where owner_id = browser
          union all
          select jsonb_build_object(
            'shareId', share_id,
            'kind', 'draft',
            'greeting', coalesce(manifest->>'greeting', 'Merry Christmas'),
            'themeId', coalesce(manifest->>'themeId', 'pinkGold'),
            'photoCount', coalesce(jsonb_array_length(manifest->'photos'), 0),
            'updatedAt', last_active
          )
          from public.tree_share_sessions where owner_id = browser and state = 'draft'
        ) rows
      ), '[]'::jsonb)
    );
  end if;

  return coalesce(result, '{}'::jsonb) || jsonb_build_object(
    'quota', entry,
    'cleanupPending', b.clearing or (entry->>'cleanupPending')::boolean
  );
end $$;

revoke all on function public.tree_share_transaction(text, jsonb) from public, anon, authenticated;
grant execute on function public.tree_share_transaction(text, jsonb) to service_role;

commit;
