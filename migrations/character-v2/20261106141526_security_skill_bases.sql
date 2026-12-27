-- Apply after the creation/progression and campaign migrations.
-- Existing rows, validated allocations and inherited campaign snapshots are preserved.
begin;

create or replace function diceforge_v2.creation_skill_base(p_skill text,p_stats jsonb,p_profession text)
returns integer language plpgsql immutable set search_path=pg_catalog as $$
declare result integer; intelligence integer:=coalesce(nullif(p_stats->>'intelligence','')::integer,0);
 dexterity integer:=coalesce(nullif(p_stats->>'dexterite','')::integer,0);
 profession text:=lower(translate(coalesce(p_profession,''),'ÉÈÊËÀÂÄÎÏÔÖÙÛÜÇ','éèêëàâäîïôöùûüç'));
begin
 case p_skill
  when 'skill.defense' then result:=dexterity*2;
  when 'skill.vol' then result:=(dexterity+1)/2;
  when 'skill.jeux' then result:=intelligence+coalesce(nullif(p_stats->>'pouvoir','')::integer,0);
  when 'skill.langue_divers' then result:=intelligence*5;
  when 'skill.alphabetisation_option' then
   result:=intelligence*case
    when position('érudit' in profession)>0 or position('étudiant' in profession)>0 then 5
    when position('sorcier' in profession)>0 or position('prêtre' in profession)>0 then 4
    when position('noble' in profession)>0 then 3 else 0 end;
  else
   select v.base into result from (values
    ('skill.estimation',15),('skill.art',5),('skill.artillerie',0),
    ('skill.marchandage',5),('skill.bagarre',25),('skill.escalade',40),
    ('skill.commandement',5),('skill.artisanat',5),('skill.demolition',1),
    ('skill.deguisement',1),('skill.conduite',20),('skill.arme_a_energie_divers',0),
    ('skill.etiquette_divers',5),('skill.baratin',5),('skill.manipulation_fine',5),
    ('skill.arme_a_feu_divers',0),('skill.premiers_secours',30),('skill.lutte',25),
    ('skill.arme_lourde_divers',0),('skill.se_cacher',10),('skill.intuition',5),
    ('skill.saut',25),('skill.connaissance_divers',5),('skill.ecouter',25),
    ('skill.medecine',5),('skill.arme_de_melee',0),('skill.arme_de_jet',0),
    ('skill.navigation',10),('skill.representation',5),('skill.intimidation_persuasion',15),
    ('skill.pilotage',1),('skill.psychotherapie',1),('skill.reparation',15),
    ('skill.recherche',25),('skill.equitation_divers',5),('skill.alchimie',1),
    ('skill.sens',10),('skill.tour_de_main',5),('skill.observation',25),
    ('skill.statut',15),('skill.discretion',10),('skill.strategie',1),
    ('skill.nage',25),('skill.enseignement',10),('skill.competence_technique_divers',5),
    ('skill.lancer',25),('skill.pistage',10)
   ) v(id,base) where v.id=p_skill;
 end case;
 if result is null then
  raise exception 'Base de compétence inconnue : %',p_skill using errcode='22023';
 end if;
 return greatest(0,least(100,result));
end $$;

create or replace function diceforge_v2.check_creation_skill_bases(p_state uuid)
returns void language plpgsql set search_path=pg_catalog as $$
declare s diceforge_v2.states; skill diceforge_v2.skills; expected integer;
begin
 -- Played and inherited baselines include historical adjustments and XP.
 if not exists(select 1 from diceforge_v2.creation_states where state_id=p_state and phase='draft') then return; end if;
 select * into strict s from diceforge_v2.states where id=p_state;
 for skill in select * from diceforge_v2.skills where state_id=p_state loop
  expected:=diceforge_v2.creation_skill_base(skill.skill_id,s.stats,s.fields->>'profession');
  if skill.base is distinct from expected or skill.points is null or skill.points<0
   or skill.score is distinct from expected+skill.points or skill.score not between 0 and 100 then
   raise exception 'Base ou score de compétence invalide : % (base attendue : %).',skill.skill_id,expected using errcode='22023';
  end if;
 end loop;
end $$;

-- Keep the compatibility persistence implementation private and guard its final state.
-- The exception rolls back all rows/revisions of a forged save atomically.
do $$ begin
 if to_regprocedure('diceforge_v2.save_sheet_before_skill_base_security(uuid,jsonb)') is null then
  alter function diceforge_v2.save_sheet(uuid,jsonb) rename to save_sheet_before_skill_base_security;
 end if;
end $$;
create or replace function diceforge_v2.save_sheet(p_state uuid,data jsonb)
returns void language plpgsql set search_path=pg_catalog as $$
begin
 perform diceforge_v2.save_sheet_before_skill_base_security(p_state,data);
 perform diceforge_v2.check_creation_skill_bases(p_state);
end $$;

create or replace function diceforge_v2.guard_creation_skill_bases()
returns trigger language plpgsql set search_path=pg_catalog as $$
begin
 if old.phase='draft' and new.phase='play' then
  perform diceforge_v2.check_creation_skill_bases(new.state_id);
 end if;
 return new;
end $$;
drop trigger if exists df_creation_skill_bases on diceforge_v2.creation_states;
create trigger df_creation_skill_bases before update on diceforge_v2.creation_states
 for each row execute function diceforge_v2.guard_creation_skill_bases();

revoke all on function diceforge_v2.creation_skill_base(text,jsonb,text),
 diceforge_v2.check_creation_skill_bases(uuid),diceforge_v2.save_sheet(uuid,jsonb),
 diceforge_v2.save_sheet_before_skill_base_security(uuid,jsonb),diceforge_v2.guard_creation_skill_bases()
 from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
