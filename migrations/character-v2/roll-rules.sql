-- Règles de campagne « Combat » et « Résolution BRP » :
-- défenses successives à −30, −60, −90 (malus cumulables par dizaines jusqu'à −100)
-- et réussite sur 01–05 conservée si la base de la compétence est d'au moins 5 %.
-- À appliquer après recipe-corrections.sql. Remplace une seule fonction,
-- ne modifie aucune donnée et peut être réexécuté.
begin;
create or replace function public.df_roll_skill_test(p_state uuid,p_room text,p_resource text,p_id text,p_difficulty text,p_malus integer,p_request uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare s diceforge_v2.states; previous diceforge_v2.skill_roll_receipts; score integer; base_score integer; threshold integer; guaranteed integer; roll_value integer; fumble integer; success boolean; marked boolean; result jsonb;
begin
 select st.* into s from diceforge_v2.states st join diceforge_v2.characters c on c.id=st.character_id
 join diceforge_v2.campaign_rooms r on r.campaign_id=st.campaign_id and r.room_code=p_room
 where st.id=p_state and c.owner_user_id=auth.uid() and c.status='active' for update of st;
 if not found or not exists(select 1 from public.room_members where room_code=p_room and user_id=auth.uid()) then raise exception 'Fiche ou salon non autorisé.' using errcode='42501'; end if;
 if p_request is null or p_resource is null or p_resource not in ('skill','spell') or p_difficulty is null or p_difficulty not in ('easy','normal','hard','impossible') or p_malus is null or p_malus not between 0 and 100 or p_malus%10<>0 then raise exception 'Paramètres du jet invalides.' using errcode='22023'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_request::text,0));
 select * into previous from diceforge_v2.skill_roll_receipts where request_id=p_request;
 if found then
  if previous.actor<>auth.uid() or previous.state_id<>p_state or previous.room_code<>p_room or previous.resource<>p_resource or previous.resource_id<>p_id or previous.difficulty<>p_difficulty or previous.malus<>p_malus then raise exception 'Identité de requête réutilisée.' using errcode='22023'; end if;
  return previous.result;
 end if;
 if p_resource='skill' then select k.score,k.base into score,base_score from diceforge_v2.skills k where state_id=p_state and skill_id=p_id;
 else select coalesce(a.score+diceforge_v2.xp_total(p_state,'spell',p_id),coalesce((k.raw_payload->>'base')::integer,(s.stats->>'intelligence')::integer)+k.points) into score
  from diceforge_v2.spells k left join diceforge_v2.initial_allocations a on a.state_id=k.state_id and a.resource='spell' and a.resource_id=k.spell_id where k.state_id=p_state and k.spell_id=p_id;
 end if;
 if score is null then raise exception 'Compétence ou sort inconnu.' using errcode='22023'; end if;
 score:=greatest(0,least(100,score));
 threshold:=greatest(0,score-p_malus);
 threshold:=case p_difficulty when 'easy' then threshold*2 when 'hard' then ceil(threshold/2.0)::integer when 'impossible' then 0 else threshold end;
 -- Résolution BRP, point 4 : un malus ne supprime pas la chance minimale
 -- d'une compétence dont la base atteint 5 %.
 guaranteed:=case when p_resource='skill' and p_malus>0 and p_difficulty<>'impossible' and base_score>=5 and threshold<5 then 5 else 0 end;
 fumble:=case when threshold<=20 then 96 when threshold<=40 then 97 when threshold<=60 then 98 when threshold<=80 then 99 else 100 end;
 roll_value:=diceforge_v2.roll_d100();
 success:=roll_value<fumble and (roll_value=1 or (roll_value<=greatest(threshold,guaranteed) and (roll_value<96 or threshold>=100)));
 marked:=success and exists(select 1 from diceforge_v2.creation_states where state_id=p_state and phase='play') and exists(select 1 from diceforge_v2.xp_sessions where state_id=p_state and room_code=p_room and closed_at is null);
 if marked then
  perform set_config('diceforge_v2.marking_check','trusted_roll',true);
  if p_resource='skill' then update diceforge_v2.skills set checked=true where state_id=p_state and skill_id=p_id;
  else update diceforge_v2.spells set checked=true where state_id=p_state and spell_id=p_id; end if;
  perform set_config('diceforge_v2.marking_check','',true);
  update diceforge_v2.states set revision=revision+1,sheet_revision=sheet_revision+1,updated_at=clock_timestamp() where id=p_state;
 end if;
 result:=jsonb_build_object('roll',roll_value,'score',score,'threshold',threshold,'guaranteed',guaranteed,'success',success,'checked',marked);
 insert into diceforge_v2.skill_roll_receipts values(p_request,auth.uid(),p_state,p_room,p_resource,p_id,p_difficulty,p_malus,result,now());
 return result;
end $$;
revoke all on function public.df_roll_skill_test(uuid,text,text,text,text,integer,uuid) from public,anon;
grant execute on function public.df_roll_skill_test(uuid,text,text,text,text,integer,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
