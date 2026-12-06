require("dotenv").config();

const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const path = require("path");
const { Pool } = require("pg");
const { Resend } = require("resend");
const nodemailer = require("nodemailer");

const app = express();
const PORT = Number(process.env.PORT) || 5000;
const DATABASE_URL = process.env.DATABASE_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const ADMIN_USERNAME = process.env.ADMIN_USERNAME;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;
const RESEND_FROM_EMAIL = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";
const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

const GMAIL_USER = (process.env.GMAIL_USER || "").trim();
const GMAIL_APP_PASSWORD = (process.env.GMAIL_APP_PASSWORD || "").replace(/\s/g, "");
const gmailTransport = GMAIL_USER && GMAIL_APP_PASSWORD
  ? nodemailer.createTransport({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 20000
    })
  : null;

if (!DATABASE_URL || !SESSION_SECRET || !ADMIN_USERNAME || !ADMIN_PASSWORD) {
  throw new Error("متغیرهای محیطی DATABASE_URL، SESSION_SECRET، ADMIN_USERNAME و ADMIN_PASSWORD باید تنظیم شوند.");
}
if (ADMIN_PASSWORD.length < 8) {
  throw new Error("رمز مدیر باید حداقل ۸ کاراکتر باشد.");
}
if (SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET باید حداقل ۳۲ کاراکتر باشد.");
}

app.set("trust proxy", 1);
app.use(express.json({ limit: "20kb" }));

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 10000
});
pool.on("error", err => console.error("PostgreSQL idle connection error:", err.message));

app.get("/health", async (req, res) => {
  try {
    await pool.query("SELECT 1");
    res.status(200).json({ status: "ok", database: "ok" });
  } catch {
    res.status(503).json({ status: "error", database: "unavailable" });
  }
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
app.get("/", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.get("/admin", (req, res) => res.sendFile(path.join(__dirname, "public", "admin.html")));

const MIN_BET = 100000;
const MAX_BET = 1000000000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let game = {
  phase: "waiting",
  roundId: null,
  multiplier: 1,
  crashAt: null,
  startedAt: null,
  nextRoundScheduled: false,
  plannedCrash: null
};

function validEmail(value) {
  return typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}
function validPassword(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 100;
}
function requireUser(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: "ابتدا وارد حساب شوید." });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) return res.status(401).json({ error: "دسترسی مدیر لازم است." });
  next();
}
function regenerateSession(req, values) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => {
      if (err) return reject(err);
      Object.assign(req.session, values);
      req.session.save(saveErr => saveErr ? reject(saveErr) : resolve());
    });
  });
}
function emailCodeHash(email, code) {
  return crypto.createHmac("sha256", SESSION_SECRET).update(`${email}:${code}`).digest("hex");
}

async function sendVerificationEmail(email, code, purpose = "register") {
  const isReset = purpose === "reset";
  const subject = isReset ? "بازیابی رمز عبور CRASH NEON" : "کد تأیید CRASH NEON";
  const heading = isReset ? "کد بازیابی رمز عبور شما:" : "کد تأیید شما:";
  const note = isReset
    ? "این کد تا ۵ دقیقه معتبر است. اگر شما درخواست بازیابی نداده‌اید، این ایمیل را نادیده بگیرید."
    : "این کد تا ۵ دقیقه معتبر است.";
  const text = heading + " " + code + "\n" + note;
  const html = `
    <div dir="rtl" style="font-family:Arial,sans-serif">
      <h2>CRASH NEON</h2>
      <p>${heading}</p>
      <div style="font-size:30px;font-weight:bold;letter-spacing:8px">${code}</div>
      <p>${note}</p>
    </div>
  `;

  if (gmailTransport) {
    try {
      await gmailTransport.sendMail({
        from: `"CRASH NEON" <${GMAIL_USER}>`,
        to: email,
        subject,
        text,
        html
      });
      console.log(isReset ? "Password reset email sent with Gmail." : "Verification email sent with Gmail.");
      return;
    } catch (gmailError) {
      console.error("Gmail SMTP send failed:", gmailError.message);
      if (!resend) throw gmailError;
    }
  }

  if (resend) {
    const result = await resend.emails.send({
      from: RESEND_FROM_EMAIL,
      to: email,
      subject,
      text,
      html
    });
    if (result.error) throw result.error;
    console.log(isReset ? "Password reset email sent with Resend." : "Verification email sent with Resend.");
    return;
  }

  throw new Error("No email provider is configured.");
}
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
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(254);
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique
      ON users (LOWER(email)) WHERE email IS NOT NULL;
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

  // رمز ذخیره‌شده مدیر را در هر راه‌اندازی بازنویسی نکن.
  const adminHash = await bcrypt.hash(ADMIN_PASSWORD, 12);
  await pool.query(`
    INSERT INTO app_settings(key, value)
    VALUES ('admin_password_hash', $1)
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
  `, [adminHash]);
}

