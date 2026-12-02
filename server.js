
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { Pool } = require("pg");

const app = express();
const PORT = Number(process.env.PORT) || 5000;

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL تنظیم نشده است.");
}
if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET تنظیم نشده است.");
}
if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
  throw new Error("ADMIN_USERNAME یا ADMIN_PASSWORD تنظیم نشده است.");
}
if (process.env.ADMIN_PASSWORD.length < 8) {
  throw new Error("رمز مدیر باید حداقل ۸ کاراکتر باشد.");
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000
});

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use(express.static("public"));

const MIN_BET = 100000;
const WAIT_TIME = 5000;
const ROUND_INTERVAL = 100;
const ONLINE_TIMEOUT = 45000;

let game = {
  phase: "waiting",
  roundId: null,
  multiplier: 1,
  startedAt: null,
  crashAt: null,
  serverSeed: null
};

let adminPasswordHash;
let gameLoopBusy = false;

const loginAttempts = new Map();

function rateLimit(key, max = 10) {
  const now = Date.now();
  const entry = loginAttempts.get(key);

  if (!entry || now > entry.until) {
    loginAttempts.set(key, {
      count: 1,
      until: now + 15 * 60 * 1000
    });
    return true;
  }

  entry.count++;
  return entry.count <= max;
}

function cleanUsername(value) {
  return String(value || "").trim().toLowerCase();
}

function validUsername(value) {
  return /^[a-zA-Z0-9_]{3,24}$/.test(value);
}

function validAmount(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) && amount >= MIN_BET;
}

