#!/bin/sh
set -e
# Запускается от root только чтобы поправить владельца папок,
# затем передаёт управление пользователю puls.
if [ "$(id -u)" = "0" ]; then
  mkdir -p /home/puls /workspace
  chown "${PUID}:${PGID}" /home/puls /workspace
  # Файл .env на Synology часто закрыт правами ACL, и обычный пользователь его не прочитает.
  # Root копирует его в место, доступное только пользователю puls.
  if [ -f /opt/puls/config/puls.env ]; then
    mkdir -p /run/puls
    if cp /opt/puls/config/puls.env /run/puls/puls.env; then
      chown -R "${PUID}:${PGID}" /run/puls
      chmod 700 /run/puls
      chmod 600 /run/puls/puls.env
      export PULS_ENV_FILE=/run/puls/puls.env
    else
      echo "[puls] Не удалось прочитать .env даже от root" >&2
    fi
  else
    echo "[puls] Файл .env не подключён в контейнер (нет /opt/puls/config/puls.env)" >&2
  fi
  exec setpriv --reuid="${PUID}" --regid="${PGID}" --init-groups "$0" "$@"
fi

# При первом запуске кладём в рабочую папку «характер» Пульса.
# Если файл уже есть, не трогаем: его можно править под себя.
if [ ! -f /workspace/CLAUDE.md ]; then
  cp /opt/puls/template/CLAUDE.md /workspace/CLAUDE.md
fi
mkdir -p /workspace/memory
exec "$@"