async function getSetting(key, fallback) {
  const r = await pool.query("SELECT value FROM app_settings WHERE key = $1", [key]);
  return r.rowCount ? r.rows[0].value : fallback;
}
async function getGameSettings() {
  const minCrash = Number(await getSetting("minCrash", "1.2"));
  const maxCrash = Number(await getSetting("maxCrash", "5"));
  return {
    minCrash: Number.isFinite(minCrash) ? minCrash : 1.2,
    maxCrash: Number.isFinite(maxCrash) ? maxCrash : 5
  };
}
async function getHistory() {
  const r = await pool.query(`
    SELECT id, crash_point FROM rounds
    WHERE status = 'crashed' ORDER BY id DESC LIMIT 20
  `);
  return r.rows.map(row => ({
    id: Number(row.id),
    multiplier: Number(row.crash_point),
    crashAt: Number(row.crash_point)
  }));
}
async function getMyBet(userId) {
  if (!game.roundId) return null;
  const r = await pool.query(`
    SELECT id, amount, auto_cashout, status, cashout_multiplier, payout
    FROM bets WHERE user_id = $1 AND round_id = $2
    ORDER BY id DESC LIMIT 1
  `, [userId, game.roundId]);
  if (!r.rowCount) return null;
  const b = r.rows[0];
  return {
    id: Number(b.id),
    amount: Number(b.amount),
    autoCashout: b.auto_cashout == null ? null : Number(b.auto_cashout),
    status: b.status,
    cashoutMultiplier: b.cashout_multiplier == null ? null : Number(b.cashout_multiplier),
    payout: Number(b.payout)
  };
}
async function getScheduledCrash() {
  const raw = await getSetting("scheduledCrash", "");
  if (!raw) return null;
  try {
    const v = JSON.parse(raw);
    if (!Number.isSafeInteger(Number(v.roundId)) || !Number.isFinite(Number(v.crashAt))) return null;
    return { roundId: Number(v.roundId), crashAt: Number(v.crashAt) };
  } catch {
    return null;
  }
}

// این snapshot فقط داده‌های عمومی بازی را برمی‌گرداند؛ ضریب برنامه‌ریزی‌شده محرمانه است.
let cachedHistory = [];
let cachedHistoryAt = 0;

async function gameSnapshot(userId) {
  let balance = 0;
  let myBet = null;
  let user = null;

  if (userId) {
    const r = await pool.query("SELECT id, username, balance FROM users WHERE id = $1", [userId]);
    if (r.rowCount) {
      const row = r.rows[0];
      balance = Number(row.balance);
      user = { id: Number(row.id), username: row.username, balance, coins: balance };
      myBet = await getMyBet(userId);
    }
  }

  if (Date.now() - cachedHistoryAt > 3000) {
    try {
      cachedHistory = await getHistory();
      cachedHistoryAt = Date.now();
    } catch (err) {
      console.error("Game history unavailable:", err.message);
    }
  }

  return {
    phase: game.phase,
    roundId: game.roundId,
    multiplier: game.multiplier,
    startedAt: game.startedAt,
    serverNow: Date.now(),
    startsAt: game.startsAt,
    nextRoundAt: game.nextRoundAt,
    history: cachedHistory,
    myBet,
    balance,
    user
  };
}
async function startRound() {
  if (game.roundId && ["waiting", "running"].includes(game.phase)) return;
  const settings = await getGameSettings();
  if (
    !Number.isFinite(settings.minCrash) ||
    !Number.isFinite(settings.maxCrash) ||
    settings.minCrash < 1.01 ||
    settings.maxCrash <= settings.minCrash ||
    settings.maxCrash > 1000
  ) throw new Error("تنظیمات ضریب بازی معتبر نیست.");

  const created = await pool.query(`
    INSERT INTO rounds (crash_point, status) VALUES (1.01, 'waiting') RETURNING id
  `);
  const roundId = Number(created.rows[0].id);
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
    phase: "waiting", roundId, multiplier: 1, crashAt,
    startedAt: null, startsAt: Date.now() + 5000, nextRoundAt: null, nextRoundScheduled: false, plannedCrash
  };
  setTimeout(() => retryBeginRound(roundId), 5000);
}

async function retryBeginRound(roundId) {
  if (game.roundId !== roundId || game.phase !== "waiting") return;

  try {
    await beginRound();
  } catch (err) {
    console.error("beginRound failed; retrying in 5 seconds:", err.message);
    if (game.roundId === roundId && game.phase === "waiting") {
      setTimeout(() => retryBeginRound(roundId), 5000);
    }
  }
}
async function retryStartRound(previousRoundId) {
  if (game.roundId !== previousRoundId || game.phase !== "crashed") return;

  try {
    await startRound();
  } catch (err) {
    console.error("Next round error; retrying in 5 seconds:", err.message);
    if (game.roundId === previousRoundId && game.phase === "crashed") {
      setTimeout(() => retryStartRound(previousRoundId), 5000);
    }
  }
}
async function cashoutBet(betId, userId, multiplier, roundId) {
  let client;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    const round = await client.query(`
      SELECT id, status, crash_point FROM rounds WHERE id = $1 FOR UPDATE
    `, [roundId]);
    if (
      !round.rowCount || round.rows[0].status !== "running" ||
      game.roundId !== roundId || game.phase !== "running"
    ) throw new Error("این دور دیگر فعال نیست.");

    const crashPoint = Number(round.rows[0].crash_point);
    const current = Number(game.multiplier);
    if (
      !Number.isFinite(multiplier) || multiplier < 1 ||
      multiplier > current || current >= crashPoint
    ) throw new Error("مهلت برداشت به پایان رسیده است.");

    const betResult = await client.query(`
      SELECT id, amount, status FROM bets
      WHERE id = $1 AND user_id = $2 AND round_id = $3 FOR UPDATE
    `, [betId, userId, roundId]);
    if (!betResult.rowCount || betResult.rows[0].status !== "active") {
      throw new Error("شرط فعال پیدا نشد.");
    }

    const payout = Math.floor(Number(betResult.rows[0].amount) * multiplier);
    const changed = await client.query(`
      UPDATE bets SET status = 'cashed_out', cashout_multiplier = $1, payout = $2
      WHERE id = $3 AND status = 'active' RETURNING id
    `, [multiplier, payout, betId]);
    if (!changed.rowCount) throw new Error("برداشت انجام نشد.");

    const user = await client.query(`
      UPDATE users SET balance = balance + $1 WHERE id = $2 RETURNING balance
    `, [payout, userId]);
    if (!user.rowCount) throw new Error("کاربر پیدا نشد.");
    const balance = Number(user.rows[0].balance);

    await client.query(`
      INSERT INTO ledger(user_id, type, note, amount, balance_after)
      VALUES ($1, 'cashout', $2, $3, $4)
    `, [userId, `برداشت در ضریب ${multiplier}`, payout, balance]);

    await client.query("COMMIT");
    return { payout, balance, multiplier };
  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (client) client.release();
  }
}