function asyncRoute(handler) {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

function requireUser(req, res, next) {
  if (!req.session.userId) {
    return res.status(401).json({ error: "ابتدا وارد حساب شوید." });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    return res.status(401).json({ error: "دسترسی مدیر لازم است." });
  }
  next();
}

async function transaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      balance BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(id),
      username VARCHAR(24),
      type VARCHAR(30) NOT NULL,
      amount BIGINT NOT NULL,
      balance_after BIGINT NOT NULL,
      note TEXT DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS rounds (
      id BIGSERIAL PRIMARY KEY,
      status VARCHAR(20) NOT NULL,
      crash_point NUMERIC(12,2),
      server_seed TEXT,
      seed_hash TEXT,
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bets (
      id BIGSERIAL PRIMARY KEY,
      round_id BIGINT NOT NULL REFERENCES rounds(id),
      user_id BIGINT NOT NULL REFERENCES users(id),
      amount BIGINT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      cashout_multiplier NUMERIC(12,2),
      payout BIGINT NOT NULL DEFAULT 0,
      auto_cashout NUMERIC(12,2),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      min_crash NUMERIC(12,2) NOT NULL DEFAULT 1.20,
      max_crash NUMERIC(12,2) NOT NULL DEFAULT 5.00
    );

    INSERT INTO app_settings (id, min_crash, max_crash)
    VALUES (1, 1.20, 5.00)
    ON CONFLICT (id) DO NOTHING;

    CREATE INDEX IF NOT EXISTS idx_bets_round ON bets(round_id);
    CREATE INDEX IF NOT EXISTS idx_bets_user ON bets(user_id);
    CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id);
    CREATE INDEX IF NOT EXISTS idx_rounds_created ON rounds(created_at DESC);
  `);

  // اگر سرور هنگام بازی خاموش شده باشد،
  // شرط‌های فعال به حساب کاربران برمی‌گردند.
  await transaction(async client => {
    const unfinished = await client.query(`
      SELECT id FROM rounds
      WHERE status IN ('waiting', 'running')
      FOR UPDATE
    `);

    for (const round of unfinished.rows) {
      const activeBets = await client.query(`
        SELECT id, user_id, amount
        FROM bets
        WHERE round_id = $1 AND status = 'active'
        FOR UPDATE
      `, [round.id]);

      for (const bet of activeBets.rows) {
        const updated = await client.query(`
          UPDATE users
          SET balance = balance + $1
          WHERE id = $2
          RETURNING username, balance
        `, [bet.amount, bet.user_id]);

        if (updated.rowCount) {
          await client.query(`
            UPDATE bets SET status = 'refunded'
            WHERE id = $1
          `, [bet.id]);

          await client.query(`
            INSERT INTO ledger
            (user_id, username, type, amount, balance_after, note)
            VALUES ($1, $2, 'refund', $3, $4, $5)
          `, [
            bet.user_id,
            updated.rows[0].username,
            bet.amount,
            updated.rows[0].balance,
            "بازگشت شرط به دلیل توقف سرور"
          ]);
        }
      }

      await client.query(`
        UPDATE rounds SET status = 'cancelled', ended_at = NOW()
        WHERE id = $1
      `, [round.id]);
    }
  });

  adminPasswordHash = await bcrypt.hash(
    process.env.ADMIN_PASSWORD,
    12
  );

  console.log("Neon database connected successfully.");
}

async function getSettings() {
  const result = await pool.query(
    "SELECT min_crash, max_crash FROM app_settings WHERE id = 1"
  );

  return {
    minCrash: Number(result.rows[0].min_crash),
    maxCrash: Number(result.rows[0].max_crash)
  };
}

async function getHistory() {
  const result = await pool.query(`
    SELECT id, crash_point
    FROM rounds
    WHERE status = 'crashed'
    ORDER BY id DESC
    LIMIT 10
  `);

  return result.rows.map(row => ({
    id: Number(row.id),
    multiplier: Number(row.crash_point)
  }));
}

async function getMyBet(userId) {
  if (!game.roundId) return null;

  const result = await pool.query(`
    SELECT id, amount, status, cashout_multiplier, payout
    FROM bets
    WHERE round_id = $1 AND user_id = $2
    ORDER BY id DESC
    LIMIT 1
  `, [game.roundId, userId]);

  if (!result.rowCount) return null;

  const bet = result.rows[0];

  return {
    id: Number(bet.id),
    amount: Number(bet.amount),
    status: bet.status,
    cashedOut: bet.status === "cashed_out",
    cashoutMultiplier: bet.cashout_multiplier
      ? Number(bet.cashout_multiplier)
      : null,
    payout: Number(bet.payout)
  };
}

async function gameSnapshot(userId = null) {
  const history = await getHistory();

  let myBet = null;
  let balance = null;

  if (userId) {
    myBet = await getMyBet(userId);

    const user = await pool.query(
      "SELECT balance FROM users WHERE id = $1",
      [userId]
    );

    if (user.rowCount) {
      balance = Number(user.rows[0].balance);
    }
  }

  return {
    phase: game.phase,
    roundId: game.roundId,
    multiplier: Number(game.multiplier.toFixed(2)),
    startedAt: game.startedAt,
    history,
    myBet,
    balance
  };
}

function calculateCrashPoint(seed, min, max) {
  const hash = crypto
    .createHmac("sha256", seed)
    .update("CRASH-NEON")
    .digest();

  const number = hash.readUIntBE(0, 6);
  const fraction = number / 281474976710656;

  const result = min + fraction * (max - min);
  return Math.max(1, Math.floor(result * 100) / 100);
}

async function startRound() {
  const settings = await getSettings();
  const seed = crypto.randomBytes(32).toString("hex");
  const seedHash = crypto.createHash("sha256")
    .update(seed)
    .digest("hex");

  const crashPoint = calculateCrashPoint(
    seed,
    settings.minCrash,
    settings.maxCrash
  );

  const result = await pool.query(`
    INSERT INTO rounds
    (status, crash_point, server_seed, seed_hash)
    VALUES ('waiting', $1, $2, $3)
    RETURNING id
  `, [crashPoint, seed, seedHash]);

  game = {
    phase: "waiting",
    roundId: Number(result.rows[0].id),
    multiplier: 1,
    startedAt: null,
    crashAt: crashPoint,
    serverSeed: seed
  };

  setTimeout(() => {
    beginRound().catch(console.error);
  }, WAIT_TIME);
}

async function beginRound() {
  if (!game.roundId || game.phase !== "waiting") return;

  game.phase = "running";
  game.startedAt = Date.now();

  await pool.query(`
    UPDATE rounds
    SET status = 'running', started_at = NOW()
    WHERE id = $1
  `, [game.roundId]);
}

async function cashoutBet(betId, userId, multiplier) {
  return transaction(async client => {
    const betResult = await client.query(`
      SELECT * FROM bets
      WHERE id = $1 AND user_id = $2
      FOR UPDATE
    `, [betId, userId]);

    if (!betResult.rowCount) return null;

    const bet = betResult.rows[0];

    if (bet.status !== "active") return null;

    const payout = Math.floor(
      Number(bet.amount) * multiplier
    );

    const userResult = await client.query(`
      UPDATE users
      SET balance = balance + $1
      WHERE id = $2
      RETURNING username, balance
    `, [payout, userId]);

    if (!userResult.rowCount) return null;

    await client.query(`
      UPDATE bets
      SET status = 'cashed_out',
          cashout_multiplier = $1,
          payout = $2
      WHERE id = $3
    `, [multiplier, payout, betId]);

    await client.query(`
      INSERT INTO ledger
      (user_id, username, type, amount, balance_after, note)
      VALUES ($1, $2, 'cashout', $3, $4, $5)
    `, [
      userId,
      userResult.rows[0].username,
      payout,
      userResult.rows[0].balance,
      `برد در ضریب ${multiplier}x`
    ]);

    return {
      payout,
      balance: Number(userResult.rows[0].balance),
      multiplier
    };
  });
}

async function finishRound() {
  const roundId = game.roundId;
  const seed = game.serverSeed;

  await pool.query(`
    UPDATE rounds
    SET status = 'crashed',
        ended_at = NOW(),
        server_seed = $1
    WHERE id = $2
  `, [seed, roundId]);

  game.phase = "crashed";

  setTimeout(() => {
    startRound().catch(console.error);
  }, WAIT_TIME);
}

async function gameTick() {
  if (gameLoopBusy) return;
  gameLoopBusy = true;

  try {
    if (game.phase !== "running" || !game.startedAt) return;

    const elapsed = Date.now() - game.startedAt;
    const multiplier = Math.exp(elapsed * 0.00006);

    game.multiplier = Number(multiplier.toFixed(2));

    // پردازش برداشت خودکار کاربران
    const autoBets = await pool.query(`
      SELECT id, user_id, auto_cashout
      FROM bets
      WHERE round_id = $1
        AND status = 'active'
        AND auto_cashout IS NOT NULL
        AND auto_cashout <= $2
    `, [game.roundId, game.multiplier]);

    for (const bet of autoBets.rows) {
      await cashoutBet(
        Number(bet.id),
        Number(bet.user_id),
        Number(bet.auto_cashout)
      );
    }

    if (game.multiplier >= game.crashAt) {
      await finishRound();
    }
  } catch (error) {
    console.error("Game loop error:", error);
  } finally {
    gameLoopBusy = false;
  }
}

// ثبت‌نام
app.post("/api/register", asyncRoute(async (req, res) => {
  const username = cleanUsername(req.body.username);
  const password = String(req.body.password || "");

  if (!validUsername(username)) {
    return res.status(400).json({
      error: "نام کاربری باید ۳ تا ۲۴ حرف انگلیسی یا عدد باشد."
    });
  }

  if (password.length < 8 || password.length > 100) {
    return res.status(400).json({
      error: "رمز عبور باید حداقل ۸ کاراکتر باشد."
    });
  }

  const passwordHash = await bcrypt.hash(password, 12);

  try {
    const result = await pool.query(`
      INSERT INTO users (username, password_hash, balance)
      VALUES ($1, $2, 0)
      RETURNING id, username, balance
    `, [username, passwordHash]);

    req.session.userId = Number(result.rows[0].id);

    res.json({
      success: true,
      user: {
        id: Number(result.rows[0].id),
        username: result.rows[0].username,
        coins: 0,
        balance: 0
      }
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "این نام کاربری قبلاً ثبت شده است."
      });
    }
    throw error;
  }
}));

// ورود کاربر
app.post("/api/login", asyncRoute(async (req, res) => {
  const username = cleanUsername(req.body.username);
  const password = String(req.body.password || "");
  const key = `user:${req.ip}`;

  if (!rateLimit(key)) {
    return res.status(429).json({
      error: "تعداد تلاش‌ها زیاد است. بعداً دوباره امتحان کنید."
    });
  }

  const result = await pool.query(
    "SELECT id, username, password_hash, balance FROM users WHERE username = $1",
    [username]
  );

  if (!result.rowCount ||
      !(await bcrypt.compare(password, result.rows[0].password_hash))) {
    return res.status(401).json({
      error: "نام کاربری یا رمز عبور اشتباه است."
    });
  }

  const user = result.rows[0];

  await new Promise((resolve, reject) => {
    req.session.regenerate(error => error ? reject(error) : resolve());
  });

  req.session.userId = Number(user.id);

  await pool.query(
    "UPDATE users SET last_seen = NOW() WHERE id = $1",
    [user.id]
  );

  res.json({
    success: true,
    user: {
      id: Number(user.id),
      username: user.username,
      coins: Number(user.balance),
      balance: Number(user.balance)
    }
  });
}));

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

app.get("/api/me", requireUser, asyncRoute(async (req, res) => {
  const result = await pool.query(
    "SELECT id, username, balance FROM users WHERE id = $1",
    [req.session.userId]
  );

  if (!result.rowCount) {
    return res.status(401).json({ error: "حساب کاربری پیدا نشد." });
  }

  const user = result.rows[0];

  res.json({
    loggedIn: true,
    user: {
      id: Number(user.id),
      username: user.username,
      coins: Number(user.balance),
      balance: Number(user.balance)
    }
  });
}));

app.get("/api/game", asyncRoute(async (req, res) => {
  res.json(await gameSnapshot(req.session.userId || null));
}));

app.post("/api/heartbeat", requireUser, asyncRoute(async (req, res) => {
  await pool.query(
    "UPDATE users SET last_seen = NOW() WHERE id = $1",
    [req.session.userId]
  );

  res.json({ success: true });
}));

app.get("/api/online-users", asyncRoute(async (req, res) => {
  const result = await pool.query(`
    SELECT COUNT(*) AS count
    FROM users
    WHERE last_seen > NOW() - INTERVAL '45 seconds'
  `);

  res.json({ count: Number(result.rows[0].count) });
}));

// ثبت شرط
app.post("/api/bet", requireUser, asyncRoute(async (req, res) => {
  const amount = Number(req.body.amount);
  const userId = req.session.userId;

  if (!validAmount(amount)) {
    return res.status(400).json({
      error: "حداقل مبلغ شرط ۱۰۰٬۰۰۰ ریال است."
    });
  }

  if (game.phase !== "waiting" || !game.roundId) {
    return res.status(400).json({
      error: "در حال حاضر امکان ثبت شرط وجود ندارد."
    });
  }

  const result = await transaction(async client => {
    const userResult = await client.query(`
      SELECT id, username, balance
      FROM users
      WHERE id = $1
      FOR UPDATE
    `, [userId]);

    if (!userResult.rowCount) {
      throw new Error("حساب کاربری پیدا نشد.");
    }

    const user = userResult.rows[0];

    if (Number(user.balance) < amount) {
      throw new Error("موجودی ریالی کافی نیست.");
    }

    const existing = await client.query(`
      SELECT id FROM bets
      WHERE round_id = $1 AND user_id = $2
        AND status IN ('active', 'cashed_out')
      LIMIT 1
    `, [game.roundId, userId]);

    if (existing.rowCount) {
      throw new Error("برای این دور قبلاً شرط ثبت کرده‌اید.");
    }

    const updated = await client.query(`
      UPDATE users
      SET balance = balance - $1
      WHERE id = $2
      RETURNING balance
    `, [amount, userId]);

    const autoCashout = Number(req.body.autoCashout);
    const validAuto = Number.isFinite(autoCashout) &&
      autoCashout >= 1.01 && autoCashout <= 1000
      ? autoCashout
      : null;

    const bet = await client.query(`
      INSERT INTO bets
      (round_id, user_id, amount, status, auto_cashout)
      VALUES ($1, $2, $3, 'active', $4)
      RETURNING id
    `, [game.roundId, userId, amount, validAuto]);

    await client.query(`
      INSERT INTO ledger
      (user_id, username, type, amount, balance_after, note)
      VALUES ($1, $2, 'bet', $3, $4, $5)
    `, [
      userId,
      user.username,
      -amount,
      updated.rows[0].balance,
      "ثبت شرط بازی"
    ]);

    return {
      betId: Number(bet.rows[0].id),
      balance: Number(updated.rows[0].balance)
    };
  });

  res.json({
    success: true,
    betId: result.betId,
    balance: result.balance
  });
}));

// برداشت
app.post("/api/cashout", requireUser, asyncRoute(async (req, res) => {
  if (game.phase !== "running") {
    return res.status(400).json({
      error: "در حال حاضر امکان برداشت وجود ندارد."
    });
  }

  const multiplier = game.multiplier;

  if (multiplier >= game.crashAt) {
    return res.status(400).json({
      error: "این دور تمام شده است."
    });
  }

  const bet = await pool.query(`
    SELECT id FROM bets
    WHERE round_id = $1 AND user_id = $2 AND status = 'active'
    ORDER BY id DESC LIMIT 1
  `, [game.roundId, req.session.userId]);

  if (!bet.rowCount) {
    return res.status(400).json({
      error: "شرط فعالی برای برداشت وجود ندارد."
    });
  }

  const result = await cashoutBet(
    Number(bet.rows[0].id),
    req.session.userId,
    multiplier
  );

  if (!result) {
    return res.status(400).json({
      error: "این شرط قبلاً برداشت شده یا معتبر نیست."
    });
  }

  res.json({
    success: true,
    payout: result.payout,
    balance: result.balance,
    multiplier: result.multiplier
  });
}));

// ورود مدیر
app.post("/api/admin/login", asyncRoute(async (req, res) => {
  const key = `admin:${req.ip}`;

  if (!rateLimit(key, 5)) {
    return res.status(429).json({
      error: "تلاش‌های ورود بیش از حد مجاز است."
    });
  }

  const username = String(req.body.username || "");
  const password = String(req.body.password || "");

  const valid = username === process.env.ADMIN_USERNAME &&
    await bcrypt.compare(password, adminPasswordHash);

  if (!valid) {
    return res.status(401).json({
      error: "اطلاعات ورود مدیر اشتباه است."
    });
  }

  await new Promise((resolve, reject) => {
    req.session.regenerate(error => error ? reject(error) : resolve());
  });

  req.session.isAdmin = true;

  res.json({ success: true });
}));

app.get("/api/admin/me", requireAdmin, (req, res) => {
  res.json({ loggedIn: true, isAdmin: true });
});

app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// اطلاعات داشبورد مدیر
app.get("/api/admin/data", requireAdmin, asyncRoute(async (req, res) => {
  const [users, ledger, rounds, stats, settings, online] = await Promise.all([
    pool.query(`
      SELECT id, username, balance, created_at, last_seen
      FROM users ORDER BY id DESC LIMIT 200
    `),
    pool.query(`
      SELECT * FROM ledger
      ORDER BY id DESC LIMIT 100
    `),
    pool.query(`
      SELECT id, status, crash_point, created_at, ended_at
      FROM rounds ORDER BY id DESC LIMIT 50
    `),
    pool.query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COALESCE(SUM(balance), 0) FROM users) AS total_balance,
        (SELECT COUNT(*) FROM rounds WHERE status = 'crashed') AS rounds
    `),
    getSettings(),
    pool.query(`
      SELECT COUNT(*) AS count
      FROM users
      WHERE last_seen > NOW() - INTERVAL '45 seconds'
    `)
  ]);

  res.json({
    users: users.rows.map(u => ({
      ...u,
      id: Number(u.id),
      coins: Number(u.balance),
      balance: Number(u.balance)
    })),
    ledger: ledger.rows,
    rounds: rounds.rows,
    stats: {
      users: Number(stats.rows[0].users),
      totalBalance: Number(stats.rows[0].total_balance),
      rounds: Number(stats.rows[0].rounds),
      online: Number(online.rows[0].count)
    },
    settings
  });
}));

