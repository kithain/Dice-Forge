// Isolated security regression tests; no hosted services or real user data.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
const runtime = process.argv[2];
if (!runtime) throw Error('Pass a runtime directory containing node_modules/embedded-postgres.');
const { default: EmbeddedPostgres } = await import(pathToFileURL(path.resolve(runtime, 'node_modules/embedded-postgres/dist/index.js')));
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
let checks=0;
const check=(value,label)=>{assert(value,label);checks++;console.log('PASS',label);};
const listener=net.createServer(); await new Promise(r=>listener.listen(0,'127.0.0.1',r)); const port=listener.address().port; await new Promise(r=>listener.close(r));
const engine=new EmbeddedPostgres({databaseDir:path.join(os.tmpdir(),'diceforge-security-db-'+randomUUID()),user:'postgres',password:randomUUID(),port,persistent:true,initdbFlags:['--encoding=UTF8','--locale=C'],postgresFlags:['-h','127.0.0.1','-c','log_min_error_statement=panic']});
let db;
try {
await engine.initialise(); await engine.start(); await engine.createDatabase('audit'); db=engine.getPgClient('audit','127.0.0.1'); await db.connect();
await db.query("set timezone='UTC'");
await db.query(`create role anon; create role authenticated; create role service_role; create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}');
create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
create function auth.role() returns text language sql stable as 'select current_setting(''request.jwt.claim.role'',true)';
grant usage on schema public,auth to authenticated,anon;
create table public.rolls(id bigint generated always as identity primary key,created_at timestamptz not null default now(),room_code text not null,user_id uuid,player_name text not null,expression text not null,rolls_detail text default '',total int default 0,is_crit boolean default false,is_fail boolean default false,is_hidden boolean default false);
create view public.rolls_personnages as select * from public.rolls;
create publication supabase_realtime;`);
for(const file of ['supabase-personnages.sql','supabase-pj-sheets.sql','supabase-inventory.sql','supabase-auth.sql'])await db.query(await fs.readFile(path.join(root,file),'utf8'));
const migrate=async file=>{await db.query(await fs.readFile(path.join(root,'migrations/character-v2',file),'utf8'));};
for(const f of ['schema.sql','api.sql','save-fixes.sql'])await migrate(f);
const catalog=JSON.parse(await fs.readFile(path.join(root,'migrations/character-v2/catalog.json'),'utf8'));
for(const s of catalog.skills)await db.query('insert into diceforge_v2.skill_catalog(id,name,legacy_index)values($1,$2,$3)',[s.id,s.name,catalog.legacy_catalogs.brp_57_v1.indexOf(s.id)]);
for(const s of catalog.spells)await db.query('insert into diceforge_v2.spell_catalog(id,name)values($1,$2)',[s.id,s.name]);
const mj=randomUUID(),player=randomUUID();
await db.query('insert into auth.users(id,email)values($1,$2),($3,$4)',[mj,'mj@diceforge.app',player,'outsider@diceforge.app']);
const login=async uid=>db.query("select set_config('request.jwt.claim.sub',$1,false)",[uid||'']);
await login(mj); await db.query("insert into public.rooms(room_code,owner_id,owner_name)values('4SSU',$1,'MJ')",[mj]);await db.query("insert into public.room_members(room_code,user_id,player_name)values('4SSU',$1,'MJ')",[mj]);
await db.query('update diceforge_v2.configuration set enabled=true');await db.query("select public.df_link_campaign_room(null,'4SSU')");
for(const f of ['creation-lock.sql','progression.sql','progression-publication.sql','spell-learning.sql','character-roster.sql','recipe-corrections.sql','character-generation.sql','creation-budget.sql','checked-save.sql','complete-creation-budget.sql','unplayed-presets.sql','character-deletion.sql','mj-notebook-sources.sql','campaign-sheet-copy.sql','campaign-valombre.sql','campaign-management.sql']){await migrate(f);}
await db.query(await fs.readFile(path.join(root,'supabase-verbal-overlay.sql'),'utf8'));
const migration=await fs.readFile(path.join(root,'migrations/character-v2/20261106141526_security_skill_bases.sql'),'utf8');
const clientSkills=(await import('data:text/javascript,'+encodeURIComponent(await fs.readFile(path.join(root,'js/brp-skills.js'),'utf8')))).BRP_SKILLS;
const sheetSource=await fs.readFile(path.join(root,'js/pj-sheet.js'),'utf8');
const baseSource=sheetSource.slice(sheetSource.indexOf('function automaticSkillBase('),sheetSource.indexOf('function updateSkillCalculations('));
const clientBase=(skill,stats,profession)=>Math.min(100,new Function('numberValue','fieldValue',baseSource+'return automaticSkillBase;')(
 key=>Number(stats[key])||0,()=>profession)(skill.name,clientSkills.find(s=>s[0]===skill.name)[1]));
const professionSkills=new Set((await db.query("select skills from diceforge_v2.profession_skills where profession='Guerrier'")).rows[0].skills);
await login(player);
await db.query('set role authenticated');
await db.query("insert into public.room_members(room_code,user_id,player_name) values('4SSU',auth.uid(),'Security fixture')");
const rpc=async(operation,filters,payload)=>(await db.query('select public.df_character_query($1,$2,$3,$4,$5) result',
 ['pj_sheets',operation,filters,payload,'4SSU'])).rows[0].result;
const read=async id=>(await rpc('read',{id},null)).rows[0];
const write=async(row,data)=>(await rpc('upsert',{id:row.id},{user_id:player,character_name:row.character_name,
 sheet_data:data,expected_revision:row.revision})).rows[0];
const validate=async row=>(await db.query('select public.df_validate_creation($1,$2,$3) result',[row.id,'4SSU',row.revision])).rows[0].result;
const generate=async name=>{
 await db.query("select public.df_character_roster('4SSU','new')");
 const generated=(await db.query("select public.df_generate_character('4SSU','create',null,$1,'{}',$2) result",
  [{nom:name,espece:'Humain',profession:'Guerrier'},randomUUID()])).rows[0].result;
 return read(generated.state_id);
};
function completeData(row,forged=false) {
 const data=structuredClone(row.sheet_data);
 let remaining=325+Number(data.stats.intelligence)*10;
 data.skills=catalog.skills.map(skill=>{
  const base=clientBase(skill,data.stats,'Guerrier');
  const eligible=professionSkills.has(skill.id)&&(!forged||skill.id!=='skill.bagarre');
  const points=eligible?Math.min(forged?100:100-base,remaining):0;
  remaining-=points;
  return {id:skill.id,name:skill.name,base:forged?100-points:base,points,score:forged?100:base+points,checked:false};
 });
 assert.equal(remaining,0,'Fixture fully spends the legitimate creation budget');
 data.spells=[];
 return data;
}
// Preserve an already played historical allocation, while rejecting the same values in drafts.
let legacy=await generate('Historical security fixture');
legacy=await write(legacy,completeData(legacy,true));
await validate(legacy); legacy=await read(legacy.id);
let oldDraft=await generate('Draft saved before security upgrade');
oldDraft=await write(oldDraft,completeData(oldDraft,true));
await db.query('reset role');
const snapshot=async()=>(await db.query('select id,diceforge_v2.sheet(id) sheet,diceforge_v2.inventory(id) inventory from diceforge_v2.states order by id')).rows;
const before=await snapshot();
// Exercise the exact incremental release builder on a synthetic snapshot.
const snapshotQueries=await db.query(await fs.readFile(path.join(root,'migrations/character-v2/release-snapshot.sql'),'utf8'));
const serverSnapshot=snapshotQueries.at(-1).rows[0].backup;
const releaseDirectory=await fs.mkdtemp(path.join(os.tmpdir(),'diceforge-security-release-'));
const snapshotFile=path.join(releaseDirectory,'synthetic-snapshot.json');
await fs.writeFile(snapshotFile,JSON.stringify(serverSnapshot));
const python=process.env.DICE_FORGE_TEST_PYTHON||(process.platform==='win32'?path.join(root,'Roll20/Webtracker/.venv/Scripts/python.exe'):'python3');
const built=spawnSync(python,[path.join(root,'scripts/build_production_release.py'),'--snapshot',snapshotFile,
 '--output',path.join(releaseDirectory,'sql'),'--migration','20261106141526_security_skill_bases.sql',
 '--backup-schema','diceforge_security_test'],{encoding:'utf8',windowsHide:true});
assert.equal(built.status,0,built.stderr||String(built.error));
await db.query(await fs.readFile(path.join(releaseDirectory,'sql/deploy-incremental.sql'),'utf8'));
check(true,'Exact generated incremental release installs on a synthetic copy');
assert.deepEqual(await snapshot(),before); check(true,'Migration does not rewrite existing data, revisions or allocations');
for(const profession of ['Guerrier','Érudit','Étudiant','Sorcier','Prêtre','Noble']) {
 const stats={intelligence:17,pouvoir:13,dexterite:15};
 for(const skill of catalog.skills) {
  const expected=clientBase(skill,stats,profession);
  const actual=(await db.query('select diceforge_v2.creation_skill_base($1,$2,$3) base',[skill.id,stats,profession])).rows[0].base;
  assert.equal(actual,expected,`${profession} ${skill.name}`);
 }
}
check(true,'Server bases match all 52 client rules across six professions, including derived scores');
assert.equal((await db.query("select diceforge_v2.creation_skill_base('skill.langue_divers','{\"intelligence\":21}','Guerrier') base")).rows[0].base,100);
check(true,'Characteristic-based skills are capped at 100');
for(const fn of ['creation_skill_base(text,jsonb,text)','check_creation_skill_bases(uuid)',
 'save_sheet(uuid,jsonb)','save_sheet_before_skill_base_security(uuid,jsonb)','guard_creation_skill_bases()']) {
 for(const role of ['anon','authenticated']) assert.equal((await db.query('select has_function_privilege($1,$2,\'EXECUTE\') allowed',
  [role,'diceforge_v2.'+fn])).rows[0].allowed,false);
}
check(true,'All new/preserved private functions deny browser execution');
await login(player); await db.query('set role authenticated');
await assert.rejects(validate(oldDraft),error=>error.code==='22023'&&error.message.includes('base attendue'));
assert.deepEqual(await read(oldDraft.id),oldDraft);
check(true,'Pre-existing forged draft cannot enter play; rejection is atomic');
await assert.rejects(write(oldDraft,oldDraft.sheet_data),error=>error.code==='22023');
let draft=await generate('Legitimate draft after security upgrade');
const valid=completeData(draft);
const forged=structuredClone(valid);
const fight=forged.skills.find(s=>s.id==='skill.bagarre'); fight.base=100; fight.points=0; fight.score=100;
await assert.rejects(write(draft,forged),error=>error.code==='22023'&&error.message.includes('base attendue'));
assert.deepEqual(await read(draft.id),draft);
check(true,'Original forged-base save is rejected without changing a revision or row');
const forgedScore=structuredClone(valid); forgedScore.skills.find(s=>s.id==='skill.estimation').score=99;
await assert.rejects(write(draft,forgedScore),error=>error.code==='22023');
check(true,'Client score must equal canonical base plus allocated points');
draft=await write(draft,valid); await validate(draft); draft=await read(draft.id);
check(draft.sheet_data.creation.phase==='play','Legitimate complete allocation saves and enters play');
legacy=await write(legacy,{...legacy.sheet_data,fields:{...legacy.sheet_data.fields,notes:'Historical notes still editable'}});
check(legacy.sheet_data.skills.find(s=>s.id==='skill.bagarre').base===100,'Validated historical allocations are preserved on ordinary saves');
// Canonicalizing a previously invalid draft remains possible.
oldDraft=await write(oldDraft,completeData(oldDraft)); await validate(oldDraft);
check((await read(oldDraft.id)).sheet_data.creation.phase==='play','An old invalid draft can be corrected and validated normally');
await db.query('reset role');
const targetCampaign=randomUUID();
await db.query("insert into diceforge_v2.campaigns(id,name,reference_room,owner_user_id) values($1,'Inherited fixture','4SSU',$2)",[targetCampaign,mj]);
const inherited=(await db.query('select diceforge_v2.copy_campaign_sheet($1,$2) id',[legacy.character_id,targetCampaign])).rows[0].id;
check((await db.query("select phase from diceforge_v2.creation_states where state_id=$1",[inherited])).rows[0].phase==='play','Trusted campaign inheritance still preserves played snapshots');
assert.equal((await db.query("select base from diceforge_v2.skills where state_id=$1 and skill_id='skill.bagarre'",[inherited])).rows[0].base,100);
const stable=await snapshot(); await db.query(migration); assert.deepEqual(await snapshot(),stable);
check(true,'Reapplying migration is idempotent and does not recursively wrap persistence');
await db.query("set diceforge.allow_release_restore='yes'");
await db.query(await fs.readFile(path.join(releaseDirectory,'sql/restore-before-release.sql'),'utf8'));
assert.deepEqual(await snapshot(),before);
check(true,'Generated rollback restores the exact pre-patch application data');
const restoredConstraints=(await db.query("select n.nspname as schema,c.relname as table,k.conname as name,k.contype as kind,pg_get_constraintdef(k.oid) as definition from pg_constraint k join pg_class c on c.oid=k.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','diceforge_v2')")).rows;
const normalize=rows=>rows.map(r=>JSON.stringify([r.schema,r.table,r.name,r.kind,r.definition])).sort();
assert.deepEqual(normalize(restoredConstraints),normalize(serverSnapshot.constraints));
check(true,'Rollback preserves public/private constraints, including cross-schema campaign foreign keys');
console.log(`Security SQL regression: ${checks} checks passed.`);
} finally {if(db)await db.end();await engine.stop();}
