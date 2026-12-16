# Пульс: ядро на NAS (Claude Code + сервер сообщений)
# Базовый образ можно брать с зеркала, если Docker Hub медленный или недоступен:
# в .env задайте BASE_IMAGE=mirror.gcr.io/library/node:22-bookworm-slim
ARG BASE_IMAGE=node:22-bookworm-slim
FROM ${BASE_IMAGE}

# Инструменты, которые пригодятся Пульсу для работы: git, python, curl, поиск по файлам.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates git curl wget jq ripgrep python3 python3-pip python3-venv \
      openssh-client procps less nano unzip tzdata \
 && rm -rf /var/lib/apt/lists/*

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
