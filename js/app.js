// ——— Main application: dice state, rolling logic, rendering ———
import { makeSVG } from './dice-shapes.js?v=20260705-game-icons-inline';
import * as D3D from './dice3d-box.js?v=20260725-low-latency-obs';
import { totalResultHtml } from './dice-stage.js?v=20261003-xp-frame';
import { sendRoll, joinRoom, createRoom, openCampaignManager, purgeRoom, leaveRoom, randomFantasyName, initPlaceholder, restoreSession, saveCharacterSheet, loadPlayerCharacter, getPlayerCharacter, isRoomConnected, isRoomCreator } from './supabase-room.js?v=20261007-campaigns';
import { showToast, showConfirm } from './toast.js?v=20261002-safe-confirm';
import { BRP_SPECIES, BRP_PROFESSIONS, speciesByName, professionByName } from './brp-data.js?v=20261004-professions-r2';
import { BRP_ACTIVE_SKILLS } from './brp-skills.js?v=20260925-medfan';
import { characterDraftKey } from './character-store.js?v=20261003-roster';
import { normalizeGenre } from './character-identity.js?v=20261005-genre';
import { getSupabaseClient } from './supabase-client.js?v=20261003-roster';
import { saveExperienceCheck } from './experience-save.js?v=20261002-autocheck';
import { spellScore } from './pj-magic.js?v=20261003-learning';
import './tooltips.js?v=20261003-age-help';
import { ageHelpText, fillWealthOptions } from './creation-help.js?v=20261004-professions-r2';

// ——— config ———
const DTYPES = [4, 6, 8, 10, 12, 20, 100];
const MAX_CHARACTER_MOVES = 3;
const MAX_CHARACTER_REROLLS = 2;
const CHARACTER_EXPORT_FORMAT = 'dice-forge.character.v1';
const BRP_DIFFICULTIES = [
  { value: 'easy', label: 'Facile ×2', shortLabel: 'Facile', multiplier: 2 },
  { value: 'normal', label: 'Moyen ×1', shortLabel: 'Moyen', multiplier: 1 },
  { value: 'hard', label: 'Difficile ÷2', shortLabel: 'Difficile', divisor: 2 },
  { value: 'impossible', label: 'Impossible', shortLabel: 'Impossible', mode: 'impossible' }
];
const CHARACTER_STATS = [
  { key: 'force', code: 'FOR', label: 'Force', count: 3, type: 6, mod: 0, test: 'Effort', help: 'Puissance physique. Sert à soulever, pousser, briser ou retenir, et contribue au bonus aux dégâts.' },
  { key: 'constitution', code: 'CON', label: 'Constitution', count: 3, type: 6, mod: 0, test: 'Endurance', help: 'Résistance du corps. Sert à supporter la fatigue, la maladie ou le poison, et contribue aux points de vie.' },
  { key: 'taille', code: 'TAI', label: 'Taille', count: 2, type: 6, mod: 6, test: null, help: 'Masse et gabarit du personnage. Contribue aux points de vie et au bonus aux dégâts.' },
  { key: 'intelligence', code: 'INT', label: 'Intelligence', count: 2, type: 6, mod: 6, test: 'Idée', help: 'Capacité à comprendre, raisonner et trouver des solutions. Détermine aussi les points de compétences personnels.' },
  { key: 'pouvoir', code: 'POU', label: 'Pouvoir', count: 3, type: 6, mod: 0, test: 'Chance', help: 'Force mentale et spirituelle. Sert à la magie, à la chance, aux points de pouvoir et à la santé mentale.' },
  { key: 'dexterite', code: 'DEX', label: 'Dextérité', count: 3, type: 6, mod: 0, test: 'Agilité', help: 'Vitesse, coordination et précision. Sert aux actions rapides et influence notamment Défense et Vol.' },
  { key: 'charisme', code: 'CHA', label: 'Charisme', count: 3, type: 6, mod: 0, test: 'Charme', help: 'Présence, allure et impact social. Sert à séduire, convaincre, impressionner ou inspirer.' }
];
const CHARACTER_DETAIL_KEYS = ['espece', 'genre', 'age', 'profession', 'richesse', 'traits', 'notes'];

function escapeAttribute(value) {
  return String(value).replace(/[&<>\"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
}

// ——— state ———
let expr = {};   // {4:0,6:0,...}
DTYPES.forEach(t => expr[t] = 0);
let results = null;
let rolling = false;
let cfg = { anim: true, sound: true, hide: false };
let characterState = { generated: false, rerollsUsed: 0, stats: {}, saved: false };
let characterSheetNeedsSync = true;
let characterRerollSaving = false;
let characterRerollConfirming = false;
let brpSelectedSkill = null;
let brpSkillMatches = [];
let brpSkillActiveIndex = -1;
let laptopMode = false;
let animationBeforeLaptopMode = cfg.anim;

// ——— crypto random ———
function rnd(min, max) {
  const range = max - min + 1;
  const max32 = Math.floor(4294967296 / range) * range;
  const arr = new Uint32Array(1);
  let v;
  do { crypto.getRandomValues(arr); v = arr[0]; } while (v >= max32);
  return min + (v % range);
}

// ——— blind roll (jet caché, résultat visible uniquement par le MJ) ———
function isBlindRoll() {
  return cfg.hide && isRoomConnected() && !isRoomCreator();
}

// ——— sound ———
function sndRoll(force) {
  if (!cfg.sound && !force) return;
  try {
    const audio = document.getElementById('roll-sfx');
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    audio.volume = .85;
    const playPromise = audio.play();
    if (playPromise && playPromise.catch) playPromise.catch(() => {});
  } catch (e) {}
}
function sndCrit() {
  if (!cfg.sound) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const gn = ctx.createGain(); gn.gain.setValueAtTime(.12, ctx.currentTime); gn.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .7);
    gn.connect(ctx.destination);
    [523, 659, 784, 1047].forEach((f, i) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      o.connect(gn); o.start(ctx.currentTime + i * .08); o.stop(ctx.currentTime + .7);
    });
  } catch (e) {}
}
function sndFail() {
  if (!cfg.sound) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const gn = ctx.createGain(); gn.gain.setValueAtTime(.1, ctx.currentTime); gn.gain.exponentialRampToValueAtTime(.001, ctx.currentTime + .6);
    gn.connect(ctx.destination);
    [300, 250, 200].forEach((f, i) => {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      o.connect(gn); o.start(ctx.currentTime + i * .1); o.stop(ctx.currentTime + .6);
    });
  } catch (e) {}
}

// ——— dice grid ———
function renderGrid() {
  const el = document.getElementById('dgrid');
  el.innerHTML = DTYPES.map(t => `
    <div class="dsel${expr[t] > 0 ? ' active' : ''}" id="dsel-${t}">
      <div style="height:46px;display:flex;align-items:center;justify-content:center;">
        ${makeSVG(t, null, 'idle').replace('viewBox="0 0 100 100"', 'viewBox="0 0 100 100" width="42" height="42"')}
      </div>
      <div class="dname">D${t}</div>
      <div class="dcount">
        <button class="cbtn" onclick="chg(${t},-1)">−</button>
        <span class="cval" id="cv-${t}">${expr[t]}</span>
        <button class="cbtn" onclick="chg(${t},1)">+</button>
      </div>
    </div>`).join('');
}

function renderExBar() {
  const bar = document.getElementById('exbar');
  const mod = parseInt(document.getElementById('mod-input').value) || 0;
  const parts = DTYPES.filter(t => expr[t] > 0);
  if (parts.length === 0) {
    bar.innerHTML = '<span class="exempty">Sélectionnez des dés ci-dessus…</span>';
    document.getElementById('roll-btn').disabled = true;
    return;
  }
  document.getElementById('roll-btn').disabled = false;
  let html = parts.map((t, i) => `${i > 0 ? '<span class="explus">+</span>' : ''}<span class="extok">${expr[t]}D${t}</span>`).join('');
  if (mod !== 0) html += `<span class="explus">${mod >= 0 ? '+' : ''}</span><span class="extok" style="color:var(--purp2);border-color:rgba(168,85,247,.3);background:rgba(168,85,247,.08)">${mod}</span>`;
  html += `<button class="exclear" onclick="clearExpr()">✕ Effacer</button>`;
  bar.innerHTML = html;
}

// ——— controls ———
function chg(type, delta) {
  if (rolling) return;
  expr[type] = Math.max(0, Math.min(10, expr[type] + delta));
  renderGrid(); renderExBar();
}

function resetCompositionInputs() {
  DTYPES.forEach(t => expr[t] = 0);
  document.getElementById('mod-input').value = 0;
  renderGrid(); renderExBar();
}

function clearExpr() {
  if (rolling) return;
  resetCompositionInputs();
  results = null; renderResult();
}
function toggleSetting(k) {
  if (k === 'anim' && laptopMode) return;
  cfg[k] = !cfg[k];
  document.getElementById('tog-' + k).classList.toggle('on', cfg[k]);
  document.getElementById('setting-' + k)?.setAttribute('aria-pressed', String(cfg[k]));
}

function setHiddenRoll(enabled) {
  cfg.hide = !!enabled;
  const checkbox = document.getElementById('hidden-roll-toggle');
  if (checkbox) checkbox.checked = cfg.hide;
}

function applyLaptopMode(matches) {
  if (matches === laptopMode) return;
  laptopMode = matches;
  document.body.classList.toggle('laptop-mode', laptopMode);

  if (laptopMode) {
    animationBeforeLaptopMode = cfg.anim;
    cfg.anim = false;
  } else {
    cfg.anim = animationBeforeLaptopMode;
  }
  document.getElementById('tog-anim')?.classList.toggle('on', cfg.anim);
  document.getElementById('setting-anim')?.setAttribute('aria-disabled', String(laptopMode));
  document.getElementById('setting-anim')?.setAttribute('aria-pressed', String(cfg.anim));
}

function initLaptopMode() {
  const media = window.matchMedia('(min-width: 800px) and (max-width: 1024px) and (max-height: 800px)');
  const sync = event => applyLaptopMode(event.matches);
  sync(media);
  media.addEventListener?.('change', sync);
}

function switchTab(tab) {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    const active = btn.id === 'tab-' + tab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  document.querySelectorAll('.tab-panel').forEach(panel => {
    panel.classList.toggle('active', panel.id === 'panel-' + tab);
  });
  if (tab === 'character') {
    const frame = document.getElementById('character-sheet-frame');
    if (frame && !frame.getAttribute('src')) frame.setAttribute('src', frame.dataset.src);
  }
}