async function finishRound(roundId) {
  let client;
  let finished = false;

  try {
    client = await pool.connect();
    await client.query("BEGIN");

    const round = await client.query(`
      SELECT id, status, crash_point
      FROM rounds
      WHERE id = $1
      FOR UPDATE
    `, [roundId]);

    if (!round.rowCount || round.rows[0].status !== "running") {
      await client.query("COMMIT");
      return false;
    }

    const crashPoint = Number(round.rows[0].crash_point);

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
    finished = true;

    if (game.roundId === roundId) {
      game.phase = "crashed";
      game.multiplier = crashPoint;

      if (!game.nextRoundScheduled) {
        game.nextRoundScheduled = true;

        game.nextRoundAt = Date.now() + 3000;
        setTimeout(() => retryStartRound(roundId), 3000)
      }
    }

    return finished;

  } catch (err) {
    if (client) await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    if (client) client.release();
  }
}


let autoCashoutBusy = false;
let finishingRoundId = null;

async function gameTick() {
  const roundId = game.roundId;

  if (game.phase !== "running" || !roundId || !game.startedAt) {
    return;
  }

  const elapsed = Math.max(0, Date.now() - game.startedAt);
  const currentMultiplier = Number(Math.exp(elapsed / 10000).toFixed(2));

  if (currentMultiplier >= game.crashAt) {
    game.multiplier = game.crashAt;
    let retryDelay = 200;

    if (finishingRoundId !== roundId) {
      finishingRoundId = roundId;
      try {
        await finishRound(roundId);
      } catch (err) {
        console.error("Finish round error:", err.message);
        retryDelay = 3000;
      } finally {
        if (finishingRoundId === roundId) finishingRoundId = null;
      }
    }

    if (game.phase === "running" && game.roundId === roundId) {
      setTimeout(() => gameTick().catch(err => console.error("Game tick:", err.message)), retryDelay);
    }
    return;
  }

  game.multiplier = currentMultiplier;

  // زمان‌بندی ضریب مستقل از پاسخ دیتابیس است.
  setTimeout(() => {
    gameTick().catch(err => console.error("Game tick:", err.message));
  }, 200);

  if (autoCashoutBusy) return;

  autoCashoutBusy = true;
  try {
    const automaticBets = await pool.query(`
      SELECT id, user_id, auto_cashout
      FROM bets
      WHERE round_id = $1
        AND status = 'active'
        AND auto_cashout IS NOT NULL
        AND auto_cashout <= $2
      ORDER BY id ASC
    `, [roundId, currentMultiplier]);

    for (const bet of automaticBets.rows) {
      if (game.phase !== "running" || game.roundId !== roundId) return;

      try {
        await cashoutBet(
          Number(bet.id),
          Number(bet.user_id),
          Number(bet.auto_cashout),
          roundId
        );
      } catch (err) {
        console.error("Automatic cashout:", err.message);
      }
    }
  } catch (err) {
    console.error("Automatic bets query:", err.message);
  } finally {
    autoCashoutBusy = false;
  }
}
async function beginRound() {
  const roundId = game.roundId;

  if (!roundId || game.phase !== "waiting") {
    return;
  }

  const result = await pool.query(`
    UPDATE rounds
    SET status = 'running', started_at = NOW()
    WHERE id = $1 AND status = 'waiting'
    RETURNING started_at
  `, [roundId]);

  if (!result.rowCount) {
    return;
  }

  game.phase = "running";
  game.startsAt = null;
  game.nextRoundAt = null;
  game.multiplier = 1;
  game.startedAt = new Date(result.rows[0].started_at).getTime();

  console.log("Round started:", roundId);

  gameTick();
}