// جست‌وجوی کاربران
app.get("/api/admin/users", requireAdmin, asyncRoute(async (req, res) => {
  const search = `%${String(req.query.search || "").trim()}%`;

  const result = await pool.query(`
    SELECT id, username, balance, created_at, last_seen
    FROM users
    WHERE username ILIKE $1
    ORDER BY id DESC
    LIMIT 100
  `, [search]);

  res.json({
    users: result.rows.map(u => ({
      ...u,
      id: Number(u.id),
      coins: Number(u.balance),
      balance: Number(u.balance)
    }))
  });
}));

// افزایش یا کاهش موجودی ریالی
app.post("/api/admin/coins", requireAdmin, asyncRoute(async (req, res) => {
  const userId = Number(req.body.userId);
  const amount = Number(req.body.amount);
  const note = String(req.body.note || "تغییر موجودی توسط مدیر").slice(0, 200);

  if (!Number.isSafeInteger(userId) || userId < 1 ||
      !Number.isSafeInteger(amount) || amount === 0) {
    return res.status(400).json({
      error: "شناسه کاربر یا مبلغ معتبر نیست."
    });
  }

  const result = await transaction(async client => {
    const user = await client.query(`
      SELECT id, username, balance
      FROM users WHERE id = $1
      FOR UPDATE
    `, [userId]);

    if (!user.rowCount) throw new Error("کاربر پیدا نشد.");

    const newBalance = Number(user.rows[0].balance) + amount;

    if (!Number.isSafeInteger(newBalance) || newBalance < 0) {
      throw new Error("موجودی نمی‌تواند منفی شود.");
    }

    const updated = await client.query(`
      UPDATE users SET balance = $1
      WHERE id = $2 RETURNING balance
    `, [newBalance, userId]);

    await client.query(`
      INSERT INTO ledger
      (user_id, username, type, amount, balance_after, note)
      VALUES ($1, $2, 'admin_adjustment', $3, $4, $5)
    `, [
      userId,
      user.rows[0].username,
      amount,
      updated.rows[0].balance,
      note
    ]);

    return Number(updated.rows[0].balance);
  });

  res.json({ success: true, balance: result });
}));

