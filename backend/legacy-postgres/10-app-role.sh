#!/bin/sh
# Runs once, when the database volume is first created. Migrations grant this role its table permissions.
psql -v ON_ERROR_STOP=1 -v pw="$APP_DB_PASSWORD" -U "$POSTGRES_USER" -d "$POSTGRES_DB" <<'SQL'
CREATE ROLE gpms_app LOGIN PASSWORD :'pw' CONNECTION LIMIT 60;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
