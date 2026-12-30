// Installe le SQL exact produit par build_supabase_test.py sur un PostgreSQL isolé.
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

const runtime = process.argv[2];
if (!runtime) throw Error('Indiquez le dossier contenant node_modules/embedded-postgres.');
const { default: EmbeddedPostgres } = await import(pathToFileURL(path.resolve(runtime, 'node_modules/embedded-postgres/dist/index.js')));
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let checks = 0;
const pass = label => { checks++; console.log('PASS', label); };

const work = await fs.mkdtemp(path.join(os.tmpdir(), 'diceforge-bootstrap-'));
const python = process.env.DICE_FORGE_TEST_PYTHON
  || (process.platform === 'win32' ? path.join(root, 'Roll20/Webtracker/.venv/Scripts/python.exe') : 'python3');
const built = spawnSync(python, [path.join(root, 'scripts/build_supabase_test.py'), '--project-ref', 'synthetic', '--output', path.join(work, 'sql')], { encoding: 'utf8', windowsHide: true });
assert.equal(built.status, 0, built.stderr || String(built.error));
const accounts = JSON.parse(await fs.readFile(path.join(work, 'sql/accounts.json'), 'utf8')).accounts;
const [mj, player] = accounts;

const listener = net.createServer();
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const engine = new EmbeddedPostgres({ databaseDir: path.join(work, 'db'), user: 'postgres', password: randomUUID(), port, persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1', '-c', 'log_min_error_statement=panic'] });
let db;
try {
  await engine.initialise();
  await engine.start();
  await engine.createDatabase('recette');
  db = engine.getPgClient('recette', '127.0.0.1');
  await db.connect();
  // Minimum fourni par un projet Supabase vide.
  await db.query(`create role anon; create role authenticated; create role service_role;
    create schema extensions; create schema auth;
    grant usage on schema public, auth to anon, authenticated;
    create table auth.users(instance_id uuid, id uuid primary key, aud text, role text, email text, encrypted_password text,
      email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb default '{}', created_at timestamptz, updated_at timestamptz,
      confirmation_token text, email_change text, email_change_token_new text, recovery_token text);
    create table auth.identities(id uuid primary key, user_id uuid, provider_id text, identity_data jsonb, provider text, created_at timestamptz, updated_at timestamptz);
    create function auth.uid() returns uuid language sql stable as 'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    create function auth.role() returns text language sql stable as 'select current_setting(''request.jwt.claim.role'',true)';
    create publication supabase_realtime;`);
  await db.query(await fs.readFile(path.join(work, 'sql/install-base-test.sql'), 'utf8'));
  pass('Le SQL généré s’installe en une transaction sur une base vide');

  const as = async (account, sql, values = []) => {
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [account.id]);
    await db.query('set role authenticated');
    try { return (await db.query(sql, values)).rows; } finally { await db.query('reset role'); }
  };

  const [{ result: list }] = await as(mj, "select public.df_campaigns('list') result");
  assert.equal(list.campaigns.length, 1);
  assert.equal(list.campaigns[0].name, 'Recette');
  assert.equal(list.campaigns[0].room_count, 2);
  pass('TEST et TST2 partagent la campagne Recette');
  const [{ result: created }] = await as(mj, "select public.df_create_session_room('TEST','TST3','MJ Test',$1) result", [list.campaigns[0].id]);
  assert.equal(created.room_code, 'TST3');
  await assert.rejects(as(player, "select public.df_create_session_room(null,'TST4','Joueur Test',$1)", [list.campaigns[0].id]), { code: '42501' });
  pass('Seul le MJ crée un salon dans la campagne');

  const draw = { visible: true, new_draw: true, draw_id: 'a'.repeat(32), character: 'Apprenti Test', approach: 'Persuader',
    words: ['un', 'deux', 'trois', 'quatre', 'cinq'].map(word => ({ word, used: false, discarded: false })) };
  await as(player, "select public.df_publish_verbal_overlay('TEST',$1)", [draw]);
  assert.equal((await db.query("select count(*)::int n from public.obs_verbal_states where room_code='TEST'")).rows[0].n, 1);
  pass('La joute verbale est publiée pour OBS');

  // Règles de jets : D100 imposé, compétence synthétique du PJ de recette.
  const state = (await db.query('select id from diceforge_v2.states limit 1')).rows[0].id;
  await db.query('set session_replication_role=replica');
  const skill = async (id, base, score) => {
    await db.query('delete from diceforge_v2.skills where state_id=$1 and skill_id=$2', [state, id]);
    await db.query("insert into diceforge_v2.skills(id,state_id,skill_id,base,points,score,checked,legacy_index,raw_payload) select gen_random_uuid(),$1,id,$3,$4,$5,false,legacy_index,'{}' from diceforge_v2.skill_catalog where id=$2", [state, id, base, score - base, score]);
  };
  await skill('skill.escalade', 40, 40);
  await skill('skill.alchimie', 1, 30);
  await db.query('set session_replication_role=origin');
  const roll = async (id, malus, die, difficulty = 'normal') => {
    await db.query(`create or replace function diceforge_v2.roll_d100() returns integer language sql as 'select ${Number(die)}'`);
    return (await as(player, "select public.df_roll_skill_test($1,'TEST','skill',$2,$3,$4,$5) result", [state, id, difficulty, malus, randomUUID()]))[0].result;
  };
  const cases = [
    ['skill.escalade', 30, 10, true, 0, 'seconde défense à −30 : seuil 10'],
    ['skill.escalade', 60, 5, true, 5, 'malus −60, base 40 : 05 réussit'],
    ['skill.escalade', 90, 6, false, 5, 'malus −90, base 40 : 06 échoue'],
    ['skill.alchimie', 40, 2, false, 0, 'base 1 % : 02 échoue'],
    ['skill.alchimie', 40, 1, true, 0, 'base 1 % : 01 réussit'],
  ];
  for (const [id, malus, die, success, guaranteed, label] of cases) {
    const result = await roll(id, malus, die);
    assert.equal(result.success, success, label);
    assert.equal(result.guaranteed, guaranteed, label);
    pass(label);
  }
  assert.equal((await roll('skill.escalade', 60, 3, 'impossible')).success, false);
  pass('Impossible ne donne pas la chance minimale');
  for (const malus of [-10, 35, 110]) await assert.rejects(roll('skill.escalade', malus, 50), { code: '22023' });
  pass('Malus hors dizaines ou hors bornes refusés');
  console.log(`${checks} contrôles de l’installation de recette réussis.`);
} finally {
  if (db) await db.end();
  await engine.stop();
  await fs.rm(work, { recursive: true, force: true });
}
