// Экран «Устройства»: техника дома (её ищет и ею управляет NAS) и приложения на этом ПК.
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const btn = (text, onclick, title) => {
    const b = el('button', '', text);
    b.type = 'button';
    if (title) b.title = title;
    b.onclick = onclick;
    return b;
  };

  const BRANDS = [
    { id: '', name: 'Любая' },
    { id: 'samsung', name: 'Samsung' },
    { id: 'lg', name: 'LG' },
    { id: 'sony', name: 'Sony' },
    { id: 'philips', name: 'Philips' },
    { id: 'xiaomi', name: 'Xiaomi' },
    { id: 'tcl', name: 'TCL' },
    { id: 'hisense', name: 'Hisense' },
    { id: 'yandex', name: 'Яндекс' },
  ];
  const TYPES = { tv: '📺 Телевизор', speaker: '🔈 Колонка', cast: '📡 Приставка', printer: '🖨 Принтер', router: '📶 Роутер', other: '🔌 Устройство' };
  let brand = '';
  let found = [];
  let saved = [];

  // ---------- открыть / закрыть ----------

  function open() {
    $('settings').classList.add('hidden');
    $('devices').classList.remove('hidden');
    showTab(document.querySelector('.tab.active').id === 'tabPc' ? 'pc' : 'home');
  }
  function close() {
    $('devices').classList.add('hidden');
  }
  $('btnDevices').onclick = () => ($('devices').classList.contains('hidden') ? open() : close());
  $('btnDevicesClose').onclick = close;
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('devices').classList.contains('hidden')) {
      e.stopImmediatePropagation();
      close();
    }
  }, true);

  function showTab(which) {
    $('tabHome').classList.toggle('active', which === 'home');
    $('tabPc').classList.toggle('active', which === 'pc');
    $('paneHome').classList.toggle('hidden', which !== 'home');
    $('panePc').classList.toggle('hidden', which !== 'pc');
    if (which === 'home') loadHome();
    else loadPc();
  }
  $('tabHome').onclick = () => showTab('home');
  $('tabPc').onclick = () => showTab('pc');

  // ---------- техника дома ----------

  function notice(text) {
    const n = $('homeNotice');
    n.textContent = text || '';
    n.classList.toggle('hidden', !text);
  }

  function explain(res) {
    if (res.code === 'NOT_SUPPORTED') return 'Ядро Пульса на NAS ещё не умеет работать с техникой. Обновите puls-core до версии 0.10 или новее (Container Manager → проект → Собрать).';
    return res.error;
  }

  async function loadHome() {
    const res = await puls.devices.list();
    if (!res.ok) {
      notice(explain(res));
      saved = [];
    } else {
      notice('');
      saved = res.data.devices || [];
      if (res.data.found && !found.length) found = res.data.found;
    }
    renderBrands();
    renderSaved();
    renderFound();
  }

  function renderBrands() {
    const box = $('brands');
    box.innerHTML = '';
    for (const b of BRANDS) {
      const c = btn(b.name, () => {
        brand = b.id;
        renderBrands();
        renderFound();
      });
      c.className = 'chip' + (brand === b.id ? ' active' : '');
      box.appendChild(c);
    }
  }

  function describe(d) {
    return [TYPES[d.type] || TYPES.other, d.brand, d.model, d.ip].filter(Boolean).join(' · ');
  }

  async function command(d, cmd, value, out) {
    out.textContent = '…';
    out.className = 'muted';
    const res = await puls.devices.command(d.id, cmd, value);
    if (res.ok && res.data && res.data.ok !== false) {
      out.textContent = typeof res.data.result === 'string' ? res.data.result : 'Готово';
      out.className = 'ok-text';
    } else {
      out.textContent = res.ok ? res.data.error || 'Не получилось' : explain(res);
      out.className = 'err-text';
    }
    return res;
  }

  function renderSaved() {
    const box = $('savedList');
    box.innerHTML = '';
    if (!saved.length) return;
    box.appendChild(el('b', '', 'Ваша техника'));
    for (const d of saved) {
      const card = el('div', 'card');
      const title = el('div', 'title');
      title.appendChild(el('b', '', d.name || d.model || d.ip));
      title.appendChild(el('span', 'meta', d.online === false ? 'не в сети' : d.paired === false ? 'нужно сопряжение' : ''));
      card.appendChild(title);
      card.appendChild(el('div', 'meta', describe(d)));
      const out = el('div', 'muted');
      const row = el('div', 'btn-row');
      const c = (label, cmd, value, tip) => row.appendChild(btn(label, () => command(d, cmd, value, out), tip));
      c('⏻', 'power_off', undefined, 'Выключить');
      c('Вкл', 'power_on', undefined, 'Включить (по сети)');
      c('🔉', 'volume_down', undefined, 'Тише');
      c('🔊', 'volume_up', undefined, 'Громче');
      c('🔇', 'mute', undefined, 'Звук вкл/выкл');
      if (d.type === 'tv' || !d.type) {
        c('К−', 'channel_down', undefined, 'Канал назад');
        c('К+', 'channel_up', undefined, 'Канал вперёд');
      }
      card.appendChild(row);

      const apps = el('div', 'apps');
      const row2 = el('div', 'btn-row');
      row2.appendChild(btn('Приложения ТВ', async () => {
        const res = await command(d, 'apps', undefined, out);
        apps.innerHTML = '';
        const list = res.ok && res.data && Array.isArray(res.data.result) ? res.data.result : [];
        if (list.length) out.textContent = 'Нажмите, чтобы запустить на телевизоре:';
        for (const a of list.slice(0, 60)) {
          apps.appendChild(btn(a.name || a.id, () => command(d, 'app', a.id, out)));
        }
      }));
      row2.appendChild(btn('Сопрячь', () => pair(d, card, out)));
      row2.appendChild(btn('Удалить', async () => {
        if (!confirm(`Убрать «${d.name || d.ip}» из списка?`)) return;
        const res = await puls.devices.remove(d.id);
        if (!res.ok || (res.data && res.data.ok === false)) out.textContent = res.ok ? res.data.error : explain(res);
        loadHome();
      }));
      card.appendChild(row2);
      card.appendChild(apps);
      card.appendChild(out);
      box.appendChild(card);
    }
  }

  function renderFound() {
    const box = $('foundList');
    box.innerHTML = '';
    const list = found.filter((d) => !brand || String(d.brand || '').toLowerCase().includes(brand));
    if (found.length && !list.length) {
      box.appendChild(el('div', 'muted', 'Этой марки не нашлось. Выберите «Любая», чтобы увидеть всё найденное.'));
    }
    // сначала телевизоры и то, чем Пульс умеет управлять
    list.sort((a, b) => (b.type === 'tv') - (a.type === 'tv') || Boolean(b.driver) - Boolean(a.driver));
    for (const d of list) {
      const card = el('div', 'card');
      const title = el('div', 'title');
      title.appendChild(el('b', '', d.name || d.model || d.ip));
      title.appendChild(el('span', 'meta', d.saved ? 'добавлено' : d.driver ? 'можно управлять' : 'только видно в сети'));
      card.appendChild(title);
      card.appendChild(el('div', 'meta', describe(d)));
      const out = el('div', 'muted');
      if (!d.saved) {
        const row = el('div', 'btn-row');
        const name = el('input');
        name.type = 'text';
        name.value = d.name || '';
        name.placeholder = 'Название, например «Телевизор в зале»';
        name.style.flex = '1';
        row.appendChild(name);
        row.appendChild(btn('Добавить', async () => {
          out.textContent = 'Добавляю…';
          const res = await puls.devices.save(d.id, { name: name.value.trim() || undefined });
          if (!res.ok || (res.data && res.data.ok === false)) {
            out.textContent = res.ok ? res.data.error || 'Не получилось' : explain(res);
            out.className = 'err-text';
            return;
          }
          d.saved = true;
          if (d.driver && d.driver !== 'wol' && d.driver !== 'dlna') await pair(d, card, out);
          else out.textContent = 'Добавлено.';
          loadHome();
        }));
        card.appendChild(row);
      }
      card.appendChild(out);
      box.appendChild(card);
    }
  }

  // Сопряжение: телевизор показывает запрос «Разрешить» или код на экране.
  async function pair(d, card, out, pin) {
    out.className = 'muted';
    out.textContent = pin ? 'Проверяю код…' : 'Посмотрите на экран телевизора и нажмите «Разрешить» пультом. Жду до 30 секунд…';
    const res = await puls.devices.pair(d.id, pin ? { pin } : {});
    const data = res.ok ? res.data || {} : {};
    if (res.ok && data.ok !== false && !data.needPin) {
      out.textContent = '✅ ' + (data.message || 'Подключено. Попробуйте кнопки громкости.');
      out.className = 'ok-text';
      return;
    }
    if (data.needPin) {
      out.textContent = data.message || 'Введите код с экрана телевизора:';
      const row = el('div', 'btn-row');
      const input = el('input');
      input.type = 'text';
      input.placeholder = 'Код с экрана';
      input.style.flex = '1';
      row.appendChild(input);
      row.appendChild(btn('Подтвердить', () => {
        row.remove();
        pair(d, card, out, input.value.trim());
      }));
      card.insertBefore(row, out);
      input.focus();
      return;
    }
    out.textContent = '❌ ' + (res.ok ? data.message || data.error || 'Не получилось' : explain(res));
    out.className = 'err-text';
  }

  $('btnScan').onclick = async () => {
    const b = $('btnScan');
    b.disabled = true;
    $('scanInfo').textContent = 'Ищу… это займёт до 15 секунд.';
    const res = await puls.devices.scan();
    b.disabled = false;
    if (!res.ok) {
      $('scanInfo').textContent = explain(res);
      return;
    }
    found = res.data.found || [];
    $('scanInfo').textContent = found.length ? `Найдено: ${found.length}.` : 'Ничего не нашлось. Включите технику и проверьте, что она в той же сети, что и NAS.';
    renderFound();
  };

  $('btnManual').onclick = async () => {
    const ip = $('manualIp').value.trim();
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
      $('scanInfo').textContent = 'Адрес выглядит так: 192.168.1.50';
      return;
    }
    $('scanInfo').textContent = 'Проверяю адрес…';
    const res = await puls.devices.save(ip, { ip, brand: brand || undefined });
    $('scanInfo').textContent = !res.ok ? explain(res) : res.data && res.data.ok === false ? res.data.error || 'Не получилось' : 'Добавлено. Нажмите «Сопрячь» у устройства выше и подтвердите на экране телевизора.';
    loadHome();
  };

  // ---------- приложения на ПК ----------

  let pcExe = '';

  async function loadMedia(list) {
    const items = list || (await puls.media.list());
    const box = $('mediaList');
    box.innerHTML = '';
    const sel = $('mediaSearchSvc');
    const keep = sel.value;
    sel.innerHTML = '';
    for (const m of items) {
      const row = el('div', 'media-row');
      const left = el('div');
      left.appendChild(el('div', '', m.name));
      const st = m.drm
        ? '🔒 Фильмы открываются в браузере: войдите там один раз'
        : m.signedIn === true
          ? '✅ Вход выполнен'
          : m.signedIn === false
            ? '⚪ Вход не выполнен'
            : '';
      left.appendChild(el('div', 'st', st));
      row.appendChild(left);
      if (!m.drm) {
        const where = el('select');
        for (const [v, t] of [['player', 'Плеер Пульса'], ['browser', 'Браузер']]) {
          const o = el('option', '', t);
          o.value = v;
          where.appendChild(o);
        }
        where.value = m.where;
        where.title = 'Где открывать';
        where.onchange = async () => loadMedia(await puls.media.where(m.id, where.value));
        row.appendChild(where);
      } else row.appendChild(el('span'));
      if (m.canLogin) {
        row.appendChild(btn(m.signedIn ? 'Открыть' : 'Войти', async () => {
          if (m.signedIn) await puls.pc.open({ app: m.id });
          else {
            const r = await puls.media.login(m.id);
            $('mediaInfo').textContent = r.ok ? r.data : r.error;
            // после входа обновим статус
            setTimeout(() => loadMedia(), 20000);
          }
        }));
        row.appendChild(m.signedIn ? btn('Выйти', async () => {
          if (!confirm(`Выйти из «${m.name}» в программе?`)) return;
          await puls.media.logout(m.id);
          loadMedia();
        }) : el('span'));
      } else {
        row.appendChild(btn('Открыть', () => puls.pc.open({ app: m.id })));
        row.appendChild(el('span'));
      }
      box.appendChild(row);
      if (m.canSearch) {
        const o = el('option', '', m.name);
        o.value = m.id;
        sel.appendChild(o);
      }
    }
    if (keep) sel.value = keep;
  }

  $('mediaSearchGo').onclick = async () => {
    const q = $('mediaSearchQ').value.trim();
    if (!q) return;
    const r = await puls.media.search($('mediaSearchSvc').value, q);
    $('mediaInfo').textContent = r.ok ? r.data : r.error;
  };
  $('mediaSearchQ').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('mediaSearchGo').click();
  });

  async function loadPc(view) {
    loadMedia();
    const v = view || (await puls.pc.view());
    const sel = $('pcBrowser');
    sel.innerHTML = '';
    for (const b of v.browsers) {
      const o = el('option', '', b.name);
      o.value = b.id;
      sel.appendChild(o);
    }
    sel.value = v.browser || 'default';
    $('pcAgent').checked = v.agentEnabled;
    $('pcAnyUrl').checked = v.anyUrl;
    $('pcDesktop').checked = v.preferDesktop !== false;
    const st = {
      online: '🟢 Пульс на связи с этим компьютером.',
      waiting: '🟡 Жду связи с Пульсом…',
      unsupported: '⚪ Ядро на NAS пока не умеет управлять ПК. Обновите puls-core до 0.10 или новее.',
      off: '⚪ Выключено или нет связи с Пульсом.',
    };
    $('agentStatus').textContent = st[v.agentStatus] || '';

    const box = $('pcApps');
    box.innerHTML = '';
    for (const a of v.apps) {
      const row = el('div', 'app-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = a.enabled;
      cb.title = 'Пульс может открывать по просьбе';
      cb.onchange = () => puls.pc.enable(a.id, cb.checked);
      row.appendChild(cb);
      row.appendChild(el('span', '', a.name));
      row.appendChild(btn('▶', () => puls.pc.open({ app: a.id }), 'Открыть'));
      if (a.custom) row.appendChild(btn('✕', async () => loadPc(await puls.pc.remove(a.id)), 'Удалить'));
      box.appendChild(row);
    }
  }

  $('pcBrowser').onchange = () => puls.pc.settings({ pcBrowser: $('pcBrowser').value });
  $('pcAgent').onchange = () => puls.pc.settings({ agentEnabled: $('pcAgent').checked });
  $('pcAnyUrl').onchange = () => puls.pc.settings({ pcAllowAnyUrl: $('pcAnyUrl').checked });
  $('pcDesktop').onchange = () => puls.pc.settings({ pcPreferDesktop: $('pcDesktop').checked });
  for (const b of document.querySelectorAll('.media button')) b.onclick = () => puls.pc.media(b.dataset.key);

  $('pcPickExe').onclick = async () => {
    pcExe = await puls.pc.pickExe();
    $('pcNewExe').textContent = pcExe ? pcExe.split('\\').pop() : '';
    if (pcExe && !$('pcNewName').value) $('pcNewName').value = pcExe.split('\\').pop().replace(/\.(exe|lnk)$/i, '');
  };
  $('pcAdd').onclick = async () => {
    const res = await puls.pc.add({ name: $('pcNewName').value, url: $('pcNewUrl').value.trim(), exe: pcExe });
    $('pcAddInfo').textContent = res.ok ? 'Добавлено и включено для Пульса.' : res.error;
    if (res.ok) {
      $('pcNewName').value = '';
      $('pcNewUrl').value = '';
      $('pcNewExe').textContent = '';
      pcExe = '';
      loadPc(res.view);
    }
  };
})();
