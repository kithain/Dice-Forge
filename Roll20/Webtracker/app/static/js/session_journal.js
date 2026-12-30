const $ = id => document.getElementById(id);
let state = null;
let selectedId = new URLSearchParams(location.search).get('session_id');
let syncing = false;
const localTime = at => new Date(at).toLocaleString('fr-FR');
const status = message => { $('journal-status').textContent = message; };

async function api(payload) {
  const url = '/api/journal' + (!payload && selectedId ? `?session_id=${encodeURIComponent(selectedId)}` : '');
  const response = await fetch(url, payload ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {});
  const result = await response.json();
  if (!response.ok || !result.success) throw new Error(result.message || 'Journal indisponible.');
  state = result;
  selectedId = result.session?.id || null;
  render();
  return result;
}

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content !== undefined) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function table(headers, rows) {
  const result = node('table');
  const head = node('tr');
  headers.forEach(value => head.append(node('th', value)));
  result.append(head);
  for (const cells of rows) {
    const row = node('tr');
    cells.forEach(value => row.append(node('td', value)));
    result.append(row);
  }
  return result;
}

const participantLabel = p => `${p.name}${p.token_number ? ` (pion ${p.token_number})` : ''}`;
const statuses = p => p.statuses.map(s => ({ Dead: 'Mort', Fled: 'En fuite', Unconscious: 'Inconscient', 'Major Wound': 'Blessure grave' }[s.name] || s.name) + (s.duration !== null ? ` (${s.duration} r)` : '')).join(', ') || 'Aucun état';

function render() {
  const session = state.session;
  const active = session && state.active_id === session.id;
  $('new-session-panel').hidden = Boolean(state.active_id);
  $('sessions').replaceChildren(...state.sessions.map(s => {
    const option = node('option', `${s.title} · ${localTime(s.started_at)}${s.ended_at ? '' : ' · En cours'}`);
    option.value = s.id;
    option.selected = s.id === selectedId;
    return option;
  }));
  $('session-content').hidden = !session;
  if (!session) return;
  $('session-title').textContent = session.title;
  $('session-info').textContent = `${session.room ? `Salle ${session.room} · ` : ''}${localTime(session.started_at)} → ${session.ended_at ? localTime(session.ended_at) : 'En cours'} · ${session.rolls.length} jet(s)`;
  $('end-session').hidden = !active;
  $('note-form').hidden = !active;
  $('sync-rolls').disabled = !session.room || syncing;
  $('sync-status').textContent = session.roll_sync.error || (session.roll_sync.until ? `Jets conservés localement jusqu’au ${localTime(session.roll_sync.until)}.` : 'Les jets n’ont pas encore été récupérés.');
  if (!session.room) $('sync-status').textContent = 'Séance sans salle : seuls le tracker et vos notes sont enregistrés.';
  $('export-md').href = `/api/journal/${session.id}/export?format=md`;
  $('export-json').href = `/api/journal/${session.id}/export?format=json`;
  if (document.activeElement !== $('audio-name')) $('audio-name').value = session.audio.name;
  const oldTarget = $('audio-target').value;
  const references = [{ at: session.started_at, message: 'Début de séance' }, ...session.timeline];
  $('audio-target').replaceChildren(...references.map(event => {
    const option = node('option', `${new Date(event.at).toLocaleTimeString('fr-FR')} · ${event.message.slice(0, 110)}`);
    option.value = event.at;
    return option;
  }));
  if (references.some(r => r.at === oldTarget)) $('audio-target').value = oldTarget;
  $('audio-anchors').textContent = `${session.audio.anchors.length} repère(s) : ` + session.audio.anchors.map(a => `${localTime(a.at)} → ${Math.floor(a.seconds / 3600).toString().padStart(2, '0')}:${Math.floor(a.seconds % 3600 / 60).toString().padStart(2, '0')}:${Math.floor(a.seconds % 60).toString().padStart(2, '0')}`).join(' ; ');
  $('combat-reports').replaceChildren(...session.combats.map(combat => {
    const card = node('article', undefined, 'combat-report');
    card.append(node('h3', combat.title), node('p', `${combat.ended_at ? combat.result_label : 'Combat en cours'} · ${combat.rounds} round(s)`));
    card.append(table(['Participant', 'PV', 'Sort / état'], combat.roster.map(p => [participantLabel(p), `${p.hp}/${p.hp_max}`, p.condition])));
    if (combat.notes) card.append(node('p', combat.notes));
    return card;
  }));
  if (!session.combats.length) $('combat-reports').append(node('p', 'Aucun combat journalisé.'));
  $('players-heading').textContent = session.ended_at ? 'État final des PJ' : 'Dernier état connu des PJ';
  $('final-players').replaceChildren(table(['PJ', 'PV', 'États'], Object.values(session.players).map(p => [participantLabel(p), `${p.hp}/${p.hp_max}`, p.removed ? p.condition : statuses(p)])));
  $('journal-timeline').replaceChildren(...session.timeline.map(event => {
    const row = node('tr');
    row.append(node('td', event.audio), node('td', new Date(event.at).toLocaleTimeString('fr-FR')), node('td', event.message));
    const action = node('td');
    const button = node('button', 'Caler ici', 'btn compact btn-muted');
    button.type = 'button';
    button.addEventListener('click', () => { $('audio-target').value = event.at; $('audio-position').focus(); $('audio-position').select(); });
    action.append(button); row.append(action);
    return row;
  }));
}

