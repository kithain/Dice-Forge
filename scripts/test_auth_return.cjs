const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const origin = 'https://kithain.github.io';
const source = fs.readFileSync(path.join(__dirname, '../js/auth-common.js'), 'utf8')
  .replace(/^import .*;\r?\n/gm, '').replace(/export /g, '');
const context = { URL, window: { location: { origin, href: origin + '/Dice-Forge/login.html' } } };
vm.createContext(context);
vm.runInContext(source, context);
for (const candidate of [origin + '//evil.example/fake-login', origin + '/\\evil.example/login']) {
  const result = context.safeReturnUrl(candidate);
  assert.equal(new URL(result, context.window.location.href).origin, origin);
}
assert.equal(context.safeReturnUrl('https://evil.example/login'), 'index.html');
assert.equal(context.safeReturnUrl('//evil.example/login'), 'index.html');
assert.equal(context.safeReturnUrl('javascript:alert(1)'), 'index.html');
assert.equal(context.safeReturnUrl('pj.html?room=TEST#sheet'), origin + '/Dice-Forge/pj.html?room=TEST#sheet');
assert.equal(context.safeReturnUrl(null), 'index.html');
console.log('PASS authentication return URLs remain on the validated origin');
