-- Run once in the Supabase SQL editor. All writes go through server routes using
-- SUPABASE_SERVICE_ROLE_KEY; browser clients receive room changes via Realtime.
create extension if not exists pgcrypto;

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[0-9]{4}$'),
  host_id text not null,
  status text not null default 'lobby' check (status in ('lobby','active','finished')),
  phase text not null default 'lobby' check (phase in ('lobby','alliance','action','resolution','finished')),
  round integer not null default 0 check (round between 0 and 5),
  tournament boolean not null default false,
  state jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.players (
  id text primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 18),
  avatar text not null default '👑',
  diamonds integer not null default 100 check (diamonds >= 0),
  team text not null default 'free' check (team in ('master','loyalist','rebel','free')),
  is_master boolean not null default false,
  crown boolean not null default false,
  is_bot boolean not null default false,
  joined_at timestamptz not null default now(),
  unique(room_id, name)
);
create index if not exists players_room_idx on public.players(room_id);
create table if not exists public.alliances (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  member_ids text[] not null check (cardinality(member_ids) between 2 and 3),
  created_at timestamptz not null default now()
);
create index if not exists alliances_room_idx on public.alliances(room_id);
create table if not exists public.actions (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  round integer not null check (round between 1 and 5),
  player_id text not null references public.players(id) on delete cascade,
  move text not null check (move in ('ATTACK','DEFEND','BETRAY')),
  target_id text references public.players(id) on delete set null,
  locked_at timestamptz not null default now(),
  unique(room_id, round, player_id)
);
create table if not exists public.round_logs (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  round integer not null check (round between 1 and 5),
  actions jsonb not null default '[]'::jsonb,
  events jsonb not null default '[]'::jsonb,
  balances jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  unique(room_id, round)
);

