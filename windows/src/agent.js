// Канал «ядро → ПК». Программа сама держит долгий запрос к ядру (/api/agent/poll):
// когда Пульс просит открыть приложение или нажать медиаклавишу, задача приходит сюда,
// программа выполняет её и возвращает результат. Входящих подключений к ПК нет.

'use strict';

const { app } = require('electron');
const api = require('./api');
const config = require('./config');
const pcapps = require('./pcapps');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createAgent({ canRun, onAction }) {
  let stopped = false;
  let catalogDirty = true;
  let abort = null;
  let status = 'off'; // off | waiting | online | unsupported

  async function sendCatalog() {
    await api.agent.catalog({
      agent: { name: 'Пульс для Windows', version: app.getVersion() },
      ...pcapps.catalog(),
    });
    catalogDirty = false;
  }

  async function run(task) {
    const args = task.args || {};
    try {
      let result;
      if (task.action === 'pc.open') result = await pcapps.open(args, { fromPuls: true });
      else if (task.action === 'pc.search') result = pcapps.search(args, { fromPuls: true });
      else if (task.action === 'pc.media') result = pcapps.media(args.key, args.times);
      else if (task.action === 'pc.catalog') result = pcapps.catalog();
      else throw new Error(`Программа на ПК не умеет «${task.action}»`);
      onAction(`Пульс: ${typeof result === 'string' ? result : 'готово'}`);
      return { id: task.id, ok: true, result };
    } catch (err) {
      onAction(`Пульс не смог: ${err.message}`);
      return { id: task.id, ok: false, error: err.message };
    }
  }

  async function loop() {
    while (!stopped) {
      if (!config.get('agentEnabled') || !canRun()) {
        status = 'off';
        await sleep(4000);
        continue;
      }
      try {
        if (catalogDirty) await sendCatalog();
        status = 'online';
        abort = new AbortController();
        const reply = await api.agent.poll(abort.signal);
        abort = null;
        for (const task of (reply && reply.tasks) || []) {
          const res = await run(task);
          await api.agent.result(res).catch(() => {});
        }
      } catch (err) {
        abort = null;
        if (err.code === 'NOT_SUPPORTED') {
          status = 'unsupported';
          catalogDirty = true;
          await sleep(10 * 60 * 1000);
        } else if (err.code === 'LIMIT') {
          await sleep((err.retryAfter || 60) * 1000);
        } else {
          status = 'waiting';
          catalogDirty = true;
          await sleep(err.code === 'TOKEN' || err.code === 'ACCESS' ? 60000 : 15000);
        }
      }
    }
  }

  loop();
  return {
    catalogChanged() {
      catalogDirty = true;
      if (abort) abort.abort();
    },
    status: () => status,
    stop() {
      stopped = true;
      if (abort) abort.abort();
    },
  };
}

module.exports = { createAgent };