async function recoverUnfinishedRounds() {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const activeBets = await client.query(`
      SELECT b.id, b.user_id, b.amount
      FROM bets b
      JOIN rounds r ON r.id = b.round_id
      WHERE b.status = 'active'
        AND r.status IN ('waiting', 'running')
      FOR UPDATE OF b
    `);

    for (const bet of activeBets.rows) {
      const refund = Number(bet.amount);

      const user = await client.query(`
        UPDATE users
        SET balance = balance + $1
        WHERE id = $2
        RETURNING balance
      `, [refund, bet.user_id]);

      if (user.rowCount) {
        await client.query(`
          INSERT INTO ledger(
            user_id, type, note, amount, balance_after
          )
          VALUES (
            $1, 'refund', 'بازگشت شرط دور ناتمام', $2, $3
          )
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
      WHERE status = 'active'
        AND round_id IN (
          SELECT id FROM rounds
          WHERE status IN ('waiting', 'running')
        )
    `);

    await client.query(`
      UPDATE rounds
      SET status = 'cancelled', ended_at = NOW()
      WHERE status IN ('waiting', 'running')
    `);

    await client.query("COMMIT");

    console.log("Unfinished rounds recovered.");

  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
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

    if (!gmailTransport && !resend) {
      return res.status(503).json({
        error: "سرویس ارسال ایمیل تنظیم نشده است. تنظیمات Gmail یا Resend را بررسی کنید."
      });
    }

    const exists = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1)",
      [email]
    );

    if (exists.rowCount) {
      return res.status(409).json({
        error: "این ایمیل قبلاً ثبت شده است. از بخش ورود استفاده کنید."
      });
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const hash = emailCodeHash(email, code);
    const passwordHash = await bcrypt.hash(password, 12);

    const saved = await pool.query(`
      INSERT INTO email_verifications
        (email, code_hash, purpose, payload, expires_at, attempts, last_sent_at)
      VALUES ($1, $2, 'register', $3::jsonb,
        NOW() + INTERVAL '5 minutes', 0, NOW())
      ON CONFLICT (email) DO UPDATE SET
        code_hash = EXCLUDED.code_hash,
        purpose = EXCLUDED.purpose,
        payload = EXCLUDED.payload,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        last_sent_at = NOW()
      WHERE email_verifications.last_sent_at
        <= NOW() - INTERVAL '60 seconds'
      RETURNING email
    `, [email, hash, JSON.stringify({ passwordHash })]);

    if (!saved.rowCount) {
      return res.status(429).json({
        error: "برای ارسال دوباره کد، یک دقیقه صبر کنید."
      });
    }

    try {
      await sendVerificationEmail(email, code);
    } catch (err) {
      console.error("Verification email delivery failed:", err.message);

      await pool.query(
        "DELETE FROM email_verifications WHERE email = $1 AND code_hash = $2",
        [email, hash]
      );

      return res.status(502).json({
        error: "ارسال ایمیل انجام نشد. تنظیمات Gmail یا Resend را بررسی کنید."
      });
    }

    return res.json({ success: true });

  } catch (err) {
    console.error("Email code send error:", err);
    return res.status(500).json({
      error: "خطا در ارسال کد تأیید."
    });
  }
});
     
app.post("/api/email/verify", async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const code = String(req.body.code || "").trim();
  if (!validEmail(email) || !/^\d{6}$/.test(code)) {
    return res.status(400).json({ error: "ایمیل یا کد تأیید نامعتبر است." });
  }

  const client = await pool.connect();
  let open = false;
  try {
    await client.query("BEGIN");
    open = true;
    const found = await client.query(`
      SELECT code_hash, payload, expires_at, attempts
      FROM email_verifications
      WHERE email = $1 AND purpose = 'register' FOR UPDATE
    `, [email]);
    if (!found.rowCount) {
      await client.query("ROLLBACK"); open = false;
      return res.status(400).json({ error: "کد تأیید پیدا نشد؛ دوباره درخواست کد بدهید." });
    }
    const row = found.rows[0];
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
      await client.query("COMMIT"); open = false;
      return res.status(400).json({ error: "اعتبار کد تمام شده است؛ کد جدید بگیرید." });
    }
    if (Number(row.attempts) >= 5) {
      await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
      await client.query("COMMIT"); open = false;
      return res.status(429).json({ error: "تعداد تلاش‌ها بیش از حد مجاز است؛ کد جدید بگیرید." });
    }

    const expected = Buffer.from(row.code_hash, "hex");
    const submitted = Buffer.from(emailCodeHash(email, code), "hex");
    const valid = expected.length === submitted.length && crypto.timingSafeEqual(expected, submitted);
    if (!valid) {
      const attempt = await client.query(`
        UPDATE email_verifications SET attempts = attempts + 1
        WHERE email = $1 RETURNING attempts
      `, [email]);
      if (Number(attempt.rows[0].attempts) >= 5) {
        await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
      }
      await client.query("COMMIT"); open = false;
      return res.status(400).json({ error: "کد تأیید اشتباه است." });
    }

    const passwordHash = row.payload && row.payload.passwordHash;
    if (typeof passwordHash !== "string" || !passwordHash.startsWith("$2")) {
      throw new Error("اطلاعات ثبت‌نام معتبر نیست؛ دوباره ثبت‌نام کنید.");
    }
    const username = "email_" + crypto.randomBytes(8).toString("hex");
    const created = await client.query(`
      INSERT INTO users(username, email, password_hash, balance)
      VALUES ($1, $2, $3, 0)
      RETURNING id, username, balance
    `, [username, email, passwordHash]);
    await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
    await client.query("COMMIT"); open = false;
    res.json({
      success: true,
      message: "حساب شما ساخته شد. حالا با ایمیل و رمز عبور وارد شوید.",
      user: {
        id: Number(created.rows[0].id),
        username: created.rows[0].username,
        balance: Number(created.rows[0].balance),
        coins: Number(created.rows[0].balance)
      }
    });
  } catch (err) {
    if (open) await client.query("ROLLBACK").catch(() => {});
    if (err.code === "23505") return res.status(409).json({ error: "این ایمیل قبلاً ثبت شده است." });
    console.error("Email verification error:", err);
    res.status(500).json({ error: "تأیید ایمیل ناموفق بود." });
  } finally {
    client.release();
  }
});

