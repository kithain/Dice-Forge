// Les tableaux de sorts du site doivent rester d'accord avec les descriptions
// détaillées du livre de règles et avec le grimoire de la fiche personnage.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8').replace(/\r\n/g, '\n');
const PROFESSIONS = { S: 'Sorcier', P: 'Prêtre', C: 'Chaman', E: 'Étudiant' };

function rulebookSpells() {
  const pattern = /<h3>([^<]+)<\/h3>\n<p><strong>Portée :<\/strong> ([^<]+)<\/p>\n<p><strong>Durée :<\/strong> [^<]+<\/p>\n<p><strong>Coût en points de pouvoir par niveau :<\/strong> ([^<]+)<\/p>/g;
  return new Map([...read('BRP_ORC_traduction_FR_complete.html').matchAll(pattern)].map(([, name, range, cost]) => [
    name.replace(' (type)', ''),
    { range: range.replace(' mètres', ' m'), cost: cost.startsWith('1 par point de POU') ? '1/POU' : cost }
  ]));
}

function tableSpells(file, heading) {
  const source = read(file);
  const start = source.indexOf(heading);
  assert.notEqual(start, -1, `${file} : titre « ${heading} » introuvable`);
  const table = source.slice(start, source.indexOf('</table>', start));
  return new Map([...table.matchAll(/<tr><td><b>([^<]+)<\/b><\/td><td>([^<]*)<\/td><td>([^<]*)<\/td>(.*)<\/tr>/g)]
    .map(([, name, cost, range, rest]) => [name, { cost: cost.replace(' PP', ''), range, rest }]));
}

function grimoireSpells() {
  const source = read('js/pj-sheet.js');
  const start = source.indexOf('const SPELLS = [') + 'const SPELLS = '.length;
  return new Map(new Function(`return ${source.slice(start, source.indexOf('\n];', start) + 2)}`)());
}

const rulebook = rulebookSpells();
const grimoire = grimoireSpells();
const booklet = tableSpells('livret_reference.html', '<h2>Liste des sorts de magie</h2>');
const screen = tableSpells('ecran_joueur_BRP_ORC.html', '<h2>Liste des sorts</h2>');
assert.equal(rulebook.size, 30, 'les 30 sorts de Magie du livre sont lus');

const sorted = map => [...map.keys()].sort();
assert.deepEqual(sorted(booklet), sorted(grimoire), 'livret et grimoire listent les mêmes sorts');
assert.deepEqual(sorted(screen), sorted(grimoire), 'écran joueur et grimoire listent les mêmes sorts');

for (const [name, rule] of rulebook) {
  for (const [label, table] of [['livret', booklet], ['écran joueur', screen]]) {
    const spell = table.get(name);
    assert.ok(spell, `${name} absent : ${label}`);
    assert.equal(spell.cost, rule.cost, `${name}, coût : ${label}`);
    assert.equal(spell.range, rule.range, `${name}, portée : ${label}`);
  }
}

const totals = {};
for (const [name, professions] of grimoire) {
  assert.equal(booklet.get(name).cost, screen.get(name).cost, `${name}, coût identique dans les deux aides`);
  assert.equal(booklet.get(name).range, screen.get(name).range, `${name}, portée identique dans les deux aides`);
  const tags = [...booklet.get(name).rest.matchAll(/>([SPCE])<\/span>/g)].map(match => PROFESSIONS[match[1]]);
  assert.deepEqual(tags.sort(), [...professions].sort(), `${name}, professions`);
  for (const profession of professions) totals[profession] = (totals[profession] || 0) + 1;
}

const reference = read('livret_reference.html');
for (const [profession, total] of Object.entries(totals)) {
  const announced = reference.match(new RegExp(`<tr><td><b>${profession}</b> <span[^>]*>[SPCE]</span></td><td>(\\d+)</td>`));
  assert.equal(Number(announced?.[1]), total, `nombre de sorts annoncé : ${profession}`);
}
assert.ok(reference.includes(`aux ${grimoire.size} sorts`), 'nombre total de sorts annoncé');
console.log(`Sorts : ${rulebook.size} coûts et portées conformes au livre, ${grimoire.size} sorts cohérents.`);