function initCharacterOptions() {
  const speciesSelect = document.getElementById('character-species');
  if (speciesSelect && !speciesSelect.options.length) {
    speciesSelect.innerHTML = BRP_SPECIES.map(species => `<option value="${species.name}">${species.name}</option>`).join('');
  }

  const professionSelect = document.getElementById('character-profession');
  if (professionSelect && !professionSelect.options.length) {
    professionSelect.innerHTML = '<option value="">Profession...</option>' + BRP_PROFESSIONS.map(profession =>
      `<option value="${profession.name}">${profession.name}${profession.tag ? ` · ${profession.tag}` : ''}</option>`
    ).join('');
  }
  syncProfessionRichesse();
  const wealthSelect = document.querySelector('[data-character-field="richesse"]');
  if (wealthSelect) fillWealthOptions(wealthSelect);
}

function currentSpecies() {
  return speciesByName(document.getElementById('character-species')?.value);
}

function currentCharacterAge() {
  const ageInput = document.querySelector('[data-character-field="age"]');
  const age = parseInt(ageInput?.value, 10);
  return Number.isFinite(age) && age >= 0 ? age : null;
}

function ageBandForSpecies(age = currentCharacterAge(), species = currentSpecies()) {
  if (age === null) return null;
  const band = species.ageBands?.find(item => {
    const min = item.min ?? 0;
    const max = item.max ?? null;
    return age >= min && (max === null || age <= max);
  });
  return band?.label || null;
}

function formatSpeciesAge(age = currentCharacterAge(), species = currentSpecies()) {
  const band = ageBandForSpecies(age, species);
  if (age === null) return 'Âge relatif selon l’espèce.';
  if (!band) return `${age} ans · ${species.name} : tranche non définie`;
  return `${age} ans · ${species.name} : ${band}`;
}

function renderCharacterAgeHint() {
  const hint = document.getElementById('character-age-band');
  if (hint) hint.textContent = formatSpeciesAge();
  const help = document.getElementById('character-age-help');
  if (help) help.dataset.tooltip = ageHelpText(currentSpecies().name);
}

function currentProfession() {
  return professionByName(document.getElementById('character-profession')?.value);
}

function syncProfessionRichesse() {
  const profession = currentProfession();
  const richesseInput = document.querySelector('[data-character-field="richesse"]');
  if (richesseInput && (!richesseInput.value || !richesseInput.dataset.userChoice)) fillWealthOptions(richesseInput, profession?.richesse || 'Moyen');
}

function characterProfileChanged(kind) {
  syncProfessionRichesse();
  if (kind === 'species' && characterState.generated) {
    characterState = { generated: false, rerollsUsed: 0, stats: {}, saved: false };
    showToast('Espèce modifiée: génère une nouvelle série', 'success');
  }
  characterNameChanged();
}

// ——— roll ———
function buildGroups() {
  return DTYPES.filter(t => expr[t] > 0).map(t => ({
    type: t,
    rolls: Array.from({ length: expr[t] }, () => ({ val: null, state: 'rolling' }))
  }));
}

function rollAll() {
  if (rolling) return;
  const groups = buildGroups();
  if (!groups.length) return;
  const mod = parseInt(document.getElementById('mod-input').value) || 0;

  rolling = true;
  results = { groups, total: null, mod };
  document.getElementById('roll-btn').classList.add('rolling');
  document.getElementById('roll-btn').disabled = true;
  disableQuick(true);

  const blind = isBlindRoll();
  sndRoll(blind);

  const anim = cfg.anim && !blind;
  const dur = anim ? 1800 : 0;
  groups.forEach(group => group.rolls.forEach(roll => {
    roll.finalVal = rnd(1, group.type);
  }));
  broadcastGenericRoll(groups, mod);

  if (anim) {
    groups.forEach(g => g.rolls.forEach(r => { r.val = rnd(1, g.type); r.state = 'rolling'; }));
    document.getElementById('result-area').style.visibility = 'hidden';
    renderResult();
    D3D.roll(groups, dur, () => finalize(groups, mod));
  } else {
    finalize(groups, mod);
  }
}

function finalize(groups, mod) {
  groups.forEach(g => {
    g.rolls.forEach(r => {
      r.val = r.finalVal !== undefined ? r.finalVal : rnd(1, g.type);
      const ratio = r.val / g.type;
      if (g.type === 20 && r.val === 20) r.state = 's-crit';
      else if (g.type === 20 && r.val === 1) r.state = 's-fail';
      else if (ratio >= .85) r.state = 's-high';
      else if (ratio <= .15) r.state = 's-low';
      else r.state = 's-norm';
    });
  });
  const rawTotal = groups.reduce((s, g) => s + g.rolls.reduce((ss, r) => ss + r.val, 0), 0);
  const total = rawTotal + mod;
  const hasCrit = groups.some(g => g.type === 20 && g.rolls.some(r => r.val === 20));
  const hasFail = groups.some(g => g.type === 20 && g.rolls.some(r => r.val === 1));
  const blind = isBlindRoll();
  if (!blind) {
    if (hasCrit) sndCrit();
    else if (hasFail) sndFail();
  }

  results = { groups, total, rawTotal, mod, blind };
  rolling = false;
  document.getElementById('roll-btn').classList.remove('rolling');
  document.getElementById('roll-btn').disabled = false;
  disableQuick(false);
  document.getElementById('result-area').style.visibility = '';
  renderResult();
  D3D.hide();

  resetCompositionInputs();
}

function broadcastGenericRoll(groups, mod) {
  const values = groups.map(group => ({
    type: group.type,
    rolls: group.rolls.map(roll => roll.finalVal)
  }));
  const rawTotal = values.reduce((sum, group) => sum + group.rolls.reduce((rollSum, value) => rollSum + value, 0), 0);
  const total = rawTotal + mod;
  const hasCrit = values.some(group => group.type === 20 && group.rolls.some(value => value === 20));
  const hasFail = values.some(group => group.type === 20 && group.rolls.some(value => value === 1));
  const expression = values.map(group => `${group.rolls.length}D${group.type}`).join(' + ')
    + (mod !== 0 ? (mod >= 0 ? ` + ${mod}` : ` − ${Math.abs(mod)}`) : '');
  const details = values.map(group => `[${group.rolls.join(', ')}]`).join(' ');
  sendRoll(expression, details, total, hasCrit, hasFail, cfg.hide);
}

function disableQuick(disabled) {
  document.querySelectorAll('.qbtn, .brp-test-btn').forEach(b => b.disabled = disabled);
}

function setRollingUi(active) {
  rolling = active;
  document.getElementById('roll-btn').classList.toggle('rolling', active);
  document.getElementById('roll-btn').disabled = active;
  disableQuick(active);
}

function finishRollingUi() {
  rolling = false;
  document.getElementById('roll-btn').classList.remove('rolling');
  disableQuick(false);
  document.getElementById('result-area').style.visibility = '';
  D3D.hide();
  renderExBar();
}

// ——— character sheet ———
function rollMany(count, type) {
  const rolls = Array.from({ length: count }, () => rnd(1, type));
  return { rolls, total: rolls.reduce((sum, val) => sum + val, 0) };
}

function clampCharacteristic(value) {
  return Math.max(3, Math.min(21, value));
}

function formulaForStat(def) {
  return { count: def.count, type: def.type, mod: def.mod };
}

function racialModifierForStat(key, species = currentSpecies()) {
  return species.modifiers?.[key] || null;
}

function buildCharacterStats() {
  const stats = {};
  const species = currentSpecies();
  CHARACTER_STATS.forEach(def => {
    const formula = formulaForStat(def);
    const result = rollMany(formula.count, formula.type);
    const rolledBase = result.total + formula.mod;
    const racialFormula = racialModifierForStat(def.key, species);
    let racial = null;
    let racialAdjust = 0;
    if (racialFormula) {
      const racialRoll = rollMany(racialFormula.count, racialFormula.type);
      racialAdjust = racialFormula.sign * racialRoll.total;
      racial = {
        ...racialFormula,
        rolls: racialRoll.rolls,
        total: racialRoll.total,
        adjust: racialAdjust
      };
    }
    const rawBase = rolledBase + racialAdjust;
    stats[def.key] = {
      base: clampCharacteristic(rawBase),
      rolledBase,
      rawBase,
      adjust: 0,
      rolls: result.rolls,
      formula,
      racial
    };
  });
  return stats;
}

async function generateCharacterStats() {
  if (characterState.generated || characterRerollSaving) return;
  const name = getCharacterNameValue();
  if (!isRoomConnected()) {
    showToast('Rejoins une room avant de générer : le tirage doit être enregistré.', 'error');
    return;
  }
  if (!name) {
    showToast('Entre le nom du personnage avant de générer.', 'error');
    return;
  }

  if (window.SUPABASE_CONFIG?.characterV2) { await saveServerGeneration('create'); return; }

  const nextState = {
    generated: true,
    rerollsUsed: 0,
    stats: buildCharacterStats(),
    saved: true
  };
  const stats = {};
  CHARACTER_STATS.forEach(def => { stats[def.key] = nextState.stats[def.key].base; });

  characterRerollSaving = true;
  renderCharacterSheet();
  let saved = false;
  try {
    saved = await saveCharacterSheet(name, getCharacterDetails(), stats, {
      rerollsUsed: 0,
      stats: nextState.stats
    }, { successMessage: 'Tirage initial enregistré' });
  } catch (error) {
    console.error('Sauvegarde du tirage initial impossible:', error);
  } finally {
    characterRerollSaving = false;
  }
  if (!saved) {
    renderCharacterSheet();
    showToast('Tirage annulé : la sauvegarde Supabase a échoué.', 'error');
    return;
  }
  characterState = nextState;
  characterSheetNeedsSync = true;
  renderCharacterSheet();
}