// ثبت‌نام قدیمی غیرفعال است؛ مسیر جدید از طریق کد ایمیل انجام می‌شود.

app.post("/api/password/forgot", async (req, res) => {
  const email = typeof req.body.email === "string"
    ? req.body.email.trim().toLowerCase() : "";

  if (!validEmail(email)) {
    return res.status(400).json({ error: "Invalid email address." });
  }

  try {
    if (!gmailTransport && !resend) {
      return res.status(503).json({ error: "Email service is unavailable." });
    }

    const user = await pool.query(
      "SELECT id FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1",
      [email]
    );

    if (user.rowCount) {
      const code = String(crypto.randomInt(100000, 1000000));
      const hash = emailCodeHash(email, code);

      const saved = await pool.query(`
        INSERT INTO email_verifications
          (email, code_hash, purpose, payload, expires_at, attempts, last_sent_at)
        VALUES ($1, $2, 'reset', NULL, NOW() + INTERVAL '5 minutes', 0, NOW())
        ON CONFLICT (email) DO UPDATE SET
          code_hash = EXCLUDED.code_hash,
          purpose = 'reset',
          payload = NULL,
          expires_at = EXCLUDED.expires_at,
          attempts = 0,
          last_sent_at = NOW()
        WHERE email_verifications.last_sent_at <= NOW() - INTERVAL '60 seconds'
        RETURNING email
      `, [email, hash]);

      if (saved.rowCount) {
        try {
          await sendVerificationEmail(email, code, "reset");
        } catch (mailError) {
          console.error("Password reset email failed:", mailError.message);
          await pool.query(
            "DELETE FROM email_verifications WHERE email = $1 AND code_hash = $2",
            [email, hash]
          );
        }
      }
    }

    return res.json({
      success: true,
      message: "If the account exists, a recovery code will be sent to its email."
    });
  } catch (err) {
    console.error("Password recovery request error:", err);
    return res.status(500).json({ error: "Password recovery request failed." });
  }
});

app.post("/api/password/reset", async (req, res) => {
  const email = typeof req.body.email === "string"
    ? req.body.email.trim().toLowerCase() : "";
  const code = String(req.body.code || "").trim();
  const newPassword = req.body.newPassword;

  if (!validEmail(email) || !/^\d{6}$/.test(code) || !validPassword(newPassword)) {
    return res.status(400).json({ error: "Invalid email, code, or password." });
  }

  const client = await pool.connect();
  let open = false;

  try {
    await client.query("BEGIN");
    open = true;

    const found = await client.query(`
      SELECT code_hash, expires_at, attempts
      FROM email_verifications
      WHERE email = $1 AND purpose = 'reset'
      FOR UPDATE
    `, [email]);

    if (!found.rowCount) {
      await client.query("ROLLBACK");
      open = false;
      return res.status(400).json({ error: "Invalid or expired recovery code." });
    }

    const row = found.rows[0];

    if (new Date(row.expires_at).getTime() <= Date.now() || Number(row.attempts) >= 5) {
      await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
      await client.query("COMMIT");
      open = false;
      return res.status(400).json({ error: "Invalid or expired recovery code." });
    }

    const expected = Buffer.from(row.code_hash, "hex");
    const submitted = Buffer.from(emailCodeHash(email, code), "hex");
    const valid = expected.length === submitted.length &&
      crypto.timingSafeEqual(expected, submitted);

    if (!valid) {
      await client.query(
        "UPDATE email_verifications SET attempts = attempts + 1 WHERE email = $1",
        [email]
      );
      await client.query("COMMIT");
      open = false;
      return res.status(400).json({ error: "Invalid or expired recovery code." });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    const updated = await client.query(
      "UPDATE users SET password_hash = $1 WHERE LOWER(email) = LOWER($2) RETURNING id",
      [passwordHash, email]
    );

    await client.query("DELETE FROM email_verifications WHERE email = $1", [email]);
    await client.query("COMMIT");
    open = false;

    if (!updated.rowCount) {
      return res.status(400).json({ error: "Invalid or expired recovery code." });
    }

    return res.json({ success: true, message: "Password updated successfully." });
  } catch (err) {
    if (open) await client.query("ROLLBACK").catch(() => {});
    console.error("Password reset error:", err);
    return res.status(500).json({ error: "Password reset failed." });
  } finally {
    client.release();
  }
});

app.post("/api/register", (req, res) => {
  res.status(410).json({
    success: false,
    error: "ثبت‌نام با نام کاربری غیرفعال است. لطفاً از ثبت‌نام با ایمیل استفاده کنید."
  });
});

app.post("/api/login", async (req, res) => {
  try {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = req.body.password;
    if (!validEmail(email) || typeof password !== "string" || password.length > 100) {
      return res.status(400).json({ error: "ایمیل یا رمز عبور نامعتبر است." });
    }
    const result = await pool.query(`
      SELECT id, username, password_hash, balance
      FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1
    `, [email]);
    if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) {
      return res.status(401).json({ error: "ایمیل یا رمز عبور اشتباه است." });
    }
    const user = result.rows[0];
    await pool.query("UPDATE users SET last_seen = NOW() WHERE id = $1", [user.id]);
    await regenerateSession(req, { userId: Number(user.id) });
    res.json({
      success: true,
      user: {
        id: Number(user.id),
        username: user.username,
        balance: Number(user.balance),
        coins: Number(user.balance)
      }
    });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ error: "خطا در ورود." });
  }
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: "خروج ناموفق بود." });
    res.clearCookie("crash_neon_session");
    res.json({ success: true });
  });
});

