// Shared connection to HAFSQL, the public SQL mirror of the Hive chain (public read-only credentials).
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
require('dns').setDefaultResultOrder('ipv4first');          // HAFSQL refuses IPv6 connections from the VPS
const { Client: PG } = require('pg');
module.exports = async function hafsql() {
  const pg = new PG({ host: 'hafsql-sql.mahdiyari.info', port: 5432, database: 'haf_block_log',
    user: 'hafsql_public', password: 'hafsql_public' });
  await pg.connect();
  await pg.query("SET statement_timeout = '300s'");        // the pooler refuses it as a startup parameter
  return pg;
};
