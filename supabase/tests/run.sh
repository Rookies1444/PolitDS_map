#!/bin/bash
# Tests of the database: a throw-away PostgreSQL database gets the whole schema and the starting map, then tests.sql runs.
# Needs PostgreSQL 15+ and a superuser: PGHOST=/tmp PGPORT=5432 PGUSER=postgres bash supabase/tests/run.sh
set -euo pipefail
cd "$(dirname "$0")"
DB=politds_test
run() { psql -v ON_ERROR_STOP=1 -q -d "$DB" "$@" 2> >(grep -vE 'NOTICE|wal_level|HINT: +Set wal_level' >&2); }
psql -q -d postgres -c "drop database if exists $DB" -c "create database $DB" 2>/dev/null
run -f supabase_stub.sql
run -f ../schema.sql
run -f ../seed.sql
run -f ../wipe.sql
sed '/^create extension if not exists pg_/,$d' ../bot.sql | run   # without the timer: it exists only in Supabase
run -f ../security.sql > /dev/null
run -f ../security.sql > /dev/null                                # safe to run twice
cp ../../web/public/data/state.json /tmp/politds_state.json && chmod a+r /tmp/politds_state.json
run -v state=/tmp/politds_state.json -f tests.sql | grep -v '^|*$'
psql -q -d postgres -c "drop database $DB"
