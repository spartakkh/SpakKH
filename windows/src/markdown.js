// Маленький и безопасный разбор Markdown для ответов Пульса:
// сначала экранируем весь HTML, потом размечаем код, жирный, курсив, ссылки, списки, заголовки.
'use strict';

(function () {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (m, c) => {
      codes.push(c);
      return `\u0000${codes.length - 1}\u0000`;
    });
    s = s
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank">$2</a>');
    return s.replace(/\u0000(\d+)\u0000/g, (m, i) => `<code>${codes[Number(i)]}</code>`);
  }

  function render(src) {
    const text = esc(String(src || ''));
    const parts = text.split(/```[^\n]*\n?/);
    let html = '';
    parts.forEach((part, i) => {
      if (i % 2 === 1) {
        html += `<pre><code>${part.replace(/\n$/, '')}</code></pre>`;
        return;
      }
      const lines = part.split('\n');
      let list = null;
      let para = [];
      const flushPara = () => {
        if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`;
        para = [];
      };
      const flushList = () => {
        if (list) html += `</${list}>`;
        list = null;
      };
      for (const line of lines) {
        const ul = line.match(/^\s*[-*•]\s+(.*)$/);
        const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
        const h = line.match(/^(#{1,3})\s+(.*)$/);
        if (ul || ol) {
          flushPara();
          const kind = ul ? 'ul' : 'ol';
          if (list !== kind) {
            flushList();
            html += `<${kind}>`;
            list = kind;
          }
          html += `<li>${inline((ul || ol)[1])}</li>`;
        } else if (h) {
          flushPara();
          flushList();
          html += `<h3>${inline(h[2])}</h3>`;
        } else if (!line.trim()) {
          flushPara();
          flushList();
        } else {
          flushList();
          para.push(line);
        }
      }
      flushPara();
      flushList();
    });
    return html;
  }

  // Текст для озвучки: без разметки и без блоков кода.
  function plain(src) {
    return String(src || '')
      .replace(/```[\s\S]*?```/g, ' (код в чате) ')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/https?:\/\/\S+/g, 'ссылка')
      .replace(/[*#_>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  window.md = { render, plain };
})();