async function rerollCharacterStats() {
  if (!characterState.generated || characterState.rerollsUsed >= MAX_CHARACTER_REROLLS || characterRerollSaving || characterRerollConfirming) return;
  const name = getCharacterNameValue();
  if (!isRoomConnected()) {
    showToast('Rejoins une room avant de relancer : la relance doit être enregistrée.', 'error');
    return;
  }
  if (!name) {
    showToast('Entre le nom du personnage avant de relancer.', 'error');
    return;
  }

  const nextReroll = characterState.rerollsUsed + 1;
  characterRerollConfirming = true;
  renderCharacterSheet();
  const confirmed = await showConfirm(
    `Confirmer la relance ${nextReroll}/${MAX_CHARACTER_REROLLS} ? Le tirage actuel sera remplacé et la nouvelle série sera immédiatement sauvegardée dans Supabase.`
  );
  characterRerollConfirming = false;
  renderCharacterSheet();
  if (!confirmed) return;

  if (window.SUPABASE_CONFIG?.characterV2) { await saveServerGeneration('reroll'); return; }

  const nextState = {
    generated: true,
    rerollsUsed: nextReroll,
    stats: buildCharacterStats(),
    saved: true
  };
  const stats = {};
  CHARACTER_STATS.forEach(def => { stats[def.key] = nextState.stats[def.key].base; });

  characterRerollSaving = true;
  renderCharacterSheet();
  let saved = false;
  try {
    saved = await saveCharacterSheet(name, getCharacterDetails(), stats, {
      rerollsUsed: nextState.rerollsUsed,
      stats: nextState.stats
    }, { successMessage: `Relance ${nextState.rerollsUsed}/${MAX_CHARACTER_REROLLS} enregistrée` });
  } catch (error) {
    console.error('Sauvegarde de la relance impossible:', error);
  } finally {
    characterRerollSaving = false;
  }
  if (!saved) {
    renderCharacterSheet();
    showToast('Relance annulée : la sauvegarde Supabase a échoué.', 'error');
    return;
  }
  characterState = nextState;
  characterSheetNeedsSync = true;
  renderCharacterSheet();
}

async function resetCharacterSheet() {
  const confirmed = await showConfirm('Créer un nouveau personnage ? Le personnage précédent et sa fiche restent conservés.', { confirmLabel: 'Créer un nouveau personnage' });
  if (!confirmed) return;
  const frame = document.getElementById('character-sheet-frame');
  const currentDraft = frame?.contentWindow?.diceForgeSheet?.getData?.();
  if (currentDraft) localStorage.setItem(characterDraftKey(), JSON.stringify(currentDraft));
  if (window.SUPABASE_CONFIG?.characterV2) {
    const room = JSON.parse(localStorage.getItem('diceforge_room') || 'null');
    if (room?.code) {
      const {error} = await getSupabaseClient().rpc('df_character_roster',{p_room:room.code,p_operation:'new',p_character:null,p_reserved_user:null});
      if (error) { showToast(error.message, 'error'); return; }
      localStorage.setItem(`diceforge_character:${room.userId}:${room.code}`, 'new');
      const draftKey = characterDraftKey();
      const previous = localStorage.getItem(draftKey);
      if (previous) localStorage.setItem(`${draftKey}:archive:${Date.now()}`, previous);
      localStorage.removeItem(draftKey);
      for (const operation of ['create','reroll','save']) localStorage.removeItem(`diceforge_generation_pending:${room.userId}:${room.code}:${operation}`);
      await loadPlayerCharacter();
    }
  }
  characterState = { generated: false, rerollsUsed: 0, stats: {}, saved: false };
  characterSheetNeedsSync = true;
  const nameInput = document.getElementById('character-name');
  if (nameInput) nameInput.value = '';
  document.querySelectorAll('[data-character-field]').forEach(field => {
    delete field.dataset.userChoice;
    if (field.tagName === 'SELECT') field.selectedIndex = 0;
    else field.value = '';
  });
  fillWealthOptions(document.querySelector('[data-character-field="richesse"]'), 'Moyen');
  if (frame) { frame.removeAttribute('src'); frame.dataset.src = 'pj.html?embedded=1&v=20261003-generation'; }
  syncProfessionRichesse();
  renderCharacterSheet();
  switchTab('creation');
  window.location.hash = 'creation-personnage';
  document.getElementById('character-name')?.focus();
}

async function saveServerGeneration(operation) {
  const room = JSON.parse(localStorage.getItem('diceforge_room') || 'null');
  if (!room?.code) { showToast('Rejoins une partie avant de générer.', 'error'); return false; }
  const selected = localStorage.getItem(`diceforge_character:${room.userId}:${room.code}`);
  const details = { ...getCharacterDetails(), nom: getCharacterNameValue() };
  const adjustments = Object.fromEntries(CHARACTER_STATS.map(def => [def.key, characterState.stats[def.key]?.adjust || 0]));
  const args = { p_room: room.code, p_operation: operation, p_character: selected && selected !== 'new' ? selected : null,
    p_details: details, p_adjustments: operation === 'save' ? adjustments : {} };
  const pendingKey = `diceforge_generation_pending:${room.userId}:${room.code}:${operation}`;
  const pending = JSON.parse(localStorage.getItem(pendingKey) || 'null');
  if (pending && JSON.stringify(pending.args) !== JSON.stringify(args)) {
    showToast('Réessaie la demande de génération en attente avec les mêmes informations.', 'error'); return false;
  }
  const request = pending || { args, id: crypto.randomUUID() };
  localStorage.setItem(pendingKey, JSON.stringify(request));
  characterRerollSaving = true; renderCharacterSheet();
  try {
    const { data, error } = await getSupabaseClient().rpc('df_generate_character', { ...args, p_request: request.id });
    if (error) { localStorage.removeItem(pendingKey); throw error; }
    localStorage.removeItem(pendingKey);
    localStorage.setItem(`diceforge_character:${room.userId}:${room.code}`, data.character_id);
    await loadPlayerCharacter();
    const frame = document.getElementById('character-sheet-frame');
    if (frame?.getAttribute('src')) frame.setAttribute('src', frame.dataset.src);
    showToast(operation === 'reroll' ? 'Relance enregistrée par Supabase.' : 'Caractéristiques enregistrées par Supabase.', 'success');
    return true;
  } catch (error) { showToast(error.message || 'Génération indisponible.', 'error'); return false; }
  finally { characterRerollSaving = false; renderCharacterSheet(); }
}

function characterNameChanged() {
  characterState.saved = false;
  characterSheetNeedsSync = true;
  renderCharacterSheet();
}
document.querySelector('[data-character-field="richesse"]')?.addEventListener('change', event => { event.target.dataset.userChoice = '1'; });

function characterMovedOut() {
  return CHARACTER_STATS.reduce((sum, def) => {
    const stat = characterState.stats[def.key];
    return sum + Math.max(0, -(stat?.adjust || 0));
  }, 0);
}

function characterMovedIn() {
  return CHARACTER_STATS.reduce((sum, def) => {
    const stat = characterState.stats[def.key];
    return sum + Math.max(0, stat?.adjust || 0);
  }, 0);
}

function characterReserve() {
  return characterMovedOut() - characterMovedIn();
}

function characterFinal(def) {
  const stat = characterState.stats[def.key];
  return stat ? stat.base + stat.adjust : 0;
}

function formatAdjust(value) {
  if (value > 0) return `+${value}`;
  return `${value}`;
}

function formatFormula(formula) {
  const mod = formula.mod > 0 ? ` + ${formula.mod}` : formula.mod < 0 ? ` - ${Math.abs(formula.mod)}` : '';
  return `${formula.count}D${formula.type}${mod}`;
}

function formatCalculationPart(value) {
  if (value > 0) return ` + ${value}`;
  if (value < 0) return ` - ${Math.abs(value)}`;
  return '';
}

function formatSignedFormula(formula) {
  const sign = formula.sign >= 0 ? '+' : '-';
  return `${sign}${formula.count}D${formula.type}`;
}

function formatSignedValue(value) {
  return value >= 0 ? `+${value}` : `${value}`;
}

function getCharacterDetails() {
  const details = {};
  document.querySelectorAll('[data-character-field]').forEach(field => {
    details[field.dataset.characterField] = field.value.trim();
  });
  return details;
}

function getCharacterNameValue() {
  return document.getElementById('character-name')?.value.trim() || '';
}

