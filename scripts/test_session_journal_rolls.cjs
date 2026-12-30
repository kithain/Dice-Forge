const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../js/session-journal-rolls.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(source.replace('export async function', 'async function') + '\nthis.fetchSessionRolls = fetchSessionRolls;', context);

function client({ total = 1201, serverCap = 500, failPage = -1, owner = 'mj', authenticated = true } = {}) {
  const calls = [];
  return {
    calls,
    auth: { getUser: async () => ({ data: { user: authenticated ? { id: 'mj' } : null } }) },
    from(table) {
      const query = { table };
      const builder = {
        select: (...value) => { query.select = value; return builder; },
        eq: (...value) => { query.eq = value; return builder; },
        neq: (...value) => { query.neq = value; return builder; },
        gte: (...value) => { query.gte = value; return builder; },
        lte: (...value) => { query.lte = value; return builder; },
        order: (...value) => { (query.orders ||= []).push(value); return builder; },
        maybeSingle: async () => ({ data: { owner_id: owner }, error: null }),
        range: async (start, end) => {
          calls.push({ ...query, range: [start, end] });
          if (calls.length === failPage) return { data: null, error: new Error('Network failure') };
          return { data: Array.from({ length: Math.max(0, Math.min(serverCap, end - start + 1, total - start)) }, (_, index) => ({ id: start + index + 1 })), count: total };
        },
      };
      return builder;
    },
  };
}

(async () => {
  const session = { room: '4SSU', started_at: '2026-11-26T19:00:00Z', rolls: [], roll_sync: {} };
  const until = '2026-11-26T23:00:00Z';
  const backend = client();
  const rolls = await context.fetchSessionRolls(backend, session, until);
  assert.equal(rolls.length, 1201, 'Les jets au-delà des limites de 20 et 1000 sont récupérés');
  assert.equal(new Set(rolls.map(r => r.id)).size, 1201);
  assert.deepEqual(backend.calls.map(q => q.range), [[0, 499], [500, 999], [1000, 1499]]);
  for (const query of backend.calls) {
    assert.deepEqual(query.eq, ['room_code', '4SSU']);
    assert.deepEqual(query.gte, ['created_at', session.started_at]);
    assert.deepEqual(query.lte, ['created_at', until]);
    assert.deepEqual(query.orders.map(([key]) => key), ['created_at', 'id']);
  }
  const capped = client({ total: 250, serverCap: 100 });
  assert.equal((await context.fetchSessionRolls(capped, session, until)).length, 250, 'Une limite serveur inférieure est respectée sans tronquer le journal');
  assert.equal(capped.calls.length, 3);
  const noRolls = client({ total: 0 });
  assert.equal((await context.fetchSessionRolls(noRolls, session, until)).length, 0);
  await assert.rejects(context.fetchSessionRolls(client({ failPage: 2 }), session, until), /Network failure/);
  const foreign = client({ owner: 'another-user' });
  await assert.rejects(context.fetchSessionRolls(foreign, session, until), /créateur/);
  assert.equal(foreign.calls.length, 0);
  await assert.rejects(context.fetchSessionRolls(client({ authenticated: false }), session, until), /Connectez-vous/);
  const incremental = client({ total: 0 });
  await context.fetchSessionRolls(incremental, { ...session, rolls: [{ created_at: '2026-11-26T20:00:00Z' }] }, until);
  assert.equal(incremental.calls[0].gte[1], '2026-11-26T20:00:00Z', 'Le dernier horodatage est inclus pour éviter les pertes à égalité');
  const recovery = client({ total: 0 });
  await context.fetchSessionRolls(recovery, { ...session, rolls: [{ created_at: '2026-11-26T20:00:00Z' }], roll_sync: { error: 'Interrupted' } }, until);
  assert.equal(recovery.calls[0].gte[1], session.started_at, 'Après échec, la séance entière est relue');
  console.log('Journal de séance : pagination, reprise, salle, dates et accès MJ validés.');
})().catch(error => { console.error(error); process.exitCode = 1; });
