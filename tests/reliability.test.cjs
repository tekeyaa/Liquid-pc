// node --test tests/reliability.test.cjs — без Electron, установщика и внешней сети.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const source = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8').replaceAll('\r\n', '\n');
function load(names, mocks = {}, prefix = '') {
  const functions = names.map(name => {
    const match = source.match(new RegExp('^(?:async )?function ' + name + '\\([^\\n]*?\\{[\\s\\S]*?^}', 'm'));
    assert.ok(match, name);
    return match[0];
  });
  return Function(...Object.keys(mocks), [prefix, ...functions, 'return {' + names.join(',') + '}'].join('\n'))(...Object.values(mocks));
}
test('Порядок выпусков', () => {
  const { newer } = load(['newer']);
  const versions = ['1.38.0-beta.2', '1.38.0-beta.10', '1.38.0', '1.38.1-beta'];
  for (const [i, a] of versions.entries()) for (const [j, b] of versions.entries()) assert.equal(newer(a, b), i > j);
});
test('Одновременные проверки запускают одну установку', async () => {
  let starts = 0;
  const { checkUpdates } = load(['checkUpdates', 'runUpdateCheck', 'newer'], {
    app: { getVersion: () => '1.0.0', isPackaged: true }, process: { platform: 'win32' },
    loadSettings: () => ({}), saveSettings() {}, upd: {}, installerBusy: () => null,
    RELEASES: '', fetchJson: async () => ({ tag_name: 'v1.1.0', assets: [{ name: 'Liquid-Setup.exe' }] }),
    failedRecently: () => false, releaseNotes() {}, backgroundUpdate: async () => { starts++; },
  }, 'let checkingUpdate = null;');
  await Promise.all([checkUpdates(), checkUpdates(true)]);
  assert.equal(starts, 1);
  await checkUpdates();
  assert.equal(starts, 2);
});
test('Повреждённый кэш заменяется только после сверки SHA-256', async () => {
  let cached = Buffer.from('bad'), body = 'err', downloads = 0;
  const hash = crypto.createHash('sha256').update('abc').digest('hex');
  const { downloadVerified } = load(['downloadVerified'], {
    crypto, path, Buffer, app: { getPath: () => '.' }, upd: {}, sendUpd() {},
    fs: { mkdirSync() {}, readdirSync: () => [], promises: {
      readFile: async () => cached, writeFile: async (_, data) => { cached = data; },
    } },
    net: { fetch: async url => url === 'sum' ? new Response(hash) : (downloads++, new Response(body)) },
  });
  const download = () => downloadVerified('1', { size: 3, browser_download_url: 'exe' }, { browser_download_url: 'sum' });
  await assert.rejects(download, /сумма/);
  assert.equal(String(cached), 'bad');
  body = 'abc';
  await download();
  await download();
  assert.equal(String(cached), 'abc');
  assert.equal(downloads, 2);
});
test('Подписка сохраняет новые настройки и учитывает удаление', async () => {
  const vpn = require('../main/vpnlist');
  const url = 'https://example.org/sub', id = vpn.keyId(url);
  const state = { vpnServers: [], vpnSubs: [{ id }], theme: 'old' };
  const { vpnAdd } = load(['vpnAdd', 'fetchSub'], {
    ...vpn, enc: k => k, parseKey: async () => ({ name: 'test' }), endpoint: () => ({}),
    fetchText() {}, proxyRules: 'test', directFetch: async () => new Response('<html>offline</html>'),
    viaVpnFetch: async () => { state.theme = 'new'; return new Response('socks://example.org:8080\nsocks://example.org:8080'); },
    loadSettings: () => structuredClone(state), saveSettings: s => Object.assign(state, s),
    servers: s => s.vpnServers, diag: { log() {} },
  });
  await vpnAdd(url, id);
  assert.equal(state.theme, 'new');
  assert.equal(state.vpnSubs[0].n, 1);
  assert.equal(state.vpnServers.length, 1);
  state.vpnSubs = []; state.vpnServers = [];
  await vpnAdd(url, id);
  assert.equal(state.vpnSubs.length, 0);
  assert.equal(state.vpnServers.length, 0);
});
