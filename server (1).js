
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const path = require("path");
const { Pool } = require("pg");
const { Resend } = require("resend");

const resend = process.env.RESEND_API_KEY
  ? new Resend(process.env.RESEND_API_KEY)
  : null;

const RESEND_FROM_EMAIL =
  process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

const app = express();

const PORT = Number(process.env.PORT) || 5000;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!DATABASE_URL || !SESSION_SECRET || !ADMIN_USERNAME || !ADMIN_PASSWORD) {
  throw new Error("متغیرهای محیطی DATABASE_URL، SESSION_SECRET، ADMIN_USERNAME و ADMIN_PASSWORD باید تنظیم شوند.");
}

if (ADMIN_PASSWORD.length < 8) {
  throw new Error("رمز مدیر باید حداقل ۸ کاراکتر باشد.");
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));
app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});
pool.on("error", (err) => {
  console.error("PostgreSQL idle connection error:", err.message);
});

app.use(session({
  store: new PgSession({
    pool,
    tableName: "user_sessions",
    createTableIfMissing: true
  }),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  name: "crash_neon_session",
  cookie: {
    httpOnly: true,
    secure: "auto",
    sameSite: "lax",
    maxAge: 7 * 24 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

const MIN_BET = 100000;
const MAX_BET = 1000000000;

let game = {
  phase: "waiting",
  roundId: null,
  multiplier: 1,
  crashAt: null,
  startedAt: null,
  nextRoundScheduled: false,
  plannedCrash: null
};

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function randomCrash(min, max) {
  const value = crypto.randomInt(100, 1000000) / 1000000;
  return Number((min + value * (max - min)).toFixed(2));
}

async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(24) UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      balance BIGINT NOT NULL DEFAULT 0,
      last_seen TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(id),
      type VARCHAR(30) NOT NULL,
      note TEXT,
      amount BIGINT NOT NULL,
      balance_after BIGINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS rounds (
      id BIGSERIAL PRIMARY KEY,
      crash_point NUMERIC(12,2) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'waiting',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      started_at TIMESTAMPTZ,
      ended_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS bets (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES users(id),
      round_id BIGINT REFERENCES rounds(id),
      amount BIGINT NOT NULL,
      auto_cashout NUMERIC(12,2),
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      cashout_multiplier NUMERIC(12,2),
      payout BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key VARCHAR(100) PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS email_verifications (
      email VARCHAR(254) PRIMARY KEY,
      code_hash TEXT NOT NULL,
      purpose VARCHAR(20) NOT NULL,
      payload JSONB,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE users
    ADD COLUMN IF NOT EXISTS email VARCHAR(254);

    CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
    ON users (LOWER(email))
    WHERE email IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_bets_round ON bets(round_id);
    CREATE INDEX IF NOT EXISTS idx_bets_user ON bets(user_id);
    CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger(user_id);
    CREATE INDEX IF NOT EXISTS idx_rounds_created ON rounds(created_at DESC);
  `);

  await pool.query(`
    INSERT INTO app_settings(key, value)
    VALUES ('minCrash', '1.2'), ('maxCrash', '5')
    ON CONFLICT (key) DO NOTHING
  `);

  const hash = await bcrypt.hash(ADMIN_PASSWORD, 12);
  await pool.query(`
    INSERT INTO app_settings(key, value)
    VALUES ('admin_password_hash', $1)
    ON CONFLICT (key)
    DO UPDATE SET value = EXCLUDED.value
  `, [hash]);
}

async function getSetting(key, fallback) {
  const result = await pool.query(
    "SELECT value FROM app_settings WHERE key = $1",
    [key]
  );
  return result.rowCount ? result.rows[0].value : fallback;
}

async function getGameSettings() {
  const minCrash = Number(await getSetting("minCrash", "1.2"));
  const maxCrash = Number(await getSetting("maxCrash", "5"));

  return {
    minCrash: Number.isFinite(minCrash) ? minCrash : 1.2,
    maxCrash: Number.isFinite(maxCrash) ? maxCrash : 5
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

function regenerateSession(req, values) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(error => {
      if (error) return reject(error);
      Object.assign(req.session, values);
      req.session.save(saveError => {
        if (saveError) return reject(saveError);
        resolve();
      });
    });
  });
}

function validUsername(value) {
  return typeof value === "string" &&
    /^[a-zA-Z0-9_]{3,24}$/.test(value);
}

function validPassword(value) {
  return typeof value === "string" &&
    value.length >= 8 &&
    value.length <= 100;
}

async function getHistory() {
  const result = await pool.query(`
    SELECT id, crash_point
    FROM rounds
    WHERE status = 'crashed'
    ORDER BY id DESC
    LIMIT 20
  `);

  return result.rows.map(row => ({
    id: Number(row.id),
    multiplier: Number(row.crash_point),
    crashAt: Number(row.crash_point)
  }));
}

async function getMyBet(userId) {
  if (!game.roundId) return null;

  const result = await pool.query(`
    SELECT id, amount, auto_cashout, status,
           cashout_multiplier, payout
    FROM bets
    WHERE user_id = $1 AND round_id = $2
    ORDER BY id DESC
    LIMIT 1
  `, [userId, game.roundId]);

  if (!result.rowCount) return null;

  const bet = result.rows[0];

  return {
    id: Number(bet.id),
    amount: Number(bet.amount),
    autoCashout: bet.auto_cashout
      ? Number(bet.auto_cashout) : null,
    status: bet.status,
    cashoutMultiplier: bet.cashout_multiplier
      ? Number(bet.cashout_multiplier) : null,
    payout: Number(bet.payout)
  };
}

async function getScheduledCrash() {
  const raw = await getSetting("scheduledCrash", "");
  if (!raw) return null;

  try {
    const value = JSON.parse(raw);
    const roundId = Number(value.roundId);
    const crashAt = Number(value.crashAt);
    if (!Number.isSafeInteger(roundId) || !Number.isFinite(crashAt)) return null;
    return { roundId, crashAt };
  } catch {
    return null;
  }
}

async function gameSnapshot(userId) {
  let balance = 0;
  let myBet = null;
  let user = null;

  if (userId) {
    const result = await pool.query(`
      SELECT id, username, balance
      FROM users
      WHERE id = $1
    `, [userId]);

    if (result.rowCount) {
      const row = result.rows[0];
      balance = Number(row.balance);

      user = {
        id: Number(row.id),
        username: row.username,
        balance,
        coins: balance
      };

      myBet = await getMyBet(userId);
    }
  }

  return {
    phase: game.phase,
    roundId: game.roundId,
    multiplier: game.multiplier,
    startedAt: game.startedAt,
    history: await getHistory(),
    myBet,
    balance,
    user,
    scheduledCrash: game.plannedCrash || await getScheduledCrash()
  };
}

async function startRound() {
  if (
    game.roundId &&
    (game.phase === "waiting" || game.phase === "running")
  ) {
    return;
  }

  const settings = await getGameSettings();

  if (
    !Number.isFinite(settings.minCrash) ||
    !Number.isFinite(settings.maxCrash) ||
    settings.minCrash < 1.01 ||
    settings.maxCrash <= settings.minCrash
  ) {
    throw new Error("تنظیمات ضریب بازی معتبر نیست.");
  }

  const result = await pool.query(`
    INSERT INTO rounds (crash_point, status)
    VALUES (1.01, 'waiting')
    RETURNING id
  `);

  const roundId = Number(result.rows[0].id);
  const scheduled = await getScheduledCrash();
  let crashAt = randomCrash(settings.minCrash, settings.maxCrash);
  let plannedCrash = null;

  if (scheduled && scheduled.roundId === roundId) {
    crashAt = scheduled.crashAt;
    plannedCrash = { ...scheduled };
    await pool.query("DELETE FROM app_settings WHERE key = 'scheduledCrash'");
  } else if (scheduled && scheduled.roundId < roundId) {
    await pool.query("DELETE FROM app_settings WHERE key = 'scheduledCrash'");
  }

  await pool.query("UPDATE rounds SET crash_point = $1 WHERE id = $2", [crashAt, roundId]);

  game = {
    phase: "waiting",
    roundId,
    multiplier: 1,
    crashAt,
    startedAt: null,
    nextRoundScheduled: false,
    plannedCrash
  };

  setTimeout(() => {
    beginRound().catch(console.error);
  }, 5000);
}

async function beginRound() {
  if (game.phase !== "waiting" || !game.roundId) return;

  const roundId = game.roundId;

  const started = await pool.query(`
    UPDATE rounds
    SET status = 'running', started_at = NOW()
    WHERE id = $1 AND status = 'waiting'
    RETURNING id
  `, [roundId]);

  if (!started.rowCount) return;

  game.phase = "running";
  game.startedAt = Date.now();

  gameTick().catch(console.error);
}

async function cashoutBet(betId, userId, multiplier, roundId) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const round = await client.query(`
      SELECT id, status, crash_point
      FROM rounds
      WHERE id = $1
      FOR UPDATE
    `, [roundId]);

    if (
      !round.rowCount ||
      round.rows[0].status !== "running" ||
      game.roundId !== roundId ||
      game.phase !== "running"
    ) {
      throw new Error("این دور دیگر فعال نیست.");
    }

    const crashPoint = Number(round.rows[0].crash_point);
    const authoritativeMultiplier = Number(game.multiplier);
    if (
      !Number.isFinite(multiplier) ||
      multiplier < 1 ||
      multiplier > authoritativeMultiplier ||
      authoritativeMultiplier >= crashPoint
    ) {
      throw new Error("مهلت برداشت به پایان رسیده است.");
    }

    const betResult = await client.query(`
      SELECT id, amount, status
      FROM bets
      WHERE id = $1 AND user_id = $2 AND round_id = $3
      FOR UPDATE
    `, [betId, userId, roundId]);

    if (!betResult.rowCount || betResult.rows[0].status !== "active") {
      throw new Error("شرط فعال پیدا نشد.");
    }

    const bet = betResult.rows[0];
    const payout = Math.floor(
      Number(bet.amount) * multiplier
    );

    const updatedBet = await client.query(`
      UPDATE bets
      SET status = 'cashed_out',
          cashout_multiplier = $1,
          payout = $2
      WHERE id = $3 AND status = 'active'
      RETURNING id
    `, [multiplier, payout, betId]);

    if (!updatedBet.rowCount) {
      throw new Error("برداشت انجام نشد.");
    }

    const userResult = await client.query(`
      UPDATE users
      SET balance = balance + $1
      WHERE id = $2
      RETURNING balance
    `, [payout, userId]);

    if (!userResult.rowCount) {
      throw new Error("کاربر پیدا نشد.");
    }

    const balance = Number(userResult.rows[0].balance);

    await client.query(`
      INSERT INTO ledger
      (user_id, type, note, amount, balance_after)
      VALUES ($1, 'cashout', $2, $3, $4)
    `, [
      userId,
      `برداشت در ضریب ${multiplier}`,
      payout,
      balance
    ]);

    await client.query("COMMIT");

    return { payout, balance, multiplier };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function finishRound(roundId) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    await client.query(`
      UPDATE rounds
      SET status = 'crashed', ended_at = NOW()
      WHERE id = $1 AND status = 'running'
    `, [roundId]);

    await client.query(`
      UPDATE bets
      SET status = 'lost'
      WHERE round_id = $1 AND status = 'active'
    `, [roundId]);

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }

  if (game.roundId === roundId) {
    game.phase = "crashed";
    game.multiplier = game.crashAt;
  }

  if (!game.nextRoundScheduled) {
    game.nextRoundScheduled = true;

    setTimeout(async () => {
      try {
        game.phase = "finished";
        game.roundId = null;
        await startRound();
      } catch (error) {
        console.error("شروع دور بعدی ناموفق بود:", error);
        game.nextRoundScheduled = false;
      }
    }, 4000);
  }
}

async function gameTick() {
  const roundId = game.roundId;

  while (
    game.phase === "running" &&
    game.roundId === roundId
  ) {
    const elapsed = (Date.now() - game.startedAt) / 1000;

    const multiplier = Number(
      Math.exp(0.06 * elapsed).toFixed(2)
    );

    game.multiplier = multiplier;

    if (multiplier >= game.crashAt) {
      await finishRound(roundId);
      return;
    }

    const activeBets = await pool.query(`
      SELECT id, user_id, auto_cashout
      FROM bets
      WHERE round_id = $1 AND status = 'active'
        AND auto_cashout IS NOT NULL
        AND auto_cashout <= $2
    `, [roundId, multiplier]);

    for (const bet of activeBets.rows) {
      try {
        await cashoutBet(
          Number(bet.id),
          Number(bet.user_id),
          Number(bet.auto_cashout),
          roundId
        );
      } catch (error) {
        console.error("برداشت خودکار:", error.message);
      }
    }

    await sleep(100);
  }
}

async function recoverUnfinishedRounds() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const unfinished = await client.query(`
      SELECT id FROM rounds
      WHERE status IN ('waiting', 'running')
      FOR UPDATE
    `);

    for (const round of unfinished.rows) {
      const bets = await client.query(`
        SELECT user_id, amount
        FROM bets
        WHERE round_id = $1 AND status = 'active'
        FOR UPDATE
      `, [round.id]);

      for (const bet of bets.rows) {
        const refund = Number(bet.amount);

        const user = await client.query(`
          UPDATE users
          SET balance = balance + $1
          WHERE id = $2
          RETURNING balance
        `, [refund, bet.user_id]);

        if (user.rowCount) {
          await client.query(`
            INSERT INTO ledger
            (user_id, type, note, amount, balance_after)
            VALUES ($1, 'refund', 'بازگشت شرط دور ناتمام', $2, $3)
          `, [
            bet.user_id,
            refund,
            Number(user.rows[0].balance)
          ]);
        }
      }

      await client.query(`
        UPDATE bets
        SET status = 'cancelled'
        WHERE round_id = $1 AND status = 'active'
      `, [round.id]);

      await client.query(`
        UPDATE rounds
        SET status = 'cancelled', ended_at = NOW()
        WHERE id = $1
      `, [round.id]);
    }

    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// ===============================
// AUTH: REGISTER / LOGIN / LOGOUT
// ===============================

function validEmail(value) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function emailCodeHash(email, code) {
  return crypto
    .createHmac("sha256", SESSION_SECRET)
    .update(`${email}:${code}`)
    .digest("hex");
}

// ارسال کد تأیید ایمیل برای ثبت‌نام
app.post("/api/email/send-code", async (req, res) => {
  try {
    const email = String(req.body.email || "").trim().toLowerCase();
    const password = req.body.password;

    if (!validEmail(email)) {
      return res.status(400).json({ error: "آدرس ایمیل معتبر نیست." });
    }

    if (!validPassword(password)) {
      return res.status(400).json({
        error: "رمز عبور باید حداقل ۸ و حداکثر ۱۰۰ کاراکتر باشد."
      });
    }

    if (!resend) {
      return res.status(503).json({
        error: "سرویس ارسال ایمیل تنظیم نشده است."
      });
    }

    const existingUser = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
      [email]
    );

    if (existingUser.rowCount) {
      return res.status(409).json({
        error: "این ایمیل قبلاً ثبت شده است. از بخش ورود استفاده کنید."
      });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const codeHash = emailCodeHash(email, code);
    const passwordHash = await bcrypt.hash(password, 12);

    // ثبت اتمیک کد و محدودیت ارسال مجدد؛ درخواست‌های هم‌زمان دور زده نمی‌شوند.
    const saved = await pool.query(`
      INSERT INTO email_verifications
        (email, code_hash, purpose, payload, expires_at, attempts, last_sent_at)
      VALUES ($1, $2, 'register', $3::jsonb,
              NOW() + INTERVAL '5 minutes', 0, NOW())
      ON CONFLICT (email)
      DO UPDATE SET
        code_hash = EXCLUDED.code_hash,
        purpose = EXCLUDED.purpose,
        payload = EXCLUDED.payload,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        last_sent_at = NOW()
      WHERE email_verifications.last_sent_at <= NOW() - INTERVAL '60 seconds'
      RETURNING email
    `, [email, codeHash, JSON.stringify({ passwordHash })]);

    if (!saved.rowCount) {
      return res.status(429).json({
        error: "برای ارسال دوباره کد، یک دقیقه صبر کنید."
      });
    }

    try {
      const { error: sendError } = await resend.emails.send({
        from: RESEND_FROM_EMAIL,
        to: email,
        subject: "کد تأیید CRASH NEON",
        text: `کد تأیید شما: ${code}\nاین کد تا ۵ دقیقه معتبر است.`,
        html: `<div dir="rtl" style="font-family:Arial,sans-serif">
          <h2>CRASH NEON</h2>
          <p>کد تأیید شما:</p>
          <div style="font-size:30px;font-weight:bold;letter-spacing:8px">${code}</div>
          <p>این کد تا ۵ دقیقه معتبر است. آن را در اختیار دیگران قرار ندهید.</p>
        </div>`
      });

      if (sendError) throw sendError;
    } catch (sendError) {
      console.error("Resend email error:", sendError);
      // فقط رکورد همین کد حذف شود؛ اطلاعات ثبت‌نام دیگری دست‌کاری نمی‌شود.
      await pool.query(
        "DELETE FROM email_verifications WHERE email = $1 AND code_hash = $2",
        [email, codeHash]
      );
      return res.status(502).json({
        error: "ارسال ایمیل انجام نشد. تنظیمات فرستنده ایمیل را بررسی کنید."
      });
    }

    return res.json({ success: true });
  } catch (error) {
    console.error("Email code send error:", error);
    return res.status(500).json({ error: "خطا در ارسال کد تأیید." });
  }
});

// تأیید کد و ساخت حساب با موجودی اولیه صفر

app.post("/api/email/verify", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const code = String(req.body.code || "").trim();

  if (!validEmail(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({
      error: "ایمیل یا کد تأیید نامعتبر است."
    });
  }

  let client;
  let transactionOpen = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");
    transactionOpen = true;

    const verification = await client.query(`
      SELECT code_hash, payload, expires_at, attempts
      FROM email_verifications
      WHERE email = $1 AND purpose = 'register'
      FOR UPDATE
    `, [email]);

    if (!verification.rowCount) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return res.status(400).json({
        error: "کد تأیید پیدا نشد؛ دوباره درخواست کد بدهید."
      });
    }

    const record = verification.rows[0];

    if (new Date(record.expires_at).getTime() <= Date.now()) {
      await client.query(
        "DELETE FROM email_verifications WHERE email = $1",
        [email]
      );
      await client.query("COMMIT");
      transactionOpen = false;

      return res.status(400).json({
        error: "اعتبار کد تمام شده است؛ کد جدید بگیرید."
      });
    }

    if (Number(record.attempts) >= 5) {
      await client.query(
        "DELETE FROM email_verifications WHERE email = $1",
        [email]
      );
      await client.query("COMMIT");
      transactionOpen = false;

      return res.status(429).json({
        error: "تعداد تلاش‌ها بیش از حد مجاز است؛ کد جدید بگیرید."
      });
    }

    const submittedHash = emailCodeHash(email, code);
    const expected = Buffer.from(record.code_hash, "hex");
    const submitted = Buffer.from(submittedHash, "hex");

    const valid = expected.length === submitted.length &&
      crypto.timingSafeEqual(expected, submitted);

    if (!valid) {
      const attemptResult = await client.query(`
        UPDATE email_verifications
        SET attempts = attempts + 1
        WHERE email = $1
        RETURNING attempts
      `, [email]);

      if (Number(attemptResult.rows[0].attempts) >= 5) {
        await client.query(
          "DELETE FROM email_verifications WHERE email = $1",
          [email]
        );
      }

      await client.query("COMMIT");
      transactionOpen = false;

      return res.status(400).json({
        error: "کد تأیید اشتباه است."
      });
    }

    const passwordHash = record.payload?.passwordHash;

    if (
      typeof passwordHash !== "string" ||
      !passwordHash.startsWith("$2")
    ) {
      throw new Error(
        "اطلاعات ثبت‌نام معتبر نیست؛ دوباره ثبت‌نام کنید."
      );
    }

    const username = "email_" + crypto.randomBytes(8).toString("hex");

    const created = await client.query(`
      INSERT INTO users (username, email, password_hash, balance)
      VALUES ($1, $2, $3, 0)
      RETURNING id, username, balance
    `, [username, email, passwordHash]);

    await client.query(
      "DELETE FROM email_verifications WHERE email = $1",
      [email]
    );

    await client.query("COMMIT");
    transactionOpen = false;

    return res.json({
      success: true,
      message: "حساب شما ساخته شد. حالا با ایمیل و رمز عبور وارد شوید.",
      user: {
        id: Number(created.rows[0].id),
        username: created.rows[0].username,
        balance: Number(created.rows[0].balance),
        coins: Number(created.rows[0].balance)
      }
    });

  } catch (error) {
    if (client && transactionOpen) {
      await client.query("ROLLBACK").catch(() => {});
    }

    if (error.code === "23505") {
      return res.status(409).json({
        error: "این ایمیل قبلاً ثبت شده است."
      });
    }

    console.error("Email verification error:", error);

    return res.status(500).json({
      error: "تأیید ایمیل ناموفق بود."
    });

  } finally {
    if (client) client.release();
  }
});
// ثبت‌نام قدیمی با نام کاربری غیرفعال است
// ثبت‌نام جدید فقط از طریق ایمیل و کد تأیید انجام می‌شود.
app.post("/api/register", async (req, res) => {
  try {
    return res.status(410).json({
      success: false,
      error: "ثبت‌نام با نام کاربری غیرفعال است. لطفاً از ثبت‌نام با ایمیل استفاده کنید."
    });
  } catch (error) {
    console.error("Legacy registration error:", error);

    return res.status(500).json({
      success: false,
      error: "خطا در ثبت‌نام."
    });
  }
});
    }

    const hash = await bcrypt.hash(password, 12);

    const result = await pool.query(`
      INSERT INTO users (username, password_hash, balance)
      VALUES ($1, $2, 0)
      RETURNING id, username, balance
    `, [username, hash]);

    await pool.query(
      "UPDATE users SET last_seen = NOW() WHERE id = $1",
      [result.rows[0].id]
    );
    await regenerateSession(req, { userId: Number(result.rows[0].id) });

    res.json({
      success: true,
      user: {
        id: Number(result.rows[0].id),
        username: result.rows[0].username,
        balance: Number(result.rows[0].balance),
        coins: Number(result.rows[0].balance)
      }
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "این نام کاربری قبلاً ثبت شده است."
      });
    }

    console.error(error);
    res.status(500).json({ error: "خطا در ثبت‌نام." });
  }
});

app.post("/api/login", async (req, res) => {
  try {
    const identifier = typeof req.body.username === "string"
      ? req.body.username.trim()
      : (typeof req.body.email === "string" ? req.body.email.trim() : "");
    const password = req.body.password;

    if (!identifier || typeof password !== "string" || password.length > 100) {
      return res.status(400).json({ error: "اطلاعات ورود نامعتبر است." });
    }

    const result = await pool.query(`
      SELECT id, username, password_hash, balance
      FROM users
      WHERE username = $1 OR LOWER(email) = LOWER($1)
      LIMIT 1
    `, [identifier]);

    if (
      !result.rowCount ||
      !(await bcrypt.compare(password, result.rows[0].password_hash))
    ) {
      return res.status(401).json({
        error: "نام کاربری، ایمیل یا رمز عبور اشتباه است."
      });
    }

    const user = result.rows[0];
    await pool.query(
      "UPDATE users SET last_seen = NOW() WHERE id = $1",
      [user.id]
    );
    await regenerateSession(req, { userId: Number(user.id) });

    return res.json({
      success: true,
      user: {
        id: Number(user.id),
        username: user.username,
        balance: Number(user.balance),
        coins: Number(user.balance)
      }
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({ error: "خطا در ورود." });
  }
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({ error: "خروج ناموفق بود." });
    }

    res.clearCookie("crash_neon_session");
    res.json({ success: true });
  });
});

app.get("/api/me", requireUser, async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT id, username, balance
      FROM users
      WHERE id = $1
    `, [req.session.userId]);

    if (!result.rowCount) {
      return res.status(401).json({ error: "حساب پیدا نشد." });
    }

    const user = result.rows[0];
    await pool.query("UPDATE users SET last_seen = NOW() WHERE id = $1", [user.id]);

    res.json({
      user: {
        id: Number(user.id),
        username: user.username,
        balance: Number(user.balance),
        coins: Number(user.balance)
      }
    });
  } catch (error) {
    res.status(500).json({ error: "خطا در دریافت حساب." });
  }
});

// ===============================
// GAME API
// ===============================

app.get("/api/game", async (req, res) => {
  try {
    res.json(await gameSnapshot(req.session.userId));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "خطا در دریافت بازی." });
  }
});

app.post("/api/bet", requireUser, async (req, res) => {
  let client;

  try {
    client = await pool.connect();
    const amount = Number(req.body.amount);
    const autoCashout = req.body.autoCashout == null ||
      req.body.autoCashout === ""
      ? null
      : Number(req.body.autoCashout);

    if (
      !Number.isSafeInteger(amount) ||
      amount < MIN_BET ||
      amount > MAX_BET
    ) {
      return res.status(400).json({
        error: "مبلغ شرط معتبر نیست."
      });
    }

    if (
      autoCashout !== null &&
      (!Number.isFinite(autoCashout) ||
       autoCashout < 1.01 ||
       autoCashout > 1000)
    ) {
      return res.status(400).json({
        error: "ضریب برداشت خودکار معتبر نیست."
      });
    }

    if (game.phase !== "waiting" || !game.roundId) {
      return res.status(400).json({
        error: "ثبت شرط فقط قبل از شروع دور ممکن است."
      });
    }

    const roundId = game.roundId;

    await client.query("BEGIN");

    const round = await client.query(`
      SELECT id, status
      FROM rounds
      WHERE id = $1
      FOR UPDATE
    `, [roundId]);

    if (!round.rowCount || round.rows[0].status !== "waiting") {
      throw new Error("مهلت ثبت شرط تمام شده است.");
    }

    const user = await client.query(`
      SELECT balance
      FROM users
      WHERE id = $1
      FOR UPDATE
    `, [req.session.userId]);

    if (!user.rowCount) {
      throw new Error("کاربر پیدا نشد.");
    }

    if (Number(user.rows[0].balance) < amount) {
      throw new Error("موجودی کافی نیست.");
    }

    const existing = await client.query(`
      SELECT id FROM bets
      WHERE user_id = $1 AND round_id = $2
    `, [req.session.userId, roundId]);

    if (existing.rowCount) {
      throw new Error("برای این دور قبلاً شرط ثبت کرده‌اید.");
    }

    const updated = await client.query(`
      UPDATE users
      SET balance = balance - $1
      WHERE id = $2
      RETURNING balance
    `, [amount, req.session.userId]);

    await client.query(`
      INSERT INTO bets
      (user_id, round_id, amount, auto_cashout, status)
      VALUES ($1, $2, $3, $4, 'active')
    `, [
      req.session.userId,
      roundId,
      amount,
      autoCashout
    ]);

    await client.query(`
      INSERT INTO ledger
      (user_id, type, note, amount, balance_after)
      VALUES ($1, 'bet', 'ثبت شرط بازی', $2, $3)
    `, [
      req.session.userId,
      amount,
      Number(updated.rows[0].balance)
    ]);

    await client.query("COMMIT");

    res.json({
      success: true,
      balance: Number(updated.rows[0].balance)
    });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Bet error:", error);
    res.status(400).json({ error: error.message || "ثبت شرط ناموفق بود." });
  } finally {
    if (client) client.release();
  }
});

app.post("/api/cashout", requireUser, async (req, res) => {
  try {
    if (game.phase !== "running" || !game.roundId) {
      return res.status(400).json({
        error: "در حال حاضر امکان برداشت وجود ندارد."
      });
    }

    const roundId = game.roundId;
    const bet = await getMyBet(req.session.userId);

    if (!bet || bet.status !== "active") {
      return res.status(400).json({
        error: "شرط فعالی برای برداشت ندارید."
      });
    }

    const result = await cashoutBet(
      bet.id,
      req.session.userId,
      game.multiplier,
      roundId
    );

    res.json({
      success: true,
      payout: result.payout,
      reward: result.payout,
      balance: result.balance,
      multiplier: result.multiplier
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// ===============================
// ONLINE USERS
// ===============================

app.post("/api/heartbeat", requireUser, async (req, res) => {
  try {
    await pool.query(
      "UPDATE users SET last_seen = NOW() WHERE id = $1",
      [req.session.userId]
    );

    const result = await pool.query(`
      SELECT COUNT(*) AS count
      FROM users
      WHERE last_seen > NOW() - INTERVAL '60 seconds'
    `);

    res.json({
      success: true,
      count: Number(result.rows[0].count)
    });
  } catch (error) {
    res.status(500).json({ error: "خطا در وضعیت کاربران." });
  }
});

app.get("/api/online-users", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT COUNT(*) AS count
      FROM users
      WHERE last_seen > NOW() - INTERVAL '60 seconds'
    `);

    res.json({ count: Number(result.rows[0].count) });
  } catch (error) {
    res.status(500).json({ error: "خطا در شمارش کاربران." });
  }
});

// ===============================
// ADMIN AUTH
// ===============================

app.post("/api/admin/login", async (req, res) => {
  try {
    const { username, password } = req.body;

    if (
      typeof username !== "string" ||
      typeof password !== "string" ||
      username !== ADMIN_USERNAME
    ) {
      return res.status(401).json({ error: "اطلاعات مدیر اشتباه است." });
    }

    const hash = await getSetting("admin_password_hash", "");
    if (!hash || !(await bcrypt.compare(password, hash))) {
      return res.status(401).json({ error: "اطلاعات مدیر اشتباه است." });
    }

    await regenerateSession(req, { isAdmin: true });
    return res.json({ success: true });
  } catch (error) {
    console.error("Admin login error:", error);
    return res.status(500).json({ error: "خطا در ورود مدیر." });
  }
});

app.get("/api/admin/me", requireAdmin, (req, res) => {
  res.json({ success: true });
});

app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({ error: "خروج ناموفق بود." });
    }

    res.clearCookie("crash_neon_session");
    res.json({ success: true });
  });
});

// ===============================
// ADMIN DASHBOARD
// ===============================

app.get("/api/admin/data", requireAdmin, async (req, res) => {
  try {
    const users = await pool.query(`
      SELECT id, username, balance, created_at
      FROM users
      ORDER BY id DESC
      LIMIT 500
    `);

    const ledger = await pool.query(`
      SELECT l.id, u.username, l.type, l.note,
             l.amount, l.balance_after, l.created_at
      FROM ledger l
      LEFT JOIN users u ON u.id = l.user_id
      ORDER BY l.id DESC
      LIMIT 100
    `);

    const rounds = await pool.query(`
      SELECT id, crash_point, status, created_at
      FROM rounds
      ORDER BY id DESC
      LIMIT 50
    `);

    const settings = await getGameSettings();
    const scheduledCrash = game.plannedCrash || await getScheduledCrash();
    const stats = await pool.query(`
      SELECT
        (SELECT COUNT(*) FROM users) AS users,
        (SELECT COALESCE(SUM(balance), 0) FROM users) AS balance,
        (SELECT COUNT(*) FROM rounds) AS rounds,
        (SELECT COUNT(*) FROM users
         WHERE last_seen > NOW() - INTERVAL '60 seconds') AS online
    `);

    res.json({
      users: users.rows.map(u => ({
        ...u,
        id: Number(u.id),
        balance: Number(u.balance),
        coins: Number(u.balance)
      })),
      ledger: ledger.rows.map(l => ({
        ...l,
        id: Number(l.id),
        amount: Number(l.amount),
        balance_after: Number(l.balance_after)
      })),
      rounds: rounds.rows.map(r => ({
        ...r,
        id: Number(r.id),
        crash_point: Number(r.crash_point)
      })),
      stats: {
        users: Number(stats.rows[0].users),
        balance: Number(stats.rows[0].balance),
        rounds: Number(stats.rows[0].rounds),
        online: Number(stats.rows[0].online)
      },
      settings: {
        minCrash: settings.minCrash,
        maxCrash: settings.maxCrash
      },
      scheduledCrash,
      currentRoundId: game.roundId
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "خطا در دریافت اطلاعات مدیریت." });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const search = String(req.query.search || "").slice(0, 24);

    const result = await pool.query(`
      SELECT id, username, balance, created_at
      FROM users
      WHERE username ILIKE $1
      ORDER BY id DESC
      LIMIT 100
    `, [`%${search}%`]);

    res.json({
      users: result.rows.map(u => ({
        ...u,
        id: Number(u.id),
        balance: Number(u.balance)
      }))
    });
  } catch (error) {
    res.status(500).json({ error: "خطا در جست‌وجوی کاربران." });
  }
});

app.post("/api/admin/coins", requireAdmin, async (req, res) => {
  const userId = Number(req.body.userId);
  const amount = Number(req.body.amount);

  if (
    !Number.isSafeInteger(userId) ||
    userId < 1 ||
    !Number.isSafeInteger(amount) ||
    amount === 0 ||
    Math.abs(amount) > MAX_BET
  ) {
    return res.status(400).json({ error: "مبلغ یا کاربر معتبر نیست." });
  }

  let client;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const result = await client.query(`
      UPDATE users
      SET balance = balance + $1
      WHERE id = $2 AND balance + $1 >= 0
      RETURNING balance
    `, [amount, userId]);

    if (!result.rowCount) {
      throw new Error("کاربر پیدا نشد یا موجودی کافی نیست.");
    }

    const balance = Number(result.rows[0].balance);

    await client.query(`
      INSERT INTO ledger
      (user_id, type, note, amount, balance_after)
      VALUES ($1, 'admin_adjustment', 'تغییر موجودی توسط مدیر', $2, $3)
    `, [userId, amount, balance]);

    await client.query("COMMIT");

    res.json({ success: true, balance });
  } catch (error) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    console.error("Admin balance adjustment error:", error);
    res.status(400).json({ error: error.message || "تغییر موجودی ناموفق بود." });
  } finally {
    if (client) client.release();
  }
});

// نتیجه از پیش تعیین‌شده در API عمومی بازی هم اعلام می‌شود.
app.post("/api/admin/schedule-crash", requireAdmin, async (req, res) => {
  const roundId = Number(req.body.roundId);
  const crashAt = Number(req.body.crashAt);

  if (!Number.isSafeInteger(roundId) || roundId <= Number(game.roundId || 0)) {
    return res.status(400).json({ error: "شماره دور باید از دور فعلی بزرگ‌تر باشد." });
  }
  if (!Number.isFinite(crashAt) || crashAt < 1.01 || crashAt > 1000) {
    return res.status(400).json({ error: "ضریب باید بین ۱٫۰۱ تا ۱۰۰۰ باشد." });
  }

  try {
    const scheduledCrash = { roundId, crashAt: Number(crashAt.toFixed(2)) };
    await pool.query(`
      INSERT INTO app_settings(key, value)
      VALUES ('scheduledCrash', $1)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [JSON.stringify(scheduledCrash)]);
    res.json({ success: true, scheduledCrash });
  } catch (error) {
    console.error("Schedule crash error:", error);
    res.status(500).json({ error: "ثبت نتیجه اعلام‌شده ناموفق بود." });
  }
});

app.post("/api/admin/clear-scheduled-crash", requireAdmin, async (req, res) => {
  try {
    const scheduled = await getScheduledCrash();
    if (game.plannedCrash || (scheduled && scheduled.roundId === game.roundId)) {
      return res.status(400).json({ error: "این نتیجه وارد دور جاری شده و دیگر قابل لغو نیست." });
    }
    await pool.query("DELETE FROM app_settings WHERE key = 'scheduledCrash'");
    res.json({ success: true });
  } catch (error) {
    console.error("Clear scheduled crash error:", error);
    res.status(500).json({ error: "لغو نتیجه اعلام‌شده ناموفق بود." });
  }
});

app.post("/api/admin/settings", requireAdmin, async (req, res) => {
  const minCrash = Number(req.body.minCrash);
  const maxCrash = Number(req.body.maxCrash);

  if (
    !Number.isFinite(minCrash) ||
    !Number.isFinite(maxCrash) ||
    minCrash < 1.01 ||
    maxCrash <= minCrash ||
    maxCrash > 1000
  ) {
    return res.status(400).json({
      error: "محدوده ضرایب معتبر نیست."
    });
  }

  try {
    await pool.query(`
      INSERT INTO app_settings(key, value)
      VALUES ('minCrash', $1), ('maxCrash', $2)
      ON CONFLICT (key)
      DO UPDATE SET value = EXCLUDED.value
    `, [String(minCrash), String(maxCrash)]);

    res.json({ success: true, minCrash, maxCrash });
  } catch (error) {
    res.status(500).json({ error: "ذخیره تنظیمات ناموفق بود." });
  }
});

// ===============================
// ERROR HANDLER
// ===============================

app.use((err, req, res, next) => {
  console.error("Server error:", err);
  res.status(500).json({ error: "خطای داخلی سرور." });
});

// ===============================
// START SERVER
// ===============================

async function startServer() {
  try {
    await pool.query("SELECT 1");
    await initializeDatabase();
    await recoverUnfinishedRounds();
    await startRound();

    app.listen(PORT, "0.0.0.0", () => {
      console.log(`CRASH NEON is running on port ${PORT}`);
    });
  } catch (error) {
    console.error("CRASH NEON startup failed:", error);
    process.exit(1);
  }
}

startServer();
