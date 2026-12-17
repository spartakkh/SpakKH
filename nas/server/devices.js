'use strict';
// Техника в домашней сети: обёртка над утилитой puls-devices (вся логика там).
const { execFile } = require('node:child_process');

function createDevices({ bin = process.env.PULS_DEVICES_BIN || 'puls-devices' } = {}) {
  function run(args, timeoutMs = 90000) {
    return new Promise((resolve) => {
      execFile(bin, ['--json', ...args], { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        let data = null;
        try {
          data = JSON.parse(String(stdout).trim().split('\n').pop());
        } catch {
          data = null;
        }
        if (err && !data) {
          const msg = (String(stderr).trim().split('\n').pop() || err.message).replace(/^puls-devices:\s*/, '');
          return resolve({ ok: false, error: err.killed ? 'устройство не ответило вовремя' : msg });
        }
        resolve(data || { ok: false, error: 'пустой ответ' });
      });
    });
  }
  const ID = /^[A-Za-z0-9_.:-]{1,64}$/;
  return {
    async list() {
      const [saved, found] = await Promise.all([run(['list']), run(['found'])]);
      return { devices: saved.devices || [], found: found.found || [], scanned_at: found.scanned_at || null };
    },
    scan: () => run(['scan', '--timeout', '6'], 60000),
    save(id, { name, room, brand } = {}) {
      if (!ID.test(id)) return Promise.resolve({ ok: false, error: 'неверный ID' });
      const args = ['save', id];
      if (typeof name === 'string' && name.trim()) args.push('--name', name.trim().slice(0, 60));
      if (typeof room === 'string' && room.trim()) args.push('--room', room.trim().slice(0, 40));
      if (typeof brand === 'string' && /^[A-Za-z0-9 -]{1,20}$/.test(brand.trim())) args.push('--brand', brand.trim());
      return run(args);
    },
    remove: (id) => (ID.test(id) ? run(['remove', id]) : Promise.resolve({ ok: false, error: 'неверный ID' })),
    pair: (id) => (ID.test(id) ? run(['pair', id], 90000) : Promise.resolve({ ok: false, error: 'неверный ID' })),
    command(id, command, value) {
      if (!ID.test(id)) return Promise.resolve({ ok: false, error: 'неверный ID' });
      if (!/^[a-z_]{2,20}$/.test(String(command || ''))) return Promise.resolve({ ok: false, error: 'неверная команда' });
      const args = ['cmd', id, command];
      if (value !== undefined && value !== null && String(value) !== '') args.push(String(value).slice(0, 200));
      return run(args, 60000);
    },
  };
}

module.exports = { createDevices };
