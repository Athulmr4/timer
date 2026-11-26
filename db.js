'use strict';

const mysql = require('mysql2/promise');

const DURATION_MS = 24 * 60 * 60 * 1000;
const DB_NAME = process.env.DB_NAME || 'countdown_timer';

if (!/^[A-Za-z0-9_]+$/.test(DB_NAME)) {
  throw new Error('DB_NAME may only contain letters, numbers and underscores');
}

const connectionConfig = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  timezone: 'Z',
};

const poolConfig = {
  ...connectionConfig,
  database: DB_NAME,
  waitForConnections: true,
  connectionLimit: 5,
  queueLimit: 0,
};

async function initDb() {
  const admin = await mysql.createConnection(connectionConfig);
  try {
    await admin.query(
      `CREATE DATABASE IF NOT EXISTS \`${DB_NAME}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
  } finally {
    await admin.end();
  }

  const pool = mysql.createPool(poolConfig);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS timer_state (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
      status ENUM('idle', 'running', 'paused', 'completed') NOT NULL,
      duration_ms BIGINT UNSIGNED NOT NULL,
      started_at_ms BIGINT UNSIGNED NULL,
      expires_at_ms BIGINT UNSIGNED NULL,
      remaining_ms BIGINT UNSIGNED NOT NULL,
      updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
        ON UPDATE CURRENT_TIMESTAMP(3),
      CONSTRAINT timer_state_single_row CHECK (id = 1)
    ) ENGINE=InnoDB
  `);

  await pool.query(
    `INSERT IGNORE INTO timer_state
       (id, status, duration_ms, remaining_ms)
     VALUES (1, 'idle', ?, ?)`,
    [DURATION_MS, DURATION_MS]
  );

  return pool;
}

module.exports = { initDb, DURATION_MS, DB_NAME };