function numericOrFallback(value, fallback = 0) {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeRollList(rolls) {
  return Array.isArray(rolls)
    ? rolls.map(value => parseInt(value, 10)).filter(Number.isFinite)
    : [];
}

function normalizeFormulaForImport(formula, def) {
  if (!formula || typeof formula !== 'object') return formulaForStat(def);
  return {
    count: Math.max(1, numericOrFallback(formula.count, def.count)),
    type: Math.max(2, numericOrFallback(formula.type, def.type)),
    mod: numericOrFallback(formula.mod, def.mod)
  };
}

function normalizeRacialForImport(racial) {
  if (!racial || typeof racial !== 'object') return null;
  const sign = Number(racial.sign) < 0 ? -1 : 1;
  const rolls = normalizeRollList(racial.rolls);
  const total = numericOrFallback(racial.total, rolls.reduce((sum, value) => sum + value, 0));
  return {
    sign,
    count: Math.max(1, numericOrFallback(racial.count, rolls.length || 1)),
    type: Math.max(2, numericOrFallback(racial.type, 6)),
    rolls,
    total,
    adjust: numericOrFallback(racial.adjust, sign * total)
  };
}

function characterScoresFromRecord(record) {
  const scores = {};
  CHARACTER_STATS.forEach(def => {
    const parsed = parseInt(record?.[def.key], 10);
    scores[def.key] = Number.isFinite(parsed) ? parsed : null;
  });
  return scores;
}

function hasCompleteCharacterScores(scores) {
  return CHARACTER_STATS.every(def => Number.isFinite(scores?.[def.key]));
}

function exportPayloadFromCurrentSheet() {
  if (!characterState.generated) return null;
  return {
    nom: getCharacterNameValue(),
    details: getCharacterDetails(),
    stats: characterScores(),
    generation: {
      rerollsUsed: characterState.rerollsUsed,
      stats: characterState.stats
    }
  };
}

function exportPayloadFromSavedCharacter(character) {
  if (!character) return null;
  const stats = characterScoresFromRecord(character);
  if (!hasCompleteCharacterScores(stats)) return null;
  const details = {};
  CHARACTER_DETAIL_KEYS.forEach(key => {
    details[key] = character[key] ?? '';
  });
  return {
    nom: character.nom || '',
    details,
    stats,
    generation: character.generation || (character.rerolls_used !== undefined ? { rerollsUsed: character.rerolls_used } : null)
  };
}

function safeExportFilename(name) {
  const base = (name || 'personnage')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'personnage';
  return `dice-forge-${base}.json`;
}

function downloadJson(filename, payload) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

function exportCharacterSheet() {
  const character = exportPayloadFromCurrentSheet() || exportPayloadFromSavedCharacter(getPlayerCharacter());
  if (!character) {
    showToast('Aucune fiche personnage à exporter', 'error');
    return;
  }

  downloadJson(safeExportFilename(character.nom), {
    format: CHARACTER_EXPORT_FORMAT,
    exportedAt: new Date().toISOString(),
    character
  });
  showToast('Fiche personnage exportée', 'success');
}

function openMarkdownCharacterSheet() {
  const character = exportPayloadFromCurrentSheet() || exportPayloadFromSavedCharacter(getPlayerCharacter());
  if (!character) return false;

  let draft = {};
  try {
    draft = JSON.parse(localStorage.getItem(characterDraftKey())) || {};
  } catch (error) {
    console.warn('Brouillon Markdown illisible, une nouvelle fiche sera créée.', error);
  }

  const details = character.details || {};
  const previousFields = draft.fields || {};
  const playerName = document.getElementById('player-name')?.value.trim() || previousFields.player || '';
  const extraNotes = [
    details.genre ? `Genre : ${details.genre}` : '',
    details.age ? `Âge : ${details.age}` : '',
    details.traits ? `Traits distinctifs : ${details.traits}` : '',
    details.notes || ''
  ].filter(Boolean).join('\n');

  draft.fields = {
    ...previousFields,
    name: character.nom || previousFields.name || '',
    player: playerName,
    profession: details.profession || previousFields.profession || '',
    race: details.espece || previousFields.race || '',
    age: details.age ?? '',
    genre: normalizeGenre(details.genre),
    wealth: details.richesse || previousFields.wealth || 'Moyen',
    movement: speciesByName(details.espece).mov,
    equipment: previousFields.equipment || '',
    notes: previousFields.notes || extraNotes
  };
  delete draft.fields.sex;
  draft.stats = {
    ...(draft.stats || {}),
    force: character.stats.force,
    constitution: character.stats.constitution,
    taille: character.stats.taille,
    intelligence: character.stats.intelligence,
    pouvoir: character.stats.pouvoir,
    dexterite: character.stats.dexterite,
    apparence: character.stats.charisme
  };
  draft.skills ||= [];
  draft.weapons ||= [{}];

  localStorage.setItem(characterDraftKey(), JSON.stringify(draft));
  return true;
}

function syncedCharacterSheetSource(frame) {
  const url = new URL(frame.dataset.src, window.location.href);
  url.searchParams.set('syncGenerated', '1');
  url.searchParams.set('syncRevision', String(Date.now()));
  return url.href;
}

function syncGeneratedCharacterToCompleteSheet(frame, { notify = false } = {}) {
  if (!openMarkdownCharacterSheet()) {
    if (notify) showToast('Génère ou charge d’abord un personnage', 'error');
    return false;
  }

  characterSheetNeedsSync = false;
  frame.setAttribute('src', syncedCharacterSheetSource(frame));
  if (notify) showToast('Fiche complète synchronisée avec le personnage généré', 'success');
  return true;
}

function forceCharacterSheetSync() {
  const frame = document.getElementById('character-sheet-frame');
  if (!frame) return;
  syncGeneratedCharacterToCompleteSheet(frame, { notify: true });
}

function showCharacterSheetView(view, { sync = true } = {}) {
  const complete = view === 'complete';
  switchTab(complete ? 'character' : 'creation');

  if (!complete) return;
  const frame = document.getElementById('character-sheet-frame');
  if (!frame) return;
  if (sync && characterSheetNeedsSync) {
    if (syncGeneratedCharacterToCompleteSheet(frame)) return;
  }
  if (!frame.getAttribute('src')) frame.setAttribute('src', frame.dataset.src);
}

async function continueCharacterCreation() {
  if (window.SUPABASE_CONFIG?.characterV2) {
    if (!characterState.generated) { showToast('Génère d’abord ton personnage.', 'error'); return; }
    if (characterReserve() !== 0) { showToast('Réattribue les points retirés avant de continuer.', 'error'); return; }
    if (!characterState.saved && !await saveServerGeneration('save')) return;
    showCharacterSheetView('complete', { sync: false });
    return;
  }
  showCharacterSheetView('complete');
}

function openCharacterSheetFromLocation() {
  if (window.location.hash === '#creation-personnage') { switchTab('creation'); return; }
  if (window.location.hash !== '#fiche-personnage') return;
  switchTab('character');
  showCharacterSheetView('complete');
}

function readImportedFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Lecture impossible'));
    reader.readAsText(file, 'utf-8');
  });
}

function normalizeImportedCharacter(raw) {
  const source = raw?.character && typeof raw.character === 'object' ? raw.character : raw;
  if (!source || typeof source !== 'object') throw new Error('Format de fiche invalide');

  const details = { ...(source.details || {}) };
  CHARACTER_DETAIL_KEYS.forEach(key => {
    if (details[key] === undefined && source[key] !== undefined) details[key] = source[key];
  });

  const statSource = { ...(source.stats || {}) };
  CHARACTER_STATS.forEach(def => {
    if (statSource[def.key] === undefined && source[def.key] !== undefined) statSource[def.key] = source[def.key];
  });

  const stats = {};
  CHARACTER_STATS.forEach(def => {
    const parsed = parseInt(statSource[def.key], 10);
    if (!Number.isFinite(parsed)) throw new Error(`Caractéristique manquante: ${def.code}`);
    stats[def.key] = clampCharacteristic(parsed);
  });

  return {
    nom: String(source.nom || source.name || source.characterName || ''),
    details,
    stats,
    generation: source.generation && typeof source.generation === 'object'
      ? source.generation
      : (source.rerolls_used !== undefined ? { rerollsUsed: source.rerolls_used } : null)
  };
}

function ensureSelectOption(select, value) {
  if (!select || !value) return;
  const exists = Array.from(select.options).some(option => option.value === value);
  if (!exists) select.add(new Option(value, value));
}

function setCharacterFieldValue(key, value) {
  const field = document.querySelector(`[data-character-field="${key}"]`);
  if (!field) return;
  const text = value === undefined || value === null ? '' : String(value);
  if (key === 'richesse') { fillWealthOptions(field, text || 'Moyen'); if (text) field.dataset.userChoice = '1'; return; }
  if (field.tagName === 'SELECT') ensureSelectOption(field, text);
  field.value = text;
}

function importedStatsState(payload) {
  const exportedStats = payload.generation?.stats || {};
  const stats = {};

  CHARACTER_STATS.forEach(def => {
    const exported = exportedStats[def.key];
    const fallback = clampCharacteristic(payload.stats[def.key]);
    if (exported && typeof exported === 'object') {
      const base = clampCharacteristic(numericOrFallback(exported.base, fallback));
      const adjust = numericOrFallback(exported.adjust, fallback - base);
      if (clampCharacteristic(base + adjust) !== fallback) {
        stats[def.key] = {
          base: fallback,
          rolledBase: fallback,
          rawBase: fallback,
          adjust: 0,
          rolls: [],
          formula: formulaForStat(def),
          racial: null,
          imported: true
        };
        return;
      }
      const rawBase = numericOrFallback(exported.rawBase, base);
      stats[def.key] = {
        base,
        rolledBase: numericOrFallback(exported.rolledBase, rawBase),
        rawBase,
        adjust,
        rolls: normalizeRollList(exported.rolls),
        formula: normalizeFormulaForImport(exported.formula, def),
        racial: normalizeRacialForImport(exported.racial),
        imported: !!exported.imported || !Array.isArray(exported.rolls) || !exported.rolls.length
      };
      return;
    }

    stats[def.key] = {
      base: fallback,
      rolledBase: fallback,
      rawBase: fallback,
      adjust: 0,
      rolls: [],
      formula: formulaForStat(def),
      racial: null,
      imported: true
    };
  });

  return stats;
}

function applyCharacterToSheet(payload, { saved = false, openTab = false } = {}) {
  const nameInput = document.getElementById('character-name');
  if (nameInput) nameInput.value = payload.nom;
  CHARACTER_DETAIL_KEYS.forEach(key => setCharacterFieldValue(key, payload.details[key]));
  fillWealthOptions(document.querySelector('[data-character-field="richesse"]'), payload.details.richesse || 'Moyen');

  characterState = {
    generated: true,
    rerollsUsed: Math.max(0, Math.min(MAX_CHARACTER_REROLLS, numericOrFallback(payload.generation?.rerollsUsed, 0))),
    stats: importedStatsState(payload),
    saved
  };
  characterSheetNeedsSync = true;
  renderCharacterSheet();
  if (openTab) switchTab('character');
}

function applyImportedCharacter(payload) {
  applyCharacterToSheet(payload, { saved: false, openTab: true });
}

function hydrateSavedCharacter(record) {
  if (!record) return;
  try {
    applyCharacterToSheet(normalizeImportedCharacter(record), { saved: true });
    // A campaign character already has a full sheet. Loading its generator
    // snapshot must never replace skills, spells, or progression with a draft.
    if (record.state_id) {
      characterSheetNeedsSync = false;
      const frame = document.getElementById('character-sheet-frame');
      if (frame) {
        const source = new URL(frame.dataset.src, window.location.href);
        source.searchParams.delete('syncGenerated');
        source.searchParams.delete('syncRevision');
        source.searchParams.set('state', record.state_id);
        source.searchParams.set('context', characterDraftKey());
        frame.dataset.src = source.href;
        if (frame.getAttribute('src') && frame.src !== source.href) frame.setAttribute('src', source.href);
      }
    }
  } catch (error) {
    console.error('Impossible de remplir la fiche personnage sauvegardée:', error);
  }
}

async function refreshCharacterFromSupabase() {
  if (!isRoomConnected()) {
    showToast('Rejoins d’abord une partie pour actualiser la fiche.', 'error');
    return;
  }

  const confirmed = await showConfirm(
    'Remplacer toutes les données actuelles de la génération par la dernière sauvegarde Supabase ? Les modifications locales non sauvegardées seront perdues.'
  );
  if (!confirmed) return;

  const button = document.getElementById('char-refresh-btn');
  if (button) button.disabled = true;
  try {
    const character = await loadPlayerCharacter(undefined, {
      preserveOnError: true,
      preserveWhenMissing: true,
      throwOnError: true
    });
    if (!character) {
      showToast('Aucune fiche sauvegardée dans Supabase pour ce joueur. Les données actuelles sont conservées.', 'error', 5000);
      return;
    }
    showToast('Génération restaurée depuis Supabase.', 'success');
  } catch (error) {
    console.error('Actualisation de la génération impossible:', error);
    showToast('Actualisation Supabase impossible. Les données actuelles sont conservées.', 'error', 5000);
  } finally {
    if (button) button.disabled = false;
  }
}

