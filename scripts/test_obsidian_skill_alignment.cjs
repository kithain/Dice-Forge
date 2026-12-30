// Usage: node scripts/test_obsidian_skill_alignment.cjs <plugin-main.js> [private-snapshot.json]
// Read-only: compare the Obsidian views and export with the actual Dice Forge catalogue.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const [pluginPath, snapshotPath] = process.argv.slice(2);
if (!pluginPath) throw Error('Provide the Obsidian plugin main.js path.');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(pluginPath, 'utf8');
const canonical = fs.readFileSync(path.join(root, 'js/brp-skills.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(canonical.replace(/export /g, '') + '\nglobalThis.canonical = { BRP_SKILLS, BRP_ACTIVE_SKILLS, BRP_SKILL_GROUPS };', context);
vm.runInContext(source.slice(source.indexOf('const DICE_FORGE_SKILL_NAMES'), source.indexOf('function numericSheetValue(')) + '\nglobalThis.names = DICE_FORGE_SKILL_NAMES;', context);
const plain = value => JSON.parse(JSON.stringify(value));
const { BRP_SKILLS, BRP_ACTIVE_SKILLS, BRP_SKILL_GROUPS } = context.canonical;
assert.deepEqual(plain(context.names), plain(BRP_SKILLS.map(skill => skill[0])), 'All 57 saved positions, including retired positions, keep the canonical name');
const expected = BRP_SKILL_GROUPS.flatMap(group => BRP_ACTIVE_SKILLS.filter(entry => entry.skill[2] === group));
const skills = BRP_SKILLS.map((_, index) => ({ base: index, points: 2, score: index + 2, checked: index % 2 === 0 }));
skills[10].score = 0;
const staleMarkdown = '# Test\n\n## Compétences\n\nBudget conservé.\n\n| Compétence | Base | Points acquis | Score final | Coche |\n|---|---|---|---|---|\n| Ancien nom | 99 | 99 | 999 | [x] |\n\nNote MJ conservée.\n\n## Armes\n\nPioche 93 %.\n';
const sheet = { sheet_data: { skills, creation: { phase: 'play' }, spells: [{ name: 'Lumière', base: 16, points: 34, score: 50, checked: true }] }, markdown_content: staleMarkdown };
const before = JSON.stringify(sheet);
const displayed = context.sheetSkills(sheet);
assert.deepEqual(plain(displayed.map(skill => skill.name)), plain(expected.map(entry => entry.skill[0])), 'Only the 43 active skills appear, in sheet display order');
for (const [position, entry] of expected.entries()) {
  const actual = displayed[position];
  const saved = skills[entry.index];
  assert.equal(actual.score, saved.score, entry.skill[0] + ': no shifted score');
  assert.equal(actual.base, saved.base);
  assert.equal(actual.points, saved.points);
  assert.equal(actual.checked, saved.checked);
}
assert.equal(displayed.find(skill => skill.name === 'Défense').score, 0, 'Zero is a value, not a missing score');
assert(!context.topSkills(sheet).some(skill => skill.score === 999), 'Cards read current structured values, never the stale Markdown');
for (const newline of ['\n', '\r\n']) {
  const exported = context.sheetMarkdown({ ...sheet, markdown_content: staleMarkdown.replace(/\n/g, newline) });
  assert(exported.includes('| Arme de mêlée | 32 | 2 | 34 | [x] |'));
  assert(exported.includes('| Arme de jet | 33 | 2 | 35 | [ ] |'));
  assert(exported.includes('| Lumière | 16 | 34 | 50 | [x] |'), 'Spells retain their own values');
  assert(exported.includes('Note MJ conservée.'));
  assert(exported.includes('Budget conservé.'));
  assert(exported.endsWith('## Armes' + newline + newline + 'Pioche 93 %.' + newline));
  assert(!exported.includes('999'));
  assert(!exported.includes('| Artillerie |'));
  assert.equal(context.sheetMarkdown({ ...sheet, markdown_content: exported }), exported, 'Export is stable across repeated synchronization');
}
assert.equal(JSON.stringify(sheet), before, 'Rendering never modifies the authoritative sheet');
assert.equal(context.sheetMarkdown({ markdown_content: staleMarkdown }), staleMarkdown, 'Legacy Markdown without structured data is preserved');

// Exercise the real combat table: renaming must keep both weapon skill scores.
vm.runInContext(source.slice(source.indexOf('function numericSheetValue('), source.indexOf('function createInfoLine(')), context);
class Element {
  constructor(tag = '', options = {}) { this.tag = tag; this.text = options.text || ''; this.children = []; }
  createEl(tag, options) { const child = new Element(tag, options); this.children.push(child); return child; }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  addClass() {}
  setText(value) { this.text = String(value); }
  textContent() { return this.text + this.children.map(child => child.textContent()).join(''); }
  descendants(tag) { return this.children.flatMap(child => [...(child.tag === tag ? [child] : []), ...child.descendants(tag)]); }
}
const parent = new Element();
context.renderComparisonTables(parent, [{ state_id: 'test', player_name: 'Test' }], new Map([['test', { ...sheet, character_name: 'Test' }]]));
const combat = parent.descendants('table')[1];
for (const [name, score] of [['Arme de mêlée', 34], ['Arme de jet', 35], ['Défense', 0]]) {
  const row = combat.descendants('tr').find(row => row.children[0]?.text === name);
  assert.equal(row.children[1].textContent(), score + '%', name + ' remains visible in combat');
}

let liveChecks = 0;
if (snapshotPath) {
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  for (const current of snapshot.sheets) {
    const actual = context.sheetSkills(current);
    for (const { skill: [name], index } of expected) {
      const saved = current.sheet_data.skills[index];
      assert.equal(actual.find(skill => skill.name === name)?.score, Number(saved.score), current.character_name + ': ' + name);
      liveChecks++;
    }
    const exported = context.sheetMarkdown(current);
    for (const skill of actual) {
      assert(exported.includes(`| ${skill.name} | ${skill.base} | ${skill.points} | ${skill.score} | [${skill.checked ? 'x' : ' '}] |`));
    }
  }
}
console.log(`PASS Obsidian: canonical names, active skills, zero scores, saved positions, combat, current cards, synchronized Markdown and ${liveChecks} live skill scores.`);
