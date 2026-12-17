# Пульс: ядро на NAS (Claude Code + сервер сообщений)
# Базовый образ можно брать с зеркала, если Docker Hub медленный или недоступен:
# в .env задайте BASE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim
ARG BASE_IMAGE=node:22-bookworm-slim

# --- Сборка LibreDWG (чтение и запись DWG). Если не соберётся, Пульс всё равно
# --- соберётся, просто без DWG: работа с DXF останется.
FROM ${BASE_IMAGE} AS libredwg
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl xz-utils build-essential pkg-config python3 texinfo \
 && rm -rf /var/lib/apt/lists/*
# Пробуем несколько версий по очереди. Журнал сборки остаётся в образе:
# /opt/libredwg/build.log, его можно попросить Пульса прочитать.
RUN mkdir -p /opt/libredwg/bin; cd /tmp; ok=""; \
    for v in 0.15 0.13.3; do \
      echo "=== LibreDWG $v ===" >> /opt/libredwg/build.log; \
      rm -rf src && mkdir src && cd src && \
      curl -fsSL --retry 3 -o l.tar.xz \
        "https://github.com/LibreDWG/libredwg/releases/download/$v/libredwg-$v.tar.xz" \
        >> /opt/libredwg/build.log 2>&1 && \
      tar xf l.tar.xz >> /opt/libredwg/build.log 2>&1 && cd libredwg-$v && \
      ./configure --prefix=/opt/libredwg --disable-shared --disable-bindings \
        --disable-docs --disable-werror >> /opt/libredwg/build.log 2>&1 && \
      make -j2 >> /opt/libredwg/build.log 2>&1 && \
      make install >> /opt/libredwg/build.log 2>&1 && ok=$v; \
      cd /tmp; [ -n "$ok" ] && break; \
    done; \
    if [ -n "$ok" ]; then echo "LibreDWG $ok собран"; \
    else echo "LibreDWG не собрался, DWG будет недоступен:"; tail -40 /opt/libredwg/build.log; fi

FROM ${BASE_IMAGE}

# Инструменты, которые пригодятся Пульсу для работы: git, python, curl, поиск по файлам.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates git curl wget jq ripgrep python3 python3-pip python3-venv \
      openssh-client procps less nano unzip tzdata \
 && rm -rf /var/lib/apt/lists/*

# PDF, распознавание сканов (рус/англ) и LibreOffice без интерфейса для документов Office.
# Если что-то не поставится, сборка не падает: Пульс просто будет без этих инструментов.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      poppler-utils tesseract-ocr tesseract-ocr-rus tesseract-ocr-eng \
      libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui \
      fonts-dejavu fonts-liberation2 fonts-crosextra-carlito fonts-crosextra-caladea \
 ; rm -rf /var/lib/apt/lists/*

# Чертежи: ezdxf (DXF: чтение, правка, создание) и matplotlib (картинки и PDF из чертежей).
RUN python3 -m venv /opt/pyenv \
 && /opt/pyenv/bin/pip install --no-cache-dir ezdxf matplotlib telethon \
      python-docx openpyxl python-pptx \
 || echo "Не удалось поставить библиотеки Python (ezdxf, telethon)"
RUN /opt/pyenv/bin/pip install --no-cache-dir pypdf pymupdf pytesseract pandas xlrd odfpy pillow \
 || echo "Не удалось поставить библиотеки для PDF и таблиц"
# Голос: edge-tts (озвучка) и faster-whisper (распознавание прямо на NAS, без интернета).
RUN /opt/pyenv/bin/pip install --no-cache-dir edge-tts \
 || echo "Не удалось поставить edge-tts"
# Техника: поиск по mDNS, Samsung (Tizen) и LG (webOS).
RUN for p in zeroconf samsungtvws pywebostv; do \
      /opt/pyenv/bin/pip install --no-cache-dir "$p" || echo "Не удалось поставить $p"; \
    done
RUN /opt/pyenv/bin/pip install --no-cache-dir faster-whisper \
 || echo "Не удалось поставить faster-whisper (останется распознавание через Groq/OpenAI)"
ENV PATH=/opt/pyenv/bin:/opt/libredwg/bin:$PATH
COPY --from=libredwg /opt/libredwg /opt/libredwg
# Ссылки в /usr/local/bin: команды DWG видны из любой оболочки, даже если PATH сброшен.
RUN for f in /opt/libredwg/bin/*; do [ -f "$f" ] && ln -sf "$f" /usr/local/bin/; done; true

# Claude Code. Версия обновляется пересборкой контейнера.
ARG CLAUDE_CODE_VERSION=stable
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force

# Пульс работает не от root: Claude Code не даёт пропускать подтверждения под root,
# а файлы на NAS должны принадлежать вашему пользователю Synology.
ARG PUID=1026
ARG PGID=100
RUN userdel -r node 2>/dev/null || true \
 && (getent group ${PGID} || groupadd -g ${PGID} puls) \
 && useradd -m -u ${PUID} -g ${PGID} -s /bin/bash puls \
 && mkdir -p /workspace /opt/puls \
 && chown ${PUID}:${PGID} /workspace

COPY server /opt/puls/server
COPY template /opt/puls/template
COPY entrypoint.sh /opt/puls/entrypoint.sh
COPY puls-login /usr/local/bin/puls-login
COPY tools/ /usr/local/bin/
# Сторож команд: настройки Claude Code уровня «управляемые», их нельзя отключить
# из самого Пульса. Файлы принадлежат root, Пульс не может их изменить.
COPY config/managed-settings.json /etc/claude-code/managed-settings.json
RUN chmod 755 /opt/puls/entrypoint.sh /usr/local/bin/puls-login /usr/local/bin/ask-ai \
      /usr/local/bin/tg-bot /usr/local/bin/tg-login /usr/local/bin/puls-guard \
      /usr/local/bin/ms365 /usr/local/bin/puls-voice \
      /usr/local/bin/puls-devices /usr/local/bin/puls-pc \
 && chmod 644 /etc/claude-code/managed-settings.json \
 && chown -R root:root /opt/puls /etc/claude-code

ENV HOME=/home/puls \
    PUID=${PUID} \
    PGID=${PGID} \
    PULS_WORKDIR=/workspace \
    PORT=8787 \
    DISABLE_AUTOUPDATER=1 \
    TZ=Asia/Almaty

WORKDIR /workspace
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -fsS http://127.0.0.1:8787/api/health || exit 1

ENTRYPOINT ["/opt/puls/entrypoint.sh"]
CMD ["node", "/opt/puls/server/server.js"]