-- Durable tournament and invite state. These ALTERs also upgrade existing installs.
alter table public.rooms add column if not exists round_version bigint not null default 0;
alter table public.rooms add column if not exists phase_deadline timestamptz;
alter table public.rooms add column if not exists tournament_id uuid;
alter table public.rooms add column if not exists heat_number integer;
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  source_room_id uuid not null references public.rooms(id),
  status text not null default 'heats' check (status in ('heats','finale','finished')),
  finale_room_id uuid references public.rooms(id),
  created_at timestamptz not null default now()
);
create table if not exists public.tournament_heats (
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  heat_number integer not null,
  room_id uuid not null references public.rooms(id),
  winner_player_id text references public.players(id) on delete set null,
  winner jsonb,
  primary key(tournament_id,heat_number)
);
alter table public.rooms drop constraint if exists rooms_tournament_fk;
alter table public.rooms add constraint rooms_tournament_fk foreign key (tournament_id) references public.tournaments(id) on delete cascade;
create table if not exists public.pending_alliances (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  round integer not null check (round between 1 and 5),
  from_player_id text not null references public.players(id) on delete cascade,
  to_player_id text not null references public.players(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','expired')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  check (from_player_id <> to_player_id)
);
create index if not exists pending_alliances_inbox_idx on public.pending_alliances(room_id,to_player_id,status);

-- All phase moves are serialized by a room row lock and a monotonically increasing version.
create or replace function public.advance_room_phase(
  p_code text, p_expected_version bigint, p_expected_phase text, p_next_phase text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype; next_round integer; new_master text;
begin
  select * into r from public.rooms where code=p_code for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if r.round_version <> p_expected_version then raise exception 'STALE_VERSION'; end if;
  if r.phase <> p_expected_phase then raise exception 'STALE_PHASE'; end if;
  next_round := r.round;
  if p_expected_phase='lobby' and p_next_phase='alliance' then next_round:=1;
  elsif p_expected_phase='alliance' and p_next_phase='action' then null;
  elsif p_expected_phase='resolution' and p_next_phase='alliance' and r.round<5 then next_round:=r.round+1;
  elsif p_expected_phase='resolution' and p_next_phase='finished' and r.round=5 then null;
  else raise exception 'INVALID_PHASE_TRANSITION'; end if;
  if p_expected_phase='alliance' then
    update public.pending_alliances set status='expired'
      where room_id=r.id and round=r.round and status='pending';
  end if;
  if next_round=2 and p_next_phase='alliance' then
    select id into new_master from public.players where room_id=r.id order by diamonds desc,name asc limit 1;
    update public.players set is_master=(id=new_master),team=case when id=new_master then 'master' else 'free' end,crown=(id=new_master) where room_id=r.id;
  end if;
  update public.rooms set phase=p_next_phase, round=next_round,
    phase_deadline=case p_next_phase when 'alliance' then now()+interval '20 seconds' when 'action' then now()+interval '15 seconds' when 'resolution' then now()+interval '10 seconds' else null end,
    status=case when p_next_phase='finished' then 'finished' when p_next_phase='lobby' then 'lobby' else 'active' end,
    round_version=round_version+1, updated_at=now() where id=r.id;
  return jsonb_build_object('ok',true,'phase',p_next_phase,'round',next_round,'version',r.round_version+1,
    'deadline',(select phase_deadline from public.rooms where id=r.id));
end $$;

create or replace function public.submit_room_action(
  p_code text,p_round integer,p_player_id text,p_move text,p_target_id text default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype; inserted_id uuid;
begin
  select * into r from public.rooms where code=p_code for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if r.phase<>'action' or r.round<>p_round then raise exception 'ACTION_PHASE_CLOSED'; end if;
  if r.phase_deadline is not null and r.phase_deadline<=now() then raise exception 'ACTION_DEADLINE_PASSED'; end if;
  if not exists(select 1 from public.players where room_id=r.id and id=p_player_id) then raise exception 'PLAYER_NOT_IN_ROOM'; end if;
  if p_target_id is not null and not exists(select 1 from public.players where room_id=r.id and id=p_target_id) then raise exception 'TARGET_NOT_IN_ROOM'; end if;
  insert into public.actions(room_id,round,player_id,move,target_id) values(r.id,p_round,p_player_id,p_move,p_target_id)
    on conflict(room_id,round,player_id) do nothing returning id into inserted_id;
  if inserted_id is null then raise exception 'ACTION_ALREADY_LOCKED'; end if;
  return jsonb_build_object('ok',true,'action_id',inserted_id);
end $$;

create or replace function public.fill_missing_defends(p_code text,p_round integer)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype; inserted_count integer;
begin
  select * into r from public.rooms where code=p_code for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  if r.phase<>'action' or r.round<>p_round then raise exception 'ACTION_PHASE_CLOSED'; end if;
  if r.phase_deadline is not null and r.phase_deadline>now() then raise exception 'ACTION_WINDOW_OPEN'; end if;
  insert into public.actions(room_id,round,player_id,move,target_id)
    select r.id,p_round,p.id,'DEFEND',null from public.players p where p.room_id=r.id
      and not exists(select 1 from public.actions a where a.room_id=r.id and a.round=p_round and a.player_id=p.id)
    on conflict(room_id,round,player_id) do nothing;
  get diagnostics inserted_count=row_count;
  return jsonb_build_object('ok',true,'defends_locked',inserted_count);
end $$;

create or replace function public.request_alliance(
  p_code text,p_round integer,p_from text,p_to text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype; request_id uuid;
begin
  select * into r from public.rooms where code=p_code for update;
  if not found or r.phase<>'alliance' or r.round<>p_round then raise exception 'ALLIANCE_PHASE_CLOSED'; end if;
  if p_from=p_to or not exists(select 1 from public.players where room_id=r.id and id=p_from) or not exists(select 1 from public.players where room_id=r.id and id=p_to) then raise exception 'INVALID_PLAYER'; end if;
  if exists(select 1 from public.alliances a where a.room_id=r.id and p_to=any(a.member_ids)) then raise exception 'PLAYER_ALREADY_ALLIED'; end if;
  if exists(select 1 from public.alliances a where a.room_id=r.id and p_from=any(a.member_ids) and cardinality(a.member_ids)>=3) then raise exception 'SQUAD_FULL'; end if;
  insert into public.pending_alliances(room_id,round,from_player_id,to_player_id,expires_at)
    values(r.id,p_round,p_from,p_to,now()+interval '20 seconds') returning id into request_id;
  return jsonb_build_object('ok',true,'request_id',request_id);
end $$;

create or replace function public.respond_alliance(
  p_request_id uuid,p_player_id text,p_accept boolean
) returns jsonb language plpgsql security definer set search_path=public as $$
declare q public.pending_alliances%rowtype; r public.rooms%rowtype; a public.alliances%rowtype;
begin
  select * into q from public.pending_alliances where id=p_request_id for update;
  if not found or q.to_player_id<>p_player_id then raise exception 'INVITE_NOT_FOUND'; end if;
  select * into r from public.rooms where id=q.room_id for update;
  if q.status<>'pending' or q.expires_at<=now() or r.phase<>'alliance' or r.round<>q.round then
    update public.pending_alliances set status='expired' where id=q.id and status='pending'; raise exception 'INVITE_EXPIRED';
  end if;
  if not p_accept then update public.pending_alliances set status='declined' where id=q.id; return jsonb_build_object('ok',true,'accepted',false); end if;
  select * into a from public.alliances where room_id=r.id and q.from_player_id=any(member_ids) for update;
  if found then
    if cardinality(a.member_ids)>=3 or exists(select 1 from public.alliances where room_id=r.id and q.to_player_id=any(member_ids)) then raise exception 'SQUAD_FULL_OR_PLAYER_ALLIED'; end if;
    update public.alliances set member_ids=array_append(member_ids,q.to_player_id) where id=a.id;
  else
    if exists(select 1 from public.alliances where room_id=r.id and q.to_player_id=any(member_ids)) then raise exception 'PLAYER_ALREADY_ALLIED'; end if;
    insert into public.alliances(room_id,member_ids) values(r.id,array[q.from_player_id,q.to_player_id]);
  end if;
  update public.pending_alliances set status='accepted' where id=q.id;
  return jsonb_build_object('ok',true,'accepted',true);
end $$;

create or replace function public.choose_room_team(p_code text,p_round integer,p_player_id text,p_team text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype;
begin
  if p_team not in ('loyalist','rebel') then raise exception 'INVALID_TEAM'; end if;
  select * into r from public.rooms where code=p_code for update;
  if not found or r.phase<>'alliance' or r.round<>p_round or p_round<2 then raise exception 'TEAM_PHASE_CLOSED'; end if;
  update public.players set team=p_team where room_id=r.id and id=p_player_id and not is_master;
  if not found then raise exception 'PLAYER_NOT_IN_ROOM_OR_IS_MASTER'; end if;
  return jsonb_build_object('ok',true,'team',p_team);
end $$;

-- Called only after the server has run resolveRound() against the locked DB snapshot.
-- The row lock + expected version + unique round log make the write idempotent.
create or replace function public.commit_room_round(
  p_code text,p_round integer,p_expected_version bigint,p_result jsonb,p_actions jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.rooms%rowtype; player_count integer; result_count integer; row_player jsonb; row_alliance jsonb; log_row public.round_logs%rowtype;
begin
  select * into r from public.rooms where code=p_code for update;
  if not found then raise exception 'ROOM_NOT_FOUND'; end if;
  select * into log_row from public.round_logs where room_id=r.id and round=p_round;
  if found then return jsonb_build_object('ok',true,'duplicate',true,'events',log_row.events,'balances',log_row.balances); end if;
  if r.round_version<>p_expected_version or r.round<>p_round or r.phase<>'action' then raise exception 'STALE_ROUND_VERSION'; end if;
  select count(*) into player_count from public.players where room_id=r.id;
  select jsonb_array_length(coalesce(p_result->'players','[]'::jsonb)) into result_count;
  if result_count<>player_count then raise exception 'PLAYER_RESULT_COUNT_MISMATCH'; end if;
  for row_player in select value from jsonb_array_elements(p_result->'players') loop
    update public.players set diamonds=(row_player->>'diamonds')::integer,
      is_master=coalesce((row_player->>'isMaster')::boolean,false),crown=coalesce((row_player->>'crown')::boolean,false),team=coalesce(row_player->>'team','free')
      where id=row_player->>'id' and room_id=r.id;
    if not found then raise exception 'RESULT_PLAYER_NOT_IN_ROOM'; end if;
  end loop;
  if r.tournament_id is not null and r.heat_number>0 and p_round=5 then
    update public.tournament_heats h set winner_player_id=champion.id,
      winner=jsonb_build_object('id',champion.id,'name',champion.name,'avatar',champion.avatar,'diamonds',champion.diamonds,'heat',r.heat_number)
      from (select id,name,avatar,diamonds from public.players where room_id=r.id order by diamonds desc,name asc limit 1) champion
      where h.tournament_id=r.tournament_id and h.room_id=r.id;
  end if;
  insert into public.round_logs(room_id,round,actions,events,balances)
    values(r.id,p_round,coalesce(p_actions,'[]'::jsonb),coalesce(p_result->'events','[]'::jsonb),
      coalesce((select jsonb_agg(jsonb_build_object('id',value->>'id','diamonds',value->>'diamonds')) from jsonb_array_elements(p_result->'players')),'[]'::jsonb));
  delete from public.alliances where room_id=r.id;
  for row_alliance in select value from jsonb_array_elements(coalesce(p_result->'alliances','[]'::jsonb)) loop
    insert into public.alliances(id,room_id,member_ids) values((row_alliance->>'id')::uuid,r.id,
      array(select jsonb_array_elements_text(row_alliance->'memberIds')));
  end loop;
  update public.rooms set phase='resolution',phase_deadline=now()+interval '10 seconds',
    status='active',round_version=round_version+1,updated_at=now() where id=r.id;
  return jsonb_build_object('ok',true,'duplicate',false,'result',p_result,'version',r.round_version+1,
    'deadline',(select phase_deadline from public.rooms where id=r.id));
end $$;

-- One call partitions the lobby atomically. Heat sizes differ by at most one and are at most 8.
create or replace function public.start_tournament(p_code text,p_host_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare src public.rooms%rowtype; tour_id uuid; tour_code text; total integer; heat_count integer; i integer; heat_id uuid; heat_code text; assignments jsonb:='[]'::jsonb;
begin
  select * into src from public.rooms where code=p_code for update;
  if not found or src.host_id<>p_host_id or src.phase<>'lobby' or not src.tournament then raise exception 'TOURNAMENT_NOT_AVAILABLE'; end if;
  select count(*) into total from public.players where room_id=src.id;
  if total<13 then raise exception 'TOURNAMENT_NEEDS_13_PLAYERS'; end if;
  heat_count:=ceil(total::numeric/8)::integer;
  tour_code:=upper(substr(encode(gen_random_bytes(5),'hex'),1,8));
  insert into public.tournaments(code,source_room_id) values(tour_code,src.id) returning id into tour_id;
  create temporary table mot_tournament_assignment(player_id text primary key,heat_no integer not null) on commit drop;
  insert into mot_tournament_assignment(player_id,heat_no)
    select id,ceil(row_number() over(order by joined_at,id)*heat_count::numeric/total)::integer from public.players where room_id=src.id;
  for i in 1..heat_count loop
    loop heat_code:=lpad((floor(random()*10000))::integer::text,4,'0'); exit when not exists(select 1 from public.rooms where code=heat_code); end loop;
    insert into public.rooms(code,host_id,status,phase,round,tournament,tournament_id,heat_number,round_version,phase_deadline)
      values(heat_code,p_host_id,'active','alliance',1,false,tour_id,i,1,now()+interval '20 seconds') returning id into heat_id;
    insert into public.tournament_heats(tournament_id,heat_number,room_id) values(tour_id,i,heat_id);
    with moved as (
      update public.players p set room_id=heat_id from mot_tournament_assignment n where p.id=n.player_id and n.heat_no=i and p.room_id=src.id returning p.id,p.name,p.avatar,p.diamonds,p.team,p.is_master,p.crown)
    select assignments || jsonb_build_object('heat',i,'code',heat_code,'roomId',heat_id,'players',coalesce(jsonb_agg(jsonb_build_object('id',id,'name',name,'avatar',avatar,'diamonds',diamonds,'team',team,'isMaster',is_master,'crown',crown)),'[]'::jsonb)) into assignments from moved;
  end loop;
  update public.rooms set phase='finished',status='finished',tournament_id=tour_id,round_version=round_version+1,updated_at=now() where id=src.id;
  return jsonb_build_object('ok',true,'tournamentId',tour_id,'tournamentCode',tour_code,'heats',assignments);
end $$;

-- Finish heats and create one durable finale room when the last heat resolves.
create or replace function public.create_tournament_finale(p_tournament_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare t public.tournaments%rowtype; c text; rid uuid; winners text[]; winner_count integer;
begin
  select * into t from public.tournaments where id=p_tournament_id for update;
  if not found or t.status<>'heats' then return jsonb_build_object('ok',false); end if;
  if exists(select 1 from public.rooms where tournament_id=t.id and heat_number>0 and (round<5 or phase not in ('resolution','finished'))) then return jsonb_build_object('ok',true,'waiting',true); end if;
  with champions as (
    select distinct on (r.id) p.id,p.name,p.avatar,p.diamonds,p.team,r.id room_id,r.heat_number
    from public.rooms r join public.players p on p.room_id=r.id
    where r.tournament_id=t.id and r.heat_number>0 order by r.id,p.diamonds desc,p.name asc
  ) update public.tournament_heats h set winner_player_id=c.id,
    winner=jsonb_build_object('id',c.id,'name',c.name,'avatar',c.avatar,'diamonds',c.diamonds,'heat',c.heat_number)
    from champions c where h.room_id=c.room_id;
  select array_agg(winner_player_id) into winners from public.tournament_heats where tournament_id=t.id;
  winner_count:=coalesce(cardinality(winners),0);
  if winner_count<2 then raise exception 'NOT_ENOUGH_HEAT_WINNERS'; end if;
  loop c:=lpad((floor(random()*10000))::integer::text,4,'0'); exit when not exists(select 1 from public.rooms where code=c); end loop;
  insert into public.rooms(code,host_id,status,phase,round,tournament,tournament_id,heat_number,round_version,phase_deadline)
    values(c,(select host_id from public.rooms where id=t.source_room_id),'active','alliance',1,false,t.id,0,1,now()+interval '20 seconds') returning id into rid;
  update public.players set room_id=rid,diamonds=diamonds+50,team='free',is_master=false,crown=true where id=any(winners);
  update public.tournaments set status='finale',finale_room_id=rid where id=t.id;
  return jsonb_build_object('ok',true,'finaleCode',c,'finaleRoomId',rid,'winnerIds',to_jsonb(winners));
end $$;

create or replace function public.get_tournament(p_code text)
returns jsonb language sql stable security definer set search_path=public as $$
 select jsonb_build_object('tournament',to_jsonb(t),'heats',coalesce((select jsonb_agg(jsonb_build_object('code',r.code,'heat',r.heat_number,'phase',r.phase,'round',r.round,'status',r.status,'winner',h.winner,'players',(select jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'avatar',p.avatar,'diamonds',p.diamonds,'isMaster',p.is_master,'crown',p.crown) order by p.diamonds desc) from public.players p where p.room_id=r.id))) from public.tournament_heats h join public.rooms r on r.id=h.room_id where h.tournament_id=t.id),'[]'::jsonb),'finaleCode',(select code from public.rooms where id=t.finale_room_id),'finaleRoomId',t.finale_room_id)
 from public.tournaments t where t.code=p_code;
$$;

revoke all on function public.advance_room_phase(text,bigint,text,text) from public,anon,authenticated;
revoke all on function public.submit_room_action(text,integer,text,text,text) from public,anon,authenticated;
revoke all on function public.fill_missing_defends(text,integer) from public,anon,authenticated;
revoke all on function public.request_alliance(text,integer,text,text) from public,anon,authenticated;
revoke all on function public.respond_alliance(uuid,text,boolean) from public,anon,authenticated;
revoke all on function public.choose_room_team(text,integer,text,text) from public,anon,authenticated;
revoke all on function public.commit_room_round(text,integer,bigint,jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.start_tournament(text,text) from public,anon,authenticated;
revoke all on function public.create_tournament_finale(uuid) from public,anon,authenticated;
revoke all on function public.get_tournament(text) from public,anon,authenticated;
grant execute on function public.advance_room_phase(text,bigint,text,text) to service_role;
grant execute on function public.submit_room_action(text,integer,text,text,text) to service_role;
grant execute on function public.fill_missing_defends(text,integer) to service_role;
grant execute on function public.request_alliance(text,integer,text,text) to service_role;
grant execute on function public.respond_alliance(uuid,text,boolean) to service_role;
grant execute on function public.choose_room_team(text,integer,text,text) to service_role;
grant execute on function public.commit_room_round(text,integer,bigint,jsonb,jsonb) to service_role;
grant execute on function public.start_tournament(text,text) to service_role;
grant execute on function public.create_tournament_finale(uuid) to service_role;
grant execute on function public.get_tournament(text) to service_role;

alter table public.rooms enable row level security;
alter table public.players enable row level security;
alter table public.alliances enable row level security;
alter table public.actions enable row level security;
alter table public.round_logs enable row level security;
alter table public.tournaments enable row level security;
alter table public.tournament_heats enable row level security;
alter table public.pending_alliances enable row level security;
-- Public lobby/leaderboard read access; only trusted API routes mutate game state.
drop policy if exists "Public can read rooms" on public.rooms;
create policy "Public can read rooms" on public.rooms for select to anon, authenticated using (true);
drop policy if exists "Public can read players" on public.players;
create policy "Public can read players" on public.players for select to anon, authenticated using (true);
drop policy if exists "Public can read alliances" on public.alliances;
create policy "Public can read alliances" on public.alliances for select to anon, authenticated using (true);
drop policy if exists "Public can read actions" on public.actions;
create policy "Public can read actions" on public.actions for select to anon, authenticated using (true);
drop policy if exists "Public can read round logs" on public.round_logs;
create policy "Public can read round logs" on public.round_logs for select to anon, authenticated using (true);
drop policy if exists "Public can read tournaments" on public.tournaments;
create policy "Public can read tournaments" on public.tournaments for select to anon, authenticated using (true);
drop policy if exists "Public can read tournament heats" on public.tournament_heats;
create policy "Public can read tournament heats" on public.tournament_heats for select to anon, authenticated using (true);
drop policy if exists "Public can read pending alliances" on public.pending_alliances;
create policy "Public can read pending alliances" on public.pending_alliances for select to anon, authenticated using (true);
grant usage on schema public to anon,authenticated,service_role;
grant select on public.rooms,public.players,public.alliances,public.actions,public.round_logs,public.tournaments,public.tournament_heats,public.pending_alliances to anon,authenticated;
grant all on public.rooms,public.players,public.alliances,public.actions,public.round_logs,public.tournaments,public.tournament_heats,public.pending_alliances to service_role;
grant usage,select on all sequences in schema public to service_role;

do $$ begin
  alter publication supabase_realtime add table public.rooms;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.players;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.alliances;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.actions;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.round_logs;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.pending_alliances;
exception when duplicate_object then null;
end $$;
do $$ begin
  alter publication supabase_realtime add table public.tournament_heats;
exception when duplicate_object then null;
end $$;