app.get("/api/me", requireUser, async (req, res) => {
  try {
    const r = await pool.query("SELECT id, username, balance FROM users WHERE id = $1", [req.session.userId]);
    if (!r.rowCount) return res.status(401).json({ error: "حساب پیدا نشد." });
    const u = r.rows[0];
    await pool.query("UPDATE users SET last_seen = NOW() WHERE id = $1", [u.id]);
    res.json({ user: { id: Number(u.id), username: u.username, balance: Number(u.balance), coins: Number(u.balance) } });
  } catch (err) {
    console.error("me:", err);
    res.status(500).json({ error: "خطا در دریافت حساب." });
  }
});


app.get("/api/profile", requireUser, async (req, res) => {
  try {
    const userId = req.session.userId;

    const userResult = await pool.query(
      "SELECT id, username, email, balance, created_at FROM users WHERE id = $1",
      [userId]
    );

    if (!userResult.rowCount) {
      return res.status(404).json({ error: "حساب پیدا نشد." });
    }

    const statsResult = await pool.query(`
      SELECT
        (COUNT(*) FILTER (WHERE status IN ('cashed_out', 'lost')))::int AS games_played,
        (COUNT(*) FILTER (WHERE status = 'cashed_out'))::int AS wins,
        (COUNT(*) FILTER (WHERE status = 'lost'))::int AS losses,
        COALESCE(SUM(amount) FILTER (WHERE status IN ('cashed_out', 'lost')), 0) AS total_wagered,
        COALESCE(SUM(payout) FILTER (WHERE status = 'cashed_out'), 0) AS total_payout,
        COALESCE(MAX(cashout_multiplier) FILTER (WHERE status = 'cashed_out'), 0) AS best_multiplier
      FROM bets
      WHERE user_id = $1
    `, [userId]);

    const recentResult = await pool.query(`
      SELECT
        b.id, b.round_id, b.amount, b.status,
        b.cashout_multiplier, b.payout, b.created_at,
        r.crash_point
      FROM bets b
      LEFT JOIN rounds r ON r.id = b.round_id
      WHERE b.user_id = $1
        AND b.status IN ('cashed_out', 'lost')
      ORDER BY b.created_at DESC, b.id DESC
      LIMIT 10
    `, [userId]);

    const u = userResult.rows[0];
    const s = statsResult.rows[0];

    res.json({
      user: {
        id: Number(u.id),
        username: u.username,
        email: u.email || null,
        balance: Number(u.balance),
        coins: Number(u.balance),
        joinedAt: u.created_at
      },
      stats: {
        gamesPlayed: Number(s.games_played),
        wins: Number(s.wins),
        losses: Number(s.losses),
        totalWagered: Number(s.total_wagered),
        totalPayout: Number(s.total_payout),
        bestMultiplier: Number(s.best_multiplier)
      },
      recentGames: recentResult.rows.map(b => ({
        id: Number(b.id),
        roundId: Number(b.round_id),
        amount: Number(b.amount),
        status: b.status,
        multiplier: b.cashout_multiplier == null ? null : Number(b.cashout_multiplier),
        payout: Number(b.payout),
        crashPoint: b.crash_point == null ? null : Number(b.crash_point),
        createdAt: b.created_at
      }))
    });
  } catch (err) {
    console.error("profile:", err);
    res.status(500).json({ error: "خطا در دریافت پروفایل." });
  }
});

// ---------------- GAME API ----------------

app.get("/api/game", async (req, res) => {
  try {
    res.json(await gameSnapshot(req.session.userId));
  } catch (err) {
    console.error("game snapshot:", err);
    res.status(500).json({ error: "خطا در دریافت بازی." });
  }
});

