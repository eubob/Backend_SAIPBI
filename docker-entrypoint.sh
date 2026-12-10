#!/bin/sh
# Aplica as migrations e os seeders (idempotentes) antes de iniciar a API.
set -e

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "Aplicando migrations..."
  npx sequelize db:migrate
fi

if [ "${RUN_SEED:-true}" = "true" ]; then
  echo "Aplicando seeders iniciais..."
  npx sequelize db:seed:all
fi

if [ "${RUN_SEED_DEV:-false}" = "true" ]; then
  echo "Aplicando dados sintéticos de desenvolvimento..."
  npx sequelize db:seed:all --seeders-path seeders/dev
fi

exec "$@"