async function syncRolls() {
  const session = state?.session;
  if (!session?.room || syncing) return;
  syncing = true;
  render();
  const sessionId = session.id;
  try {
    const [{ getSupabaseClient }, { fetchSessionRolls }] = await Promise.all([
      import('/dice/js/supabase-client.js?v=20261003-roster'), import('/dice/js/session-journal-rolls.js'),
    ]);
    const until = session.ended_at || state.server_now;
    const rows = await fetchSessionRolls(getSupabaseClient(), session, until);
    for (let offset = 0; offset < rows.length || offset === 0; offset += 1000) {
      await api({ action: 'rolls', session_id: sessionId, until, rows: rows.slice(offset, offset + 1000), complete: offset + 1000 >= rows.length });
    }
  } catch (error) {
    const message = error.message || 'Connexion à la salle indisponible.';
    try { await api({ action: 'rolls', session_id: sessionId, error: message }); } catch { status(message); }
  } finally {
    syncing = false;
    render();
  }
}

function onForm(id, handler) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault();
    try { await handler(new FormData(event.target)); } catch (error) { status(error.message); }
  });
}
onForm('start-session', async data => {
  const started = data.get('started_at');
  await api({ action: 'start', title: data.get('title'), room: data.get('room'), audio_name: data.get('audio_name'), started_at: started ? new Date(started).toISOString() : null });
  status('Séance démarrée. Lancez et nommez les combats dans le tracker.');
  await syncRolls();
});
onForm('audio-form', async () => {
  const value = $('audio-position').value;
  if (!/^\d{1,3}:[0-5]\d:[0-5]\d$/.test(value)) throw new Error('Indiquez une position HH:MM:SS.');
  const [hours, minutes, seconds] = value.split(':').map(Number);
  await api({ action: 'audio', session_id: selectedId, name: $('audio-name').value, at: $('audio-target').value, seconds: hours * 3600 + minutes * 60 + seconds });
  status('Repère enregistré : la chronologie et les exports sont recalés.');
});
onForm('note-form', async () => {
  await api({ action: 'note', message: $('session-note').value, session_id: selectedId });
  $('session-note').value = '';
  status('Note enregistrée.');
});
$('sessions').addEventListener('change', async () => {
  selectedId = $('sessions').value;
  try { await api(); } catch (error) { status(error.message); }
});
$('end-session').addEventListener('click', async () => {
  try { await api({ action: 'finish', session_id: selectedId }); status('Séance clôturée. État final des PJ conservé.'); await syncRolls(); }
  catch (error) { status(error.message); }
});
$('sync-rolls').addEventListener('click', async () => {
  try { await api(); await syncRolls(); } catch (error) { status(error.message); }
});
try {
  const room = new URLSearchParams(location.search).get('room') || localStorage.getItem('diceforge_cockpit_room') || JSON.parse(localStorage.getItem('diceforge_room') || 'null')?.code || '';
  $('start-session').elements.room.value = room;
} catch { /* La saisie manuelle reste disponible. */ }
try { await api(); await syncRolls(); } catch (error) { status(error.message); }
setInterval(async () => {
  if (syncing || !state?.active_id || selectedId !== state.active_id) return;
  try { await api(); await syncRolls(); } catch (error) { status(error.message); }
}, 15000);