app.post("/api/bet", requireUser, async (req, res) => {
  const amount = Number(req.body.amount);
  const autoCashout = req.body.autoCashout == null || req.body.autoCashout === ""
    ? null : Number(req.body.autoCashout);
  if (!Number.isSafeInteger(amount) || amount < MIN_BET || amount > MAX_BET) {
    return res.status(400).json({ error: "مبلغ شرط معتبر نیست." });
  }
  if (autoCashout !== null && (!Number.isFinite(autoCashout) || autoCashout < 1.01 || autoCashout > 1000)) {
    return res.status(400).json({ error: "ضریب برداشت خودکار معتبر نیست." });
  }
  if (game.phase !== "waiting" || !game.roundId) {
    return res.status(400).json({ error: "ثبت شرط فقط قبل از شروع دور ممکن است." });
  }

  let client;
  let open = false;
  try {
    client = await pool.connect();
    const roundId = game.roundId;
    await client.query("BEGIN"); open = true;
    const round = await client.query("SELECT id, status FROM rounds WHERE id = $1 FOR UPDATE", [roundId]);
    if (!round.rowCount || round.rows[0].status !== "waiting" || game.phase !== "waiting" || game.roundId !== roundId) {
      throw new Error("مهلت ثبت شرط تمام شده است.");
    }
    const user = await client.query("SELECT balance FROM users WHERE id = $1 FOR UPDATE", [req.session.userId]);
    if (!user.rowCount) throw new Error("کاربر پیدا نشد.");
    if (Number(user.rows[0].balance) < amount) throw new Error("موجودی کافی نیست.");
    const existing = await client.query("SELECT id FROM bets WHERE user_id = $1 AND round_id = $2", [req.session.userId, roundId]);
    if (existing.rowCount) throw new Error("برای این دور قبلاً شرط ثبت کرده‌اید.");

    const updated = await client.query("UPDATE users SET balance = balance - $1 WHERE id = $2 RETURNING balance", [amount, req.session.userId]);
    await client.query(`
      INSERT INTO bets(user_id, round_id, amount, auto_cashout, status)
      VALUES ($1, $2, $3, $4, 'active')
    `, [req.session.userId, roundId, amount, autoCashout]);
    await client.query(`
      INSERT INTO ledger(user_id, type, note, amount, balance_after)
      VALUES ($1, 'bet', 'ثبت شرط بازی', $2, $3)
    `, [req.session.userId, amount, Number(updated.rows[0].balance)]);
    await client.query("COMMIT"); open = false;
    res.json({ success: true, balance: Number(updated.rows[0].balance) });
  } catch (err) {
    if (open) await client.query("ROLLBACK").catch(() => {});
    console.error("Bet error:", err);
    res.status(400).json({ error: err.message || "ثبت شرط ناموفق بود." });
  } finally {
    if (client) client.release();
  }
});

app.post("/api/cashout", requireUser, async (req, res) => {
  try {
    if (game.phase !== "running" || !game.roundId) {
      return res.status(400).json({ error: "در حال حاضر امکان برداشت وجود ندارد." });
    }
    const roundId = game.roundId;
    const bet = await getMyBet(req.session.userId);
    if (!bet || bet.status !== "active") return res.status(400).json({ error: "شرط فعالی برای برداشت ندارید." });
    const result = await cashoutBet(bet.id, req.session.userId, game.multiplier, roundId);
    res.json({
      success: true,
      payout: result.payout,
      reward: result.payout,
      balance: result.balance,
      multiplier: result.multiplier
    });
  } catch (err) {
    res.status(400).json({ error: err.message || "برداشت ناموفق بود." });
  }
});

// ---------------- ONLINE USERS ----------------

app.post("/api/heartbeat", requireUser, async (req, res) => {
  try {
    await pool.query("UPDATE users SET last_seen = NOW() WHERE id = $1", [req.session.userId]);
    const r = await pool.query("SELECT COUNT(*) AS count FROM users WHERE last_seen > NOW() - INTERVAL '60 seconds'");
    res.json({ success: true, count: Number(r.rows[0].count) });
  } catch (err) {
    res.status(500).json({ error: "خطا در وضعیت کاربران." });
  }
});
app.get("/api/online-users", async (req, res) => {
  try {
    const r = await pool.query("SELECT COUNT(*) AS count FROM users WHERE last_seen > NOW() - INTERVAL '60 seconds'");
    res.json({ count: Number(r.rows[0].count) });
  } catch {
    res.status(500).json({ error: "خطا در شمارش کاربران." });
  }
});

// ---------------- ADMIN AUTH ----------------

app.post("/api/admin/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    if (typeof username !== "string" || typeof password !== "string" || username !== ADMIN_USERNAME) {
      return res.status(401).json({ error: "اطلاعات مدیر اشتباه است." });
    }
    const hash = await getSetting("admin_password_hash", "");
    if (!hash || !(await bcrypt.compare(password, hash))) {
      return res.status(401).json({ error: "اطلاعات مدیر اشتباه است." });
    }
    await regenerateSession(req, { isAdmin: true });
    res.json({ success: true });
  } catch (err) {
    console.error("Admin login:", err);
    res.status(500).json({ error: "خطا در ورود مدیر." });
  }
});
app.get("/api/admin/me", requireAdmin, (req, res) => res.json({ success: true }));
app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy(err => {
    if (err) return res.status(500).json({ error: "خروج ناموفق بود." });
    res.clearCookie("crash_neon_session");
    res.json({ success: true });
  });
});

// ---------------- ADMIN DASHBOARD ----------------