async function importCharacterSheet(event) {
  const input = event?.target;
  const file = input?.files?.[0];
  if (!file) return;

  try {
    const text = await readImportedFile(file);
    const parsed = JSON.parse(text);
    const payload = normalizeImportedCharacter(parsed);
    applyImportedCharacter(payload);
    showToast('Fiche importée. Enregistre-la dans cette room.', 'success');
  } catch (error) {
    showToast('Import impossible: ' + (error.message || 'fichier invalide'), 'error');
  } finally {
    if (input) input.value = '';
  }
}

function damageBonus(forcePlusTaille) {
  if (forcePlusTaille <= 12) return '-1D6';
  if (forcePlusTaille <= 16) return '-1D4';
  if (forcePlusTaille <= 24) return 'Aucun';
  if (forcePlusTaille <= 32) return '+1D4';
  if (forcePlusTaille <= 40) return '+1D6';
  if (forcePlusTaille <= 56) return '+2D6';
  if (forcePlusTaille <= 72) return '+3D6';
  if (forcePlusTaille <= 88) return '+4D6';
  if (forcePlusTaille <= 104) return '+5D6';
  if (forcePlusTaille <= 120) return '+6D6';
  if (forcePlusTaille <= 136) return '+7D6';
  if (forcePlusTaille <= 152) return '+8D6';
  return `+${9 + Math.floor((forcePlusTaille - 153) / 16)}D6`;
}

function characterScores() {
  const scores = {};
  CHARACTER_STATS.forEach(def => {
    scores[def.key] = characterFinal(def);
  });
  return scores;
}

function characterDerived(scores = characterScores(), species = currentSpecies()) {
  const hitPoints = Math.ceil((scores.constitution + scores.taille) / 2);
  return [
    { code: 'BD', label: 'Bonus dégâts', value: damageBonus(scores.force + scores.taille), detail: `FOR+TAI ${scores.force + scores.taille}` },
    { code: 'PV', label: 'Points de vie', value: hitPoints, detail: 'CON+TAI / 2' },
    { code: 'BM', label: 'Blessure majeure', value: Math.ceil(hitPoints / 2), detail: 'PV / 2' },
    { code: 'PP', label: 'Points de pouvoir', value: scores.pouvoir, detail: 'Max = POU' },
    { code: 'XP', label: 'Bonus expérience', value: `+${Math.ceil(scores.intelligence / 2)}`, detail: 'INT / 2' },
    { code: 'MOV', label: 'Mouvement', value: species.mov, detail: species.name },
    { code: 'PF', label: 'Fatigue optionnelle', value: scores.force + scores.constitution, detail: 'FOR+CON' },
    { code: 'SAN', label: 'Santé mentale opt.', value: scores.pouvoir * 5, detail: 'POU×5' }
  ];
}

function shiftCharacterPoint(key, delta) {
  if (!characterState.generated) return;
  const stat = characterState.stats[key];
  if (!stat) return;

  if (delta > 0) {
    if (characterReserve() <= 0) return;
    if (stat.base + stat.adjust >= 21) return;
    stat.adjust += 1;
  } else {
    if (stat.adjust > 0) {
      stat.adjust -= 1;
    } else {
      if (characterMovedOut() >= MAX_CHARACTER_MOVES) return;
      if (stat.base + stat.adjust <= 3) return;
      stat.adjust -= 1;
    }
  }

  characterState.saved = false;
  characterSheetNeedsSync = true;
  renderCharacterSheet();
}

function renderCharacterSheet() {
  const grid = document.getElementById('character-grid');
  if (!grid) return;
  const derivedEl = document.getElementById('character-derived');
  const referenceEl = document.getElementById('character-reference');
  const calculationsEl = document.getElementById('character-calculations');

  const nameInput = document.getElementById('character-name');
  const hasName = !!(nameInput && nameInput.value.trim());
  const movedOut = characterMovedOut();
  const reserve = characterReserve();
  const canSave = characterState.generated && hasName && reserve === 0 && !characterState.saved;

  renderCharacterAgeHint();
  const serverCreation = !!window.SUPABASE_CONFIG?.characterV2;
  const authoritative = !!getPlayerCharacter()?.generation?.serverGenerated;
  document.getElementById('character-species').disabled = serverCreation && characterState.generated;
  const generateButton = document.getElementById('char-generate-btn');
  generateButton.disabled = characterState.generated || characterRerollSaving;
  generateButton.textContent = characterRerollSaving && !characterState.generated ? 'Enregistrement…' : 'Générer';
  const rerollButton = document.getElementById('char-reroll-btn');
  rerollButton.disabled = !characterState.generated || (serverCreation && !authoritative) || characterState.rerollsUsed >= MAX_CHARACTER_REROLLS || characterRerollSaving || characterRerollConfirming;
  rerollButton.textContent = characterRerollSaving && characterState.generated
    ? 'Enregistrement…'
    : characterRerollConfirming ? 'Confirmation…' : 'Relancer';
  document.getElementById('char-save-btn').disabled = !canSave || (serverCreation && !authoritative) || characterRerollSaving;
  document.getElementById('char-new-btn').disabled = !characterState.saved || characterRerollSaving;
  const characterNameInput = document.getElementById('character-name');
  if (characterNameInput) characterNameInput.disabled = characterRerollSaving;
  document.querySelectorAll('[data-character-field]').forEach(field => { field.disabled = characterRerollSaving; });
  document.getElementById('char-rerolls').textContent = `Relances restantes: ${MAX_CHARACTER_REROLLS - characterState.rerollsUsed}`;
  document.getElementById('char-moved').textContent = `Points déplacés: ${movedOut}/${MAX_CHARACTER_MOVES}`;
  document.getElementById('char-reserve').textContent = `Réserve: ${reserve}`;
  document.getElementById('char-reserve').classList.toggle('char-warn', reserve > 0);
  renderCharacterReference(referenceEl);
  renderCharacterCalculations(calculationsEl);

  const empty = document.getElementById('char-empty');
  empty.style.display = characterState.generated ? 'none' : '';
  grid.style.display = characterState.generated ? 'grid' : 'none';

  if (!characterState.generated) {
    grid.innerHTML = '';
    if (derivedEl) {
      derivedEl.innerHTML = '';
      derivedEl.style.display = 'none';
    }
    return;
  }

  grid.innerHTML = CHARACTER_STATS.map(def => {
    const stat = characterState.stats[def.key];
    const finalVal = characterFinal(def);
    const formula = stat.formula || formulaForStat(def);
    const detail = `${stat.rolls.join(' + ')}${formatCalculationPart(formula.mod)}`;
    const racialDetail = stat.racial
      ? ` · Race ${formatSignedFormula(stat.racial)} (${stat.racial.rolls.join(' + ')}) = ${formatSignedValue(stat.racial.adjust)}`
      : '';
    const clampDetail = stat.rawBase !== stat.base ? ` · borné ${stat.base}` : '';
    const statDetail = stat.imported
      ? `Importé · valeur ${finalVal}`
      : `Base ${stat.rolledBase ?? stat.base} · ${formatFormula(formula)} (${detail})${racialDetail}${clampDetail}`;
    const adjustClass = stat.adjust > 0 ? 'pos' : stat.adjust < 0 ? 'neg' : '';
    const addDisabled = ((serverCreation && !authoritative) || reserve <= 0 || finalVal >= 21) ? 'disabled' : '';
    const removeDisabled = ((serverCreation && !authoritative) || (movedOut >= MAX_CHARACTER_MOVES && stat.adjust <= 0) || finalVal <= 3) ? 'disabled' : '';
    const testLine = def.test
      ? `<div class="stat-test-line">${def.test}: ${finalVal * 5}%</div>`
      : '<div class="stat-test-line muted">Pas de jet de caractéristique</div>';

    return `<div class="stat-card has-tooltip" tabindex="0" data-tooltip="${escapeAttribute(def.help)}">
      <div class="stat-head">
        <span class="stat-code">${def.code}</span>
        <span class="stat-name">${def.label} <span class="tooltip-hint" aria-hidden="true">?</span></span>
      </div>
      <div class="stat-score">${finalVal}</div>
      ${testLine}
      <div class="stat-detail">${statDetail}</div>
      <div class="stat-controls">
        <button class="char-step" type="button" onclick="shiftCharacterPoint('${def.key}', -1)" ${removeDisabled}>−</button>
        <span class="stat-adjust ${adjustClass}">${formatAdjust(stat.adjust)}</span>
        <button class="char-step" type="button" onclick="shiftCharacterPoint('${def.key}', 1)" ${addDisabled}>+</button>
      </div>
    </div>`;
  }).join('');

  if (derivedEl) {
    derivedEl.style.display = '';
    derivedEl.innerHTML = `<div class="slabel">Caractéristiques dérivées</div>
      <div class="derived-grid">
        ${characterDerived().map(item => `<div class="derived-card">
          <div class="derived-code">${item.code}</div>
          <div class="derived-value">${item.value}</div>
          <div class="derived-label">${item.label}</div>
          <div class="derived-detail">${item.detail}</div>
        </div>`).join('')}
      </div>`;
  }
}

