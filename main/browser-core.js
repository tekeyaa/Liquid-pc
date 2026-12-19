const fs = require('node:fs');
const path = require('node:path');
let compiled;
function instantiate() {
  try {
    if (!compiled) {
      const data = fs.readFileSync(path.join(__dirname, 'browser.wasm.b64'), 'ascii');
      compiled = new WebAssembly.Module(Buffer.from(data, 'base64'));
    }
    return new WebAssembly.Instance(compiled).exports;
  } catch (error) {
    console.warn('Liquid Rust fallback:', error.message);
    return null;
  }
}
const core = instantiate();
function sleepSetting(memory, input) {
  const value = Number(input);
  if (core) return core.sleep_setting(+memory, value);
  return (memory ? [1024, 1536, 2048, 3072] : [5, 10, 20, 60]).includes(value) ? value : 0;
}
function suggestions(engine = instantiate()) {
  const entries = new Map(), keys = [];
  let epoch = 0;
  engine?.reset_cache();
  function touch(key, entry) {
    if (engine) engine.touch(entry.slot);
    else { entries.delete(key); entries.set(key, entry); }
  }
  return {
    get epoch() { return epoch; },
    get size() { return entries.size; },
    get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      touch(key, entry);
      return entry.value;
    },
    set(key, value, started) {
      if (started !== epoch) return;
      const entry = entries.get(key);
      if (entry) { entry.value = value; touch(key, entry); return; }
      const slot = engine?.touch(-1);
      if (engine) {
        if (keys[slot] !== undefined) entries.delete(keys[slot]);
        keys[slot] = key;
      } else if (entries.size >= 300) entries.delete(entries.keys().next().value);
      entries.set(key, { slot, value });
    },
    clear() {
      epoch++;
      entries.clear();
      keys.length = 0;
      engine?.reset_cache();
    },
  };
}
module.exports = { core, sleepSetting, suggestions };
