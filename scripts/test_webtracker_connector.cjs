const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const elements = new Map();
const emitted = [];
function element() {
    return {
        style: {}, dataset: {}, children: [],
        appendChild(child) {
            this.children.push(child);
            if (child.id) elements.set(child.id, child);
        },
        replaceChildren() { this.children = []; },
        addEventListener() {},
        remove() { elements.delete(this.id); },
    };
}
elements.set('webtracker-status', element());
const context = vm.createContext({
    window: { location: { origin: 'http://localhost' }, customTokenPositions: {} },
    document: {
        getElementById: id => elements.get(id) || null,
        createElement: element,
        addEventListener() {},
    },
    console,
    testSocket: { emit: (...args) => emitted.push(args) },
});
const sourceDir = path.join(__dirname, '../Roll20/Webtracker/app/static/js');
vm.runInContext(fs.readFileSync(path.join(sourceDir, 'battlemap_app.js'), 'utf8') + `
    window.TokenManager = TokenManager;
    isSyncReady = true;
    syncSocket = testSocket;
`, context);
vm.runInContext(fs.readFileSync(path.join(sourceDir, 'webtracker-connector.js'), 'utf8'), context);
const manager = new context.window.TokenManager(element());
const connector = new context.window.WebTrackerConnector(manager);
const runner = (id, number) => ({
    id, name: "Coureur d'égouts", role: 'monster', token_number: number,
    token_color: '#D9534F', hp_percent: 100,
});
const positions = () => manager.tokens.map(token => [token.style.left, token.style.top].join(','));

// Des ajouts successifs doivent créer des pions distincts et visibles.
connector.processParticipants([runner('runner-1', 1)]);
connector.processParticipants([runner('runner-1', 1), runner('runner-2', 2)]);
connector.processParticipants([runner('runner-1', 1), runner('runner-2', 2), runner('runner-3', 3)]);
assert.equal(manager.tokens.length, 3);
assert.equal(new Set(positions()).size, 3, 'Les nouveaux pions ne doivent pas se superposer');
const before = new Map(manager.tokens.map(token => [token.id, [token.style.left, token.style.top]]));

// L'ordre, les PV, le nom et le rôle peuvent changer sans déplacer les pions.
connector.processParticipants([
    { ...runner('runner-3', 3), name: 'Coureur blessé', role: 'ally', hp_percent: 40 },
    runner('runner-2', 2), runner('runner-1', 1),
]);
assert.equal(manager.tokens.length, 3);
for (const token of manager.tokens) {
    assert.deepEqual([token.style.left, token.style.top], before.get(token.id));
}
assert.equal(elements.get('runner-3').dataset.name, 'Coureur blessé');

connector.processParticipants([runner('runner-1', 1), runner('runner-3', 3)]);
assert.equal(manager.tokens.length, 2);
assert.ok(emitted.some(([event, data]) => event === 'remove_token' && data.id === 'runner-2'),
    'La suppression doit être synchronisée avec le serveur et OBS');
assert.ok(elements.has('runner-1'));
assert.ok(elements.has('runner-3'));

// Une restauration Socket.IO tardive doit garder les positions sauvegardées
// et recréer les exemplaires absents de l'ancienne carte.
const handlers = new Map();
context.io = () => ({
    on: (event, handler) => handlers.set(event, handler),
    emit: (...args) => emitted.push(args),
});
context.testManager = manager;
context.testConnector = connector;
vm.runInContext('setupSyncClient({ loadMap() {} }, testManager, testConnector);', context);
handlers.get('connect')();
handlers.get('initial_state')({ tokens: [{
    id: 'runner-3', name: "Coureur d'égouts", marker: 3,
    x: 430, y: 270, size: 50, color: '#D9534F',
}] });
assert.equal(manager.tokens.length, 2);
assert.equal(elements.get('runner-3').style.left, '430px');
assert.equal(elements.get('runner-3').style.top, '270px');
assert.ok(elements.has('runner-1'));
const emittedBeforeRemoteRemoval = emitted.length;
handlers.get('token_removed')({ id: 'runner-1' });
assert.equal(emitted.length, emittedBeforeRemoteRemoval, 'Une suppression reçue ne doit pas être réémise');

// Une scène chargée remplace le groupe et ses positions, même si les anciens
// participants sont encore dans le cache du connecteur au moment du message.
const beforeScene = emitted.length;
handlers.get('scene_loaded')({
    map: '/maps/scene-test.png',
    participants: [runner('scene-runner-1', 7), runner('scene-runner-2', 8)],
    tokens: [
        { id: 'scene-runner-1', name: 'Coureur', x: 710, y: 380, size: 50, color: '#D9534F', marker: 7 },
        { id: 'scene-runner-2', name: 'Coureur', x: 920, y: 540, size: 50, color: '#D9534F', marker: 8 },
    ],
});
assert.deepEqual(Array.from(manager.tokens, t => t.id).sort(), ['scene-runner-1', 'scene-runner-2']);
assert.equal(elements.get('scene-runner-1').style.left, '710px');
assert.equal(elements.get('scene-runner-2').style.top, '540px');
assert.ok(!emitted.slice(beforeScene).some(([event]) => ['add_token', 'remove_token'].includes(event)),
    'Le chargement ne doit ni recréer les anciens adversaires, ni réémettre les pions reçus');

// Compatibilité avec un ancien serveur ne fournissant pas encore les UUID.
manager.clearAllTokens(false);
connector.processParticipants([runner(undefined, 4), runner(undefined, 5), runner(undefined, 6)]);
assert.equal(manager.tokens.length, 3);
const legacyIds = new Map(connector.participantsData.map(p => [p.token_number, p.id]));
connector.processParticipants([runner(undefined, 6), runner(undefined, 4)]);
assert.equal(manager.tokens.length, 2);
for (const participant of connector.participantsData) {
    assert.equal(participant.id, legacyIds.get(participant.token_number));
}

manager.clearAllTokens(false);
connector.processParticipants([runner(undefined, undefined), runner(undefined, undefined)]);
assert.equal(manager.tokens.length, 2);
console.log('Identité, placement et suppression des PNJ génériques : OK.');
