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

test('YouTube: смена маршрута повторяет только неудачные загрузки', async () => {
  const script = fs.readFileSync(path.join(__dirname, '../renderer/features3.js'), 'utf8');
  const handlers = {}, calls = [], timers = [];
  const wv = {
    isConnected: true, addEventListener(name, fn) { handlers[name] = fn; },
    loadURL(url) { calls.push(url); }, reload() { throw Error('Нельзя обновлять прежнюю страницу'); },
  };
  const tab = { wv, loading: true, url: 'file:///newtab.html' };
  const window = {};
  let recover, enabled = true;
  const context = {
    window, tabs: [tab], active: null, ERRPAGE: 'file:///error.html',
    L: { onYoutubeRoute(fn) { recover = fn; }, diag: { log() {} } },
    lsGet: () => enabled, quiet() {}, hostOf: url => new URL(url).hostname,
    setTimeout(fn) { timers.push(fn); return timers.length; }, clearTimeout() {},
  };
  const body = script.slice(script.indexOf('const STALL_MS'), script.indexOf('window.features3Init'));
  require('node:vm').runInNewContext(body, context);
  window.onWebviewCreated(tab, wv);
  const target = 'https://www.youtube.com/watch?v=test';
  const start = url => handlers['did-start-navigation']({ isMainFrame: true, url });
  const fail = () => handlers['did-fail-load']({ isMainFrame: true, validatedURL: target, errorCode: -2 });
  start(target);
  await timers.at(-1)();
  assert.deepEqual(calls, [target]);
  start(target); fail(); start(context.ERRPAGE + '#error');
  recover(); recover();
  assert.deepEqual(calls, [target, target]);
  start(target); fail(); start('https://example.org/'); recover();
  start(target); fail(); tab.playing = true; recover(); tab.playing = false;
  start(target); fail(); enabled = false; recover(); enabled = true;
  start(target); tab.url = target; handlers['did-finish-load'](); recover();
  assert.equal(calls.length, 2);
});

test('Liquid Player: лимит 60 относится к сумме исходных и промежуточных кадров', () => {
  const src = fs.readFileSync(path.join(__dirname, '../webview-preload.js'), 'utf8');
  const FrameGen = require('node:vm').runInNewContext(src.slice(src.indexOf('const FG_LIMIT ='), src.indexOf('// Следит, успевает ли видеокарта')) + '\nFrameGen');
  for (const hz of [48, 60, 75, 120, 144, 165, 240]) {
    let count = 0;
    const fg = Object.assign(Object.create(FrameGen.prototype), {
      n: 2, slots: [{}, {}], sB: 1, flS: {}, p: {}, flowOk: true, rate: 1, lagS: 0,
      ofs: 0, e: { run() { count++; } },
    });
    for (let i = 0; i < hz * 10; i++) {
      const t = i * 1000 / hz;
      fg.sa = Math.floor(t * 0.025) / 25; fg.sb = fg.sa + 0.04;
      fg.fresh = true;
      fg.present(t + 2, false, t);
      fg.present(t + 3, false, t);
    }
    assert.equal(count, Math.min(60, hz) * 10, hz + ' Гц');
    const before = count;
    fg.fresh = true;
    fg.present(30000, false);
    fg.fresh = true;
    fg.present(30001, false);
    assert.equal(count, before + 1, 'без серии кадров после долгой паузы');
  }
});

test('Anime4K: 2K, 4K, вертикальное видео и исходники выше лимита', () => {
  const script = fs.readFileSync(path.join(__dirname, '../webview-preload.js'), 'utf8');
  const target = Function(script.match(/function srTarget\([\s\S]*?\n\}/)[0] + '; return srTarget;')();
  assert.deepEqual(target(1920, 1080, 'off'), [1920, 1080]);
  assert.deepEqual(target(1920, 1080, 'mid'), [2560, 1440]);
  assert.deepEqual(target(1920, 1080, 'max'), [3840, 2160]);
  assert.deepEqual(target(1080, 1920, 'max'), [2160, 3840]);
  assert.deepEqual(target(1440, 1080, 'mid'), [1920, 1440]);
  assert.deepEqual(target(3840, 2160, 'mid'), [3840, 2160]);
});