function renderCharacterCalculations(calculationsEl) {
  if (!calculationsEl) return;

  const species = currentSpecies();
  const profession = currentProfession();
  const age = currentCharacterAge();
  const ageText = formatSpeciesAge(age, species);
  if (!characterState.generated) {
    calculationsEl.value = [
      `Espèce sélectionnée : ${species.name}`,
      `Modificateurs : ${species.modifierText}`,
      `MOV : ${species.mov}`,
      age !== null ? `Âge : ${ageText}` : 'Âge : non défini',
      profession ? `Profession : ${profession.name}` : 'Profession : non sélectionnée',
      '',
      'Générez une série pour afficher le détail des jets et des caractéristiques dérivées.'
    ].join('\n');
    return;
  }

  const scores = characterScores();
  const hitPoints = Math.ceil((scores.constitution + scores.taille) / 2);
  const majorWound = Math.ceil(hitPoints / 2);
  const personalPoints = scores.intelligence * 10;
  const lines = [
    `Espèce : ${species.name} (${species.modifierText})`,
    `Profession : ${profession ? profession.name : 'non sélectionnée'}`,
    `Richesse : ${(document.querySelector('[data-character-field="richesse"]')?.value || 'non définie')}`,
    age !== null ? `Âge : ${ageText}` : 'Âge : non défini',
    '',
    'Caractéristiques'
  ];

  CHARACTER_STATS.forEach(def => {
    const stat = characterState.stats[def.key];
    const formula = stat.formula || formulaForStat(def);
    const testText = def.test ? `, ${def.test} ${characterFinal(def)}×5 = ${characterFinal(def) * 5}%` : '';
    if (stat.imported) {
      const adjustText = stat.adjust ? `, ajustement ${formatAdjust(stat.adjust)} => ${characterFinal(def)}` : '';
      lines.push(`${def.code} ${def.label} : valeur importée ${stat.base}${adjustText}${testText}`);
      return;
    }
    const rollExpr = `${stat.rolls.join(' + ')}${formatCalculationPart(formula.mod)}`;
    const adjustText = stat.adjust ? `, ajustement ${formatAdjust(stat.adjust)} => ${characterFinal(def)}` : '';
    const racialText = stat.racial
      ? ` ; mod. ${species.name} ${formatSignedFormula(stat.racial)} = ${formatSignedValue(stat.racial.adjust)}`
      : '';
    const clampText = stat.rawBase !== stat.base ? ` ; borné ${stat.base}` : '';
    lines.push(`${def.code} ${def.label} : ${formatFormula(formula)} = ${rollExpr} = ${stat.rolledBase ?? stat.base}${racialText} ; départ ${stat.rawBase ?? stat.base}${clampText}${adjustText}${testText}`);
  });

  lines.push(
    '',
    'Caractéristiques dérivées',
    `BD : FOR ${scores.force} + TAI ${scores.taille} = ${scores.force + scores.taille} => ${damageBonus(scores.force + scores.taille)}`,
    `PV : plafond((CON ${scores.constitution} + TAI ${scores.taille}) / 2) = ${hitPoints}`,
    `Blessure majeure : plafond(PV ${hitPoints} / 2) = ${majorWound}`,
    `PP : POU ${scores.pouvoir}`,
    `Bonus expérience : plafond(INT ${scores.intelligence} / 2) = +${Math.ceil(scores.intelligence / 2)}`,
    `MOV : ${species.mov} (${species.name})`,
    `Fatigue optionnelle : FOR ${scores.force} + CON ${scores.constitution} = ${scores.force + scores.constitution}`,
    `Santé mentale optionnelle : POU ${scores.pouvoir} × 5 = ${scores.pouvoir * 5}`,
    '',
    'Compétences',
    'Points professionnels : 325 (niveau Héroïque du livret)',
    `Points personnels : INT ${scores.intelligence} × 10 = ${personalPoints}`
  );

  if (species.culturalSkills) lines.push(`Compétences culturelles : ${species.culturalSkills}`);
  if (profession) lines.push(`Compétences de profession : ${profession.skills}`);
  if (profession?.special) lines.push(`Spécial profession : ${profession.special}`);
  if (species.special) lines.push(`Spécial espèce : ${species.special}`);

  calculationsEl.value = lines.join('\n');
}

function renderCharacterReference(referenceEl) {
  if (!referenceEl) return;
  const species = currentSpecies();
  const profession = currentProfession();
  const scores = characterState.generated ? characterScores() : null;
  const personalPoints = scores ? scores.intelligence * 10 : null;
  const age = currentCharacterAge();
  const ageText = formatSpeciesAge(age, species);

  referenceEl.innerHTML = `<div class="slabel">Références du livret</div>
    <div class="reference-grid">
      <div class="reference-card">
        <div class="reference-title">${species.name}</div>
        <div class="reference-line"><b>Mod.</b> ${species.modifierText}</div>
        <div class="reference-line"><b>MOV</b> ${species.mov}</div>
        ${age !== null ? `<div class="reference-line"><b>Âge</b> ${ageText}</div>` : ''}
        ${species.culturalSkills ? `<div class="reference-line"><b>Culture</b> ${species.culturalSkills}</div>` : ''}
        <div class="reference-line"><b>Prof.</b> ${species.suggestedProfessions}</div>
        ${species.special ? `<div class="reference-note">${species.special}</div>` : ''}
      </div>
      <div class="reference-card">
        <div class="reference-title">${profession ? profession.name : 'Profession'}</div>
        ${profession ? `<div class="reference-line"><b>Richesse suggérée</b> ${profession.richesse}</div>
          <div class="reference-line"><b>Compétences</b> ${profession.skills}</div>
          ${profession.special ? `<div class="reference-note">${profession.special}</div>` : ''}` : '<div class="reference-line muted">Aucune profession sélectionnée.</div>'}
        <div class="reference-line"><b>Points prof.</b> 325 · <b>Perso</b> ${personalPoints ?? 'INT × 10'}</div>
      </div>
    </div>`;
}

async function submitCharacterSheet() {
  if (!characterState.generated) return;
  const name = document.getElementById('character-name').value.trim();
  if (!name) { showToast('Entre le nom du personnage', 'error'); return; }
  if (characterReserve() !== 0) { showToast('Replace les points retirés avant d’enregistrer', 'error'); return; }
  if (window.SUPABASE_CONFIG?.characterV2) { await saveServerGeneration('save'); return; }

  const stats = {};
  CHARACTER_STATS.forEach(def => {
    stats[def.key] = characterFinal(def);
  });

  const saved = await saveCharacterSheet(name, getCharacterDetails(), stats, {
    rerollsUsed: characterState.rerollsUsed,
    stats: characterState.stats
  });
  if (saved) {
    characterState.saved = true;
    renderCharacterSheet();
  }
}

function formatPercentile(value) {
  return value === 100 ? '00' : String(value).padStart(2, '0');
}

function brpDifficulty(value) {
  return BRP_DIFFICULTIES.find(item => item.value === value) || BRP_DIFFICULTIES.find(item => item.value === 'normal');
}

function clampPercentScore(value) {
  return Math.max(1, Math.min(300, value));
}

function normalizeSkillSearch(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('fr-FR')
    .trim();
}

function readBrpSheetSkills() {
  let sheet = null;
  try {
    sheet = JSON.parse(localStorage.getItem(characterDraftKey()));
  } catch (error) {
    console.warn('Compétences locales illisibles.', error);
  }
  const savedSkills = Array.isArray(sheet?.skills) ? sheet.skills : [];
  const skills = BRP_ACTIVE_SKILLS.map(({ skill: [name], index }) => {
    const saved = savedSkills[index] || {};
    const score = parseInt(saved.score, 10);
    return Number.isFinite(score) && score > 0
      ? { index, id: saved.id, kind: 'skill', name, score: clampPercentScore(score), checked: !!saved.checked }
      : null;
  }).filter(Boolean);
  const spells = (Array.isArray(sheet?.spells) ? sheet.spells : []).flatMap((spell, index) => {
    if (!spell?.name) return [];
    const score = spellScore(sheet,spell);
    return score > 0 ? [{ index, id: spell.id, kind: 'spell', name: spell.name, score: clampPercentScore(score), checked: !!spell.checked }] : [];
  });
  return [...skills, ...spells];
}

function closeBrpSkillOptions() {
  const input = document.getElementById('brp-skill-filter');
  const options = document.getElementById('brp-skill-options');
  if (!input || !options) return;
  options.hidden = true;
  input.setAttribute('aria-expanded', 'false');
  brpSkillActiveIndex = -1;
}

