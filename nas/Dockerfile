# Пульс: ядро на NAS (Claude Code + сервер сообщений)
# Базовый образ можно брать с зеркала, если Docker Hub медленный или недоступен:
# в .env задайте BASE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim
ARG BASE_IMAGE=node:22-bookworm-slim

# --- Сборка LibreDWG (чтение и запись DWG). Если не соберётся, Пульс всё равно
# --- соберётся, просто без DWG: работа с DXF останется.
FROM ${BASE_IMAGE} AS libredwg
ARG LIBREDWG_VERSION=0.15
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils build-essential \
 && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/libredwg/bin && cd /tmp \
 && ( curl -fsSL -o libredwg.tar.xz \
        "https://github.com/LibreDWG/libredwg/releases/download/${LIBREDWG_VERSION}/libredwg-${LIBREDWG_VERSION}.tar.xz" \
      && tar xf libredwg.tar.xz && cd libredwg-${LIBREDWG_VERSION} \
      && ./configure --prefix=/opt/libredwg --disable-shared --disable-bindings \
      && make -j2 && make install \
    ) > /tmp/libredwg-build.log 2>&1 \
 || (echo "LibreDWG не собрался, DWG будет недоступен"; tail -30 /tmp/libredwg-build.log)

FROM ${BASE_IMAGE}

# Инструменты, которые пригодятся Пульсу для работы: git, python, curl, поиск по файлам.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates git curl wget jq ripgrep python3 python3-pip python3-venv \
      openssh-client procps less nano unzip tzdata \
 && rm -rf /var/lib/apt/lists/*

# Чертежи: ezdxf (DXF: чтение, правка, создание) и matplotlib (картинки и PDF из чертежей).
RUN python3 -m venv /opt/pyenv \
 && /opt/pyenv/bin/pip install --no-cache-dir ezdxf matplotlib \
 || echo "Не удалось поставить ezdxf, работа с DXF будет недоступна"
ENV PATH=/opt/pyenv/bin:/opt/libredwg/bin:$PATH
COPY --from=libredwg /opt/libredwg /opt/libredwg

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
RUN chmod +x /opt/puls/entrypoint.sh /usr/local/bin/puls-login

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