// تنظیم حداقل و حداکثر ضریب
app.post("/api/admin/settings", requireAdmin, asyncRoute(async (req, res) => {
  const minCrash = Number(req.body.minCrash);
  const maxCrash = Number(req.body.maxCrash);

  if (!Number.isFinite(minCrash) ||
      !Number.isFinite(maxCrash) ||
      minCrash < 1.01 ||
      maxCrash <= minCrash ||
      maxCrash > 1000) {
    return res.status(400).json({
      error: "محدوده ضرایب معتبر نیست."
    });
  }

  await pool.query(`
    UPDATE app_settings
    SET min_crash = $1, max_crash = $2
    WHERE id = 1
  `, [minCrash, maxCrash]);

  res.json({ success: true });
}));

// خطاهای سرور
app.use((err, req, res, next) => {
  console.error("Server error:", err);

  if (res.headersSent) return next(err);

  const message = err.message || "خطای داخلی سرور";

  res.status(500).json({
    error: message
  });
});

// شروع برنامه پس از اتصال موفق دیتابیس
async function startServer() {
  await initializeDatabase();

  await startRound();

  setInterval(() => {
    gameTick().catch(console.error);
  }, ROUND_INTERVAL);

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`CRASH NEON is running on port ${PORT}`);
  });
}

startServer().catch(error => {
  console.error("CRASH NEON startup failed:", error);
  process.exit(1);
});