app.get("/api/admin/data", requireAdmin, async (req, res) => {
  try {
    const [users, ledger, rounds, settings, scheduledCrash, stats] = await Promise.all([
      pool.query("SELECT id, username, balance, created_at FROM users ORDER BY id DESC LIMIT 500"),
      pool.query(`
        SELECT l.id, u.username, l.type, l.note, l.amount, l.balance_after, l.created_at
        FROM ledger l LEFT JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 100
      `),
      pool.query("SELECT id, crash_point, status, created_at FROM rounds ORDER BY id DESC LIMIT 50"),
      getGameSettings(),
      getScheduledCrash(),
      pool.query(`
        SELECT
          (SELECT COUNT(*) FROM users) AS users,
          (SELECT COALESCE(SUM(balance), 0) FROM users) AS balance,
          (SELECT COUNT(*) FROM rounds) AS rounds,
          (SELECT COUNT(*) FROM users WHERE last_seen > NOW() - INTERVAL '60 seconds') AS online
      `)
    ]);
    res.json({
      users: users.rows.map(u => ({ ...u, id: Number(u.id), balance: Number(u.balance), coins: Number(u.balance) })),
      ledger: ledger.rows.map(l => ({ ...l, id: Number(l.id), amount: Number(l.amount), balance_after: Number(l.balance_after) })),
      rounds: rounds.rows.map(r => ({ ...r, id: Number(r.id), crash_point: Number(r.crash_point) })),
      stats: {
        users: Number(stats.rows[0].users),
        balance: Number(stats.rows[0].balance),
        rounds: Number(stats.rows[0].rounds),
        online: Number(stats.rows[0].online)
      },
      settings: { minCrash: settings.minCrash, maxCrash: settings.maxCrash },
      scheduledCrash,
      currentRoundId: game.roundId
    });
  } catch (err) {
    console.error("Admin data:", err);
    res.status(500).json({ error: "خطا در دریافت اطلاعات مدیریت." });
  }
});

app.get("/api/admin/users", requireAdmin, async (req, res) => {
  try {
    const search = String(req.query.search || "").slice(0, 24);
    const r = await pool.query(`
      SELECT id, username, balance, created_at FROM users
      WHERE username ILIKE $1 ORDER BY id DESC LIMIT 100
    `, [`%${search}%`]);
    res.json({ users: r.rows.map(u => ({ ...u, id: Number(u.id), balance: Number(u.balance) })) });
  } catch {
    res.status(500).json({ error: "خطا در جست‌وجوی کاربران." });
  }
});

app.post("/api/admin/coins", requireAdmin, async (req, res) => {
  const userId = Number(req.body.userId);
  const amount = Number(req.body.amount);
  if (!Number.isSafeInteger(userId) || userId < 1 ||
      !Number.isSafeInteger(amount) || amount === 0 || Math.abs(amount) > MAX_BET) {
    return res.status(400).json({ error: "مبلغ یا کاربر معتبر نیست." });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const r = await client.query(`
      UPDATE users SET balance = balance + $1
      WHERE id = $2 AND balance + $1 >= 0 RETURNING balance
    `, [amount, userId]);
    if (!r.rowCount) throw new Error("کاربر پیدا نشد یا موجودی کافی نیست.");
    const balance = Number(r.rows[0].balance);
    await client.query(`
      INSERT INTO ledger(user_id, type, note, amount, balance_after)
      VALUES ($1, 'admin_adjustment', 'تغییر موجودی توسط مدیر', $2, $3)
    `, [userId, amount, balance]);
    await client.query("COMMIT");
    res.json({ success: true, balance });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    res.status(400).json({ error: err.message || "تغییر موجودی ناموفق بود." });
  } finally {
    client.release();
  }
});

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
      INSERT INTO app_settings(key, value) VALUES ('scheduledCrash', $1)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [JSON.stringify(scheduledCrash)]);
    res.json({ success: true, scheduledCrash });
  } catch (err) {
    console.error("Schedule crash:", err);
    res.status(500).json({ error: "ثبت نتیجه برنامه‌ریزی‌شده ناموفق بود." });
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
  } catch (err) {
    console.error("Clear scheduled crash:", err);
    res.status(500).json({ error: "لغو نتیجه برنامه‌ریزی‌شده ناموفق بود." });
  }
});

app.post("/api/admin/settings", requireAdmin, async (req, res) => {
  const minCrash = Number(req.body.minCrash);
  const maxCrash = Number(req.body.maxCrash);
  if (!Number.isFinite(minCrash) || !Number.isFinite(maxCrash) ||
      minCrash < 1.01 || maxCrash <= minCrash || maxCrash > 1000) {
    return res.status(400).json({ error: "محدوده ضرایب معتبر نیست." });
  }
  try {
    await pool.query(`
      INSERT INTO app_settings(key, value) VALUES ('minCrash', $1), ('maxCrash', $2)
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
    `, [String(minCrash), String(maxCrash)]);
    res.json({ success: true, minCrash, maxCrash });
  } catch (err) {
    console.error("Save settings:", err);
    res.status(500).json({ error: "ذخیره تنظیمات ناموفق بود." });
  }
});

// ---------------- ERROR HANDLER ----------------

app.use((err, req, res, next) => {
  console.error("Server error:", err);
    if (res.headersSent) return next(err);
  res.status(500).json({ error: "خطای داخلی سرور." });
});

// ---------------- START SERVER ----------------

app.listen(PORT, "0.0.0.0", () => {
  console.log(`CRASH NEON is running on port ${PORT}`);
});

async function startServer() {
  while (true) {
    try {
      console.log("Connecting to database...");
      await pool.query("SELECT 1");
      await initializeDatabase();
      await recoverUnfinishedRounds();
      await startRound();
      console.log("CRASH NEON database and game are ready.");
      return;
    } catch (err) {
      console.error("CRASH NEON startup error:", err.message);
      console.log("Retrying startup in 5 seconds...");
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}
startServer();