function renderBrpSkillOptions() {
  const input = document.getElementById('brp-skill-filter');
  const options = document.getElementById('brp-skill-options');
  const hint = document.getElementById('brp-skill-hint');
  if (!input || !options || !hint) return;

  const allSkills = readBrpSheetSkills();
  const filter = normalizeSkillSearch(input.value);
  brpSkillMatches = allSkills.filter(skill => normalizeSkillSearch(skill.name).startsWith(filter));
  brpSkillActiveIndex = Math.min(brpSkillActiveIndex, brpSkillMatches.length - 1);

  if (!allSkills.length) {
    options.innerHTML = '<div class="brp-skill-empty">Ouvrez puis renseignez la fiche complète pour charger ses compétences et ses sorts.</div>';
    hint.textContent = 'Aucun score disponible dans la fiche complète';
  } else if (!brpSkillMatches.length) {
    options.innerHTML = '<div class="brp-skill-empty">Aucune compétence ni aucun sort ne commence par ce texte.</div>';
    hint.textContent = `${allSkills.length} compétences et sorts disponibles`;
  } else {
    options.innerHTML = [['skill', 'Compétences'], ['spell', 'Sorts']].map(([kind, label]) => {
      const entries = brpSkillMatches.filter(skill => skill.kind === kind);
      if (!entries.length) return '';
      return `<div role="group" aria-label="${label}">
        <div class="brp-skill-group" aria-hidden="true">${label} <span>${entries.length}</span></div>
        ${entries.map(skill => {
          const index = brpSkillMatches.indexOf(skill);
          return `
      <button class="brp-skill-option${index === brpSkillActiveIndex ? ' active' : ''}" type="button" role="option"
        aria-selected="${index === brpSkillActiveIndex}" data-brp-skill-index="${skill.index}" data-brp-skill-kind="${skill.kind}">
        <span>${escapeAttribute(skill.name)}${skill.checked ? ' ✓' : ''}</span>
        <span class="brp-skill-option-score">${skill.score}%</span>
      </button>`;
        }).join('')}</div>`;
    }).join('');
    const skillCount = allSkills.filter(skill => skill.kind === 'skill').length;
    const spellCount = allSkills.length - skillCount;
    hint.textContent = `${skillCount} compétences · ${spellCount} sorts · saisissez le début du nom`;
  }
  options.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

function selectBrpSkill(skill) {
  if (!skill) return;
  brpSelectedSkill = { ...skill };
  const filterInput = document.getElementById('brp-skill-filter');
  const scoreInput = document.getElementById('brp-test-score');
  if (filterInput) filterInput.value = skill.name;
  if (scoreInput) scoreInput.value = skill.score;
  closeBrpSkillOptions();
}

function initBrpSkillPicker() {
  const input = document.getElementById('brp-skill-filter');
  const options = document.getElementById('brp-skill-options');
  if (!input || !options) return;

  input.addEventListener('focus', renderBrpSkillOptions);
  input.addEventListener('input', () => {
    brpSelectedSkill = null;
    brpSkillActiveIndex = -1;
    renderBrpSkillOptions();
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      closeBrpSkillOptions();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (options.hidden) renderBrpSkillOptions();
      if (!brpSkillMatches.length) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      brpSkillActiveIndex = (brpSkillActiveIndex + delta + brpSkillMatches.length) % brpSkillMatches.length;
      renderBrpSkillOptions();
      options.querySelector('.brp-skill-option.active')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (event.key === 'Enter' && !options.hidden && brpSkillMatches.length) {
      event.preventDefault();
      selectBrpSkill(brpSkillMatches[Math.max(0, brpSkillActiveIndex)]);
    }
  });
  options.addEventListener('mousedown', event => {
    event.preventDefault();
    const button = event.target.closest('[data-brp-skill-index]');
    if (!button) return;
    selectBrpSkill(brpSkillMatches.find(skill => skill.index === Number(button.dataset.brpSkillIndex) && skill.kind === button.dataset.brpSkillKind));
  });
  document.addEventListener('click', event => {
    if (!event.target.closest('.brp-skill-combobox')) closeBrpSkillOptions();
  });
}

let experienceSaveQueue = Promise.resolve();
function markBrpSkillExperience(index, kind = 'skill') {
  if (!Number.isInteger(index) || index < 0 || !['skill', 'spell'].includes(kind)) return;
  let sheet = null;
  try {
    sheet = JSON.parse(localStorage.getItem(characterDraftKey())) || {};
  } catch (error) {
    sheet = {};
  }
  const collection = kind === 'spell' ? 'spells' : 'skills';
  sheet[collection] = Array.isArray(sheet[collection]) ? sheet[collection] : [];
  if (brpSelectedSkill?.index === index && (brpSelectedSkill.kind || 'skill') === kind) brpSelectedSkill.checked = true;
  if (results?.characterTest?.skill?.index === index && (results.characterTest.skill.kind || 'skill') === kind) results.characterTest.skill.checked = true;
  sheet[collection][index] = { ...(sheet[collection][index] || {}), checked: true };
  localStorage.setItem(characterDraftKey(), JSON.stringify(sheet));
  const pendingKey = `${characterDraftKey()}.experience`;
  let pending = {};
  try { pending = JSON.parse(localStorage.getItem(pendingKey)) || {}; } catch { /* Nouvelle liste. */ }
  const owner = JSON.stringify([sheet.fields?.name || '', sheet.fields?.player || '']);
  if (pending.owner !== owner) pending = { owner, checks: [] };
  pending.checks = (pending.checks || []).filter(check => check.kind !== kind || check.index !== index);
  pending.checks.push({ kind, index, id: sheet[collection][index].id, name: sheet[collection][index].name });
  localStorage.setItem(pendingKey, JSON.stringify(pending));
  document.getElementById('character-sheet-frame')?.contentWindow?.diceForgeSheet?.setSkillChecked(index, true, kind);

  if (brpSelectedSkill?.index === index && (brpSelectedSkill.kind || 'skill') === kind) brpSelectedSkill.checked = true;
  if (results?.characterTest?.skill?.index === index && (results.characterTest.skill.kind || 'skill') === kind) results.characterTest.skill.checked = true;
  const key = characterDraftKey();
  const check = { kind, index, id: sheet[collection][index].id, name: sheet[collection][index].name };
  const room = JSON.parse(localStorage.getItem('diceforge_room') || 'null');
  experienceSaveQueue = experienceSaveQueue.then(async () => {
    try {
      const saved = await saveExperienceCheck(getSupabaseClient(), room, check, sheet.state_id);
      if (characterDraftKey() === key) {
        const draft = JSON.parse(localStorage.getItem(key) || 'null');
        if (draft && draft.state_id === sheet.state_id) {
          draft.revision = saved.sheet_data.revision;
          localStorage.setItem(key, JSON.stringify(draft));
          document.getElementById('character-sheet-frame')?.contentWindow?.diceForgeSheet?.adoptCloudRevision(saved.sheet_data);
        }
      }
    } catch (error) {
      showToast(`Coche conservée localement, sauvegarde en ligne impossible : ${error.message || 'erreur réseau'}`, 'error');
    }
  });
}

function markSuccessfulTestExperience(test) {
  if (test.serverChecked === false) return;
  if (test?.kind === 'brp' && test.success && test.skill) {
    markBrpSkillExperience(test.skill.index, test.skill.kind || 'skill');
  }
}

// Défenses successives : −30, −60, −90 ; les autres malus du même jet s'additionnent.
function isBrpMalus(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100 && value % 10 === 0;
}

function brpThresholdFor(score, difficulty, malus = 0) {
  const adjustedScore = Math.max(0, score - malus);
  if (!adjustedScore) return 0;
  if (difficulty.mode === 'impossible') return 0;
  return difficulty.divisor ? Math.ceil(adjustedScore / difficulty.divisor) : Math.ceil(adjustedScore * (difficulty.multiplier || 1));
}

function fumbleMinFor(threshold) {
  if (threshold <= 20) return 96;
  if (threshold <= 40) return 97;
  if (threshold <= 60) return 98;
  if (threshold <= 80) return 99;
  return 100;
}

// guaranteedLimit : chance minimale (01–05) accordée par le serveur malgré un malus.
function evaluatePercentile(threshold, rollValue, guaranteedLimit = 0) {
  const criticalLimit = Math.max(1, Math.ceil(threshold / 20));
  const specialLimit = Math.max(0, Math.ceil(threshold / 5));
  const fumbleMin = fumbleMinFor(threshold);
  const rollLabel = formatPercentile(rollValue);

  if (rollValue >= fumbleMin) {
    return { success: false, level: 'fumble', label: 'Maladresse', criticalLimit, specialLimit, fumbleMin, rollLabel };
  }
  if (rollValue === 1) {
    return { success: true, level: 'critical', label: 'Réussite critique', criticalLimit, specialLimit, fumbleMin, rollLabel };
  }
  if ((rollValue >= 96 && threshold < 100) || rollValue > Math.max(threshold, guaranteedLimit)) {
    return { success: false, level: 'failure', label: 'Échec', criticalLimit, specialLimit, fumbleMin, rollLabel };
  }
  if (rollValue <= criticalLimit) {
    return { success: true, level: 'critical', label: 'Réussite critique', criticalLimit, specialLimit, fumbleMin, rollLabel };
  }
  if (rollValue <= specialLimit) {
    return { success: true, level: 'special', label: 'Réussite spéciale', criticalLimit, specialLimit, fumbleMin, rollLabel };
  }
  return { success: true, level: 'success', label: 'Réussite', criticalLimit, specialLimit, fumbleMin, rollLabel };
}

function createPercentileTest({ kind, typeLabel, name, code, score, threshold, difficulty, skill = null, malus = 0 }) {
  return {
    kind,
    typeLabel,
    name,
    code,
    score,
    threshold,
    difficulty,
    malus,
    skill,
    difficultyLabel: difficulty?.shortLabel || 'Moyen',
    success: false,
    automatic: false
  };
}

function brpTestSummary(test) {
  if (test.kind === 'character') {
    return `${test.name} ${test.code} ${test.score} × 5 = ${test.threshold}% · jet ${test.rollLabel}`;
  }
  if (test.kind === 'course') {
    const capped = test.rawThreshold > test.threshold ? `, plafonné à ${test.threshold}%` : '';
    return `DEX ${test.dex} + MOV ${test.movement} = ${test.dex + test.movement} × 3 = ${test.rawThreshold}%${capped} · jet ${test.rollLabel}`;
  }

  const base = `${test.skill?.name || 'Test BRP'} ${test.score}% · ${test.difficulty?.label || test.difficultyLabel}${!test.automatic && test.malus ? ` · malus −${test.malus}` : ''}`;
  if (test.automatic) return `${base} => ${test.label}`;
  return `${base} => ${test.threshold}% · jet ${test.rollLabel}`;
}

function brpTestExpression(test) {
  if (test.kind === 'character') return `${test.name} ${test.code} ${test.score}×5 (${test.threshold}%)`;
  if (test.kind === 'course') return `Jet de Course (DEX ${test.dex} + MOV ${test.movement}) × 3 (${test.threshold}%)`;
  const name = test.skill?.name || 'Test BRP';
  return `${name} ${test.score}% · ${test.difficulty?.label || test.difficultyLabel}${test.malus ? ` · malus −${test.malus}` : ''} (${test.threshold}%)`;
}

function sendPercentileTest(test, totalValue) {
  const isStrongSuccess = test.level === 'critical' || test.level === 'special';
  const courseDetail = test.kind === 'course' ? ` · ${courseProgressText(test)}` : '';
  const rules = test.automatic ? '' : ` · Critique ≤ ${formatPercentile(test.criticalLimit)} · Spéciale ≤ ${formatPercentile(test.specialLimit)} · Maladresse ${formatPercentile(test.fumbleMin)}–00${test.guaranteedLimit ? ` · Base ≥ 5 % : réussite ≤ ${formatPercentile(test.guaranteedLimit)}` : ''}`;
  sendRoll(brpTestExpression(test), `${brpTestSummary(test)} · [${test.rollLabel}] ${test.label}${rules}${courseDetail}`, totalValue, isStrongSuccess, !test.success, cfg.hide, getPlayerCharacter()?.nom);
}

function courseProgressText(test) {
  if (!test.success) return test.level === 'fumble' ? 'Incident · progression utile 0 m' : 'Progression utile 0 m';
  const advantage = test.level === 'critical'
    ? ' · avantage majeur'
    : test.level === 'special' ? ' · avantage' : '';
  return `Progression MOV ${test.movement} × 2 = ${test.distance} m${advantage}`;
}

// ——— render result ———
function renderResult() {
  const el = document.getElementById('result-area');
  if (!results) { el.innerHTML = ''; return; }
  const { groups, total, mod, characterTest } = results;
  if (total === null) { el.innerHTML = ''; return; }

  if (results.blind) {
    el.innerHTML = `<div class="total-box blind-box">
      <div class="total-lbl">🎭 Jet caché</div>
      <div class="total-num blind-q">?</div>
      <div class="total-brkd">Jet envoyé — résultat visible uniquement par le MJ</div>
    </div>`;
    return;
  }

  let html = '';

  if (total !== null) {
    const hasCrit = groups.length === 1 && groups[0].type === 20 && groups[0].rolls.some(r => r.val === 20);
    const hasFail = groups.length === 1 && groups[0].type === 20 && groups[0].rolls.some(r => r.val === 1);
    const multiDice = groups.reduce((s, g) => s + g.rolls.length, 0) > 1 || mod !== 0;

    let brkd = '';
    if (characterTest) {
      const fumbleText = characterTest.fumbleMin === 100 ? '00' : `${formatPercentile(characterTest.fumbleMin)}–00`;
      const thresholdLine = characterTest.automatic
        ? ''
        : `<div class="total-brkd test-thresholds">Critique ≤ ${formatPercentile(characterTest.criticalLimit)} · Spéciale ≤ ${formatPercentile(characterTest.specialLimit)} · Maladresse ${fumbleText}${characterTest.guaranteedLimit ? ` · Réussite ≤ ${formatPercentile(characterTest.guaranteedLimit)} (base ≥ 5 %)` : ''}</div>`;
      const courseLine = characterTest.kind === 'course'
        ? `<div class="total-brkd course-progress">${courseProgressText(characterTest)}</div>`
        : '';
      brkd = `${thresholdLine}${courseLine}`;
    } else if (multiDice) {
      const parts = groups.map(g => g.rolls.map(r => r.val).join(' + ')).join(' + ');
      const modStr = mod !== 0 ? (mod >= 0 ? ` <span class="total-mod">+ ${mod}</span>` : ` <span class="total-mod">− ${Math.abs(mod)}</span>`) : '';
      brkd = `<div class="total-brkd">${parts}${modStr} = ${total}</div>`;
    }
    const critMsg = characterTest
      ? `<div class="test-msg ${characterTest.level}">${characterTest.label}</div>`
      : hasCrit ? '<div class="crit-msg crit">⭐ Coup Critique !</div>' : hasFail ? '<div class="crit-msg fail">💀 Échec Critique !</div>' : '';

    html += totalResultHtml({
      label: characterTest ? characterTest.skill?.name || characterTest.name || 'Test BRP' : 'Résultat Total',
      value: characterTest ? characterTest.rollLabel : total,
      critical: hasCrit, messageHtml: critMsg, detailsHtml: brkd
    });
  }

  el.innerHTML = html;
}

function quickCharacteristicTest(key) {
  if (rolling) return;
  const def = CHARACTER_STATS.find(stat => stat.key === key);
  const character = getPlayerCharacter();
  const score = Number(character && character[key]);
  if (!def || !def.test || !Number.isFinite(score)) {
    showToast('Aucune fiche liée pour ce test', 'error');
    return;
  }

  const threshold = score * 5;
  const test = createPercentileTest({
    kind: 'character',
    typeLabel: 'Caractéristique',
    key,
    code: def.code,
    name: def.test,
    score,
    threshold,
    difficulty: brpDifficulty('normal')
  });
  startPercentileRoll(test);
}

function readCourseProfile() {
  let sheet = null;
  try {
    sheet = JSON.parse(localStorage.getItem(characterDraftKey()));
  } catch (error) {
    console.warn('Fiche complète locale illisible pour le Jet de Course.', error);
  }

  const sheetFrame = document.getElementById('character-sheet-frame');
  const liveSheet = sheetFrame?.contentDocument;
  const character = getPlayerCharacter();
  const liveDex = Number(liveSheet?.querySelector('[data-stat="dexterite"]')?.value);
  const liveMovement = Number(liveSheet?.querySelector('[data-field="movement"]')?.value);
  const sheetDex = Number(sheet?.stats?.dexterite);
  const characterDex = Number(character?.dexterite);
  const sheetMovement = Number(sheet?.fields?.movement);
  const speciesMovement = Number(character?.espece ? speciesByName(character.espece)?.mov : 0);

  return {
    dex: liveDex > 0 ? liveDex : (sheetDex > 0 ? sheetDex : characterDex),
    movement: liveMovement > 0
      ? liveMovement
      : (sheetMovement > 0 ? sheetMovement : (speciesMovement > 0 ? speciesMovement : 10))
  };
}

function quickCourseTest() {
  if (rolling) return;
  const { dex, movement } = readCourseProfile();
  if (!Number.isFinite(dex) || dex <= 0) {
    showToast('Renseigne la DEX dans la fiche personnage avant ce jet', 'error');
    return;
  }

  const rawThreshold = (dex + movement) * 3;
  const threshold = Math.min(95, rawThreshold);
  const test = createPercentileTest({
    kind: 'course',
    typeLabel: 'Jet de Course',
    name: 'Jet de Course',
    code: 'COURSE',
    score: rawThreshold,
    threshold,
    difficulty: brpDifficulty('normal')
  });
  Object.assign(test, {
    dex,
    movement,
    rawThreshold,
    distance: movement * 2
  });
  startPercentileRoll(test);
}

function rollBrpPercentileTest() {
  if (rolling) return;

  const scoreInput = document.getElementById('brp-test-score');
  const difficulty = brpDifficulty(document.getElementById('brp-test-difficulty')?.value);
  const score = clampPercentScore(parseInt(scoreInput?.value, 10) || 0);

  if (!scoreInput || !Number.isFinite(parseInt(scoreInput.value, 10)) || parseInt(scoreInput.value, 10) <= 0) {
    showToast('Entre un score de 1 à 300%', 'error');
    return;
  }

  if (scoreInput) scoreInput.value = score;
  const selectedMalus = Number(document.getElementById('brp-test-malus')?.value || 0);
  const malus = isBrpMalus(selectedMalus) ? selectedMalus : 0;
  const threshold = brpThresholdFor(score, difficulty, malus);
  const test = createPercentileTest({
    kind: 'brp',
    typeLabel: 'Test BRP',
    name: 'Test BRP',
    score,
    threshold,
    difficulty,
    malus,
    skill: brpSelectedSkill ? { ...brpSelectedSkill, score } : null
  });

  startPercentileRoll(test);
}

async function startPercentileRoll(test) {
  let serverRoll = null;
  if (test.kind === 'brp' && test.skill && window.SUPABASE_CONFIG?.characterV2) {
    setRollingUi(true);
    try {
      const key = characterDraftKey();
      const sheet = JSON.parse(localStorage.getItem(key) || 'null');
      const room = JSON.parse(localStorage.getItem('diceforge_room') || 'null');
      const resource = test.skill.kind === 'spell' ? 'spell' : 'skill';
      const target = resource === 'skill' ? sheet?.skills?.[test.skill.index] : sheet?.spells?.[test.skill.index];
      if (!sheet?.state_id || !target?.id || !room?.code) throw new Error('Sauvegardez la fiche avant de lancer ce jet.');
      const pendingKey = `${key}:roll:${resource}:${target.id}:${test.difficulty.value}:${test.malus}`;
      const request = localStorage.getItem(pendingKey) || crypto.randomUUID();
      localStorage.setItem(pendingKey, request);
      const {data,error} = await getSupabaseClient().rpc('df_roll_skill_test', {
        p_state:sheet.state_id,p_room:room.code,p_resource:resource,p_id:target.id,
        p_difficulty:test.difficulty.value,p_malus:test.malus,p_request:request
      });
      if (error) throw error;
      localStorage.removeItem(pendingKey);
      test.score=data.score; test.threshold=data.threshold; test.serverChecked=data.checked; test.guaranteedLimit=data.guaranteed || 0;
      serverRoll=data.roll;
    } catch (error) { finishRollingUi(); showToast(`Jet impossible : ${error.message || 'connexion indisponible'}`, 'error'); return; }
  }
  const groups = [{
    type: 100,
    rolls: [{ val: null, state: 'rolling' }]
  }];

  setRollingUi(true);
  results = { groups, total: null, rawTotal: null, mod: 0, characterTest: test };
  const blind = isBlindRoll();
  sndRoll(blind);

  const anim = cfg.anim && !blind;
  const dur = anim ? 1800 : 0;
  const finalValue = serverRoll ?? rnd(1, 100);
  groups[0].rolls[0].finalVal = finalValue;
  sendPercentileTest({ ...test, ...evaluatePercentile(test.threshold, finalValue, test.guaranteedLimit) }, finalValue);
  if (anim) {
    groups[0].rolls[0].val = rnd(1, 100);
    document.getElementById('result-area').style.visibility = 'hidden';
    renderResult();
    D3D.roll(groups, dur, () => finalizePercentileTest(groups, test));
  } else {
    finalizePercentileTest(groups, test);
  }
}

function finalizePercentileTest(groups, test) {
  const roll = groups[0].rolls[0];
  roll.val = roll.finalVal !== undefined ? roll.finalVal : rnd(1, 100);
  Object.assign(test, evaluatePercentile(test.threshold, roll.val, test.guaranteedLimit));
  roll.state = test.success ? 's-high' : 's-low';

  results = { groups, total: roll.val, rawTotal: roll.val, mod: 0, characterTest: test, blind: isBlindRoll() };
  markSuccessfulTestExperience(test);
  finishRollingUi();
  renderResult();
}

// ——— expose handlers used by inline onclick attributes ———
window.chg = chg;
window.clearExpr = clearExpr;
window.toggleSetting = toggleSetting;
window.setHiddenRoll = setHiddenRoll;
window.switchTab = switchTab;
window.rollAll = rollAll;
window.renderExBar = renderExBar;
window.quickCharacteristicTest = quickCharacteristicTest;
window.quickCourseTest = quickCourseTest;
window.rollBrpPercentileTest = rollBrpPercentileTest;
window.markBrpSkillExperience = markBrpSkillExperience;
window.generateCharacterStats = generateCharacterStats;
window.rerollCharacterStats = rerollCharacterStats;
window.resetCharacterSheet = resetCharacterSheet;
window.characterNameChanged = characterNameChanged;
window.characterProfileChanged = characterProfileChanged;
window.renderCharacterSheet = renderCharacterSheet;
window.shiftCharacterPoint = shiftCharacterPoint;
window.submitCharacterSheet = submitCharacterSheet;
window.exportCharacterSheet = exportCharacterSheet;
window.refreshCharacterFromSupabase = refreshCharacterFromSupabase;
window.openMarkdownCharacterSheet = openMarkdownCharacterSheet;
window.forceCharacterSheetSync = forceCharacterSheetSync;
window.showCharacterSheetView = showCharacterSheetView;
window.continueCharacterCreation = continueCharacterCreation;
window.importCharacterSheet = importCharacterSheet;
window.joinRoom = joinRoom;
window.createRoom = createRoom;
window.openCampaignManager = openCampaignManager;
window.purgeRoom = purgeRoom;
window.leaveRoom = leaveRoom;
window.randomFantasyName = randomFantasyName;

// ——— init ———
window.addEventListener('diceforge:character-loaded', event => {
  hydrateSavedCharacter(event.detail?.character);
  if (document.getElementById('panel-character')?.classList.contains('active')) showCharacterSheetView('complete', { sync: false });
});
initCharacterOptions();
initBrpSkillPicker();
initLaptopMode();
renderGrid();
renderExBar();
renderCharacterSheet();
initPlaceholder();
restoreSession();
openCharacterSheetFromLocation();
window.addEventListener('hashchange', openCharacterSheetFromLocation);
window.addEventListener('storage', event => {
  if (event.key !== characterDraftKey()) return;
  const refreshed = readBrpSheetSkills().find(skill => skill.index === brpSelectedSkill?.index);
  if (refreshed) brpSelectedSkill = refreshed;
  if (!document.getElementById('brp-skill-options')?.hidden) renderBrpSkillOptions();
});
