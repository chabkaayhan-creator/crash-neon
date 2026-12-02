
require("dotenv").config();

const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();

app.disable("x-powered-by");
app.use(express.json({ limit: "10kb" }));

const DB_FILE = path.join(__dirname, "db.json");
const MIN_BET_RIAL = 100000;
const ONLINE_TIMEOUT_MS = 45000;
const PORT = Number(process.env.PORT) || 5000;

if (!process.env.ADMIN_USERNAME || !process.env.ADMIN_PASSWORD) {
  throw new Error("ADMIN_USERNAME و ADMIN_PASSWORD باید تنظیم شوند.");
}

if (!process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET تنظیم نشده است.");
}

if (process.env.ADMIN_PASSWORD.length < 8) {
  throw new Error("رمز مدیر باید حداقل ۸ کاراکتر باشد.");
}

// محدودیت تلاش‌ها
function createRateLimiter(maxAttempts = 10, windowMs = 900000, useUsername = false) {
  const attempts = new Map();

  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const username = useUsername
      ? String(req.body?.username || "").trim().toLowerCase()
      : "";

    const key = useUsername ? `${ip}:${username}` : ip;
    const now = Date.now();

    let record = attempts.get(key);

    if (!record || now - record.start >= windowMs) {
      record = { start: now, count: 0 };
    }

    if (record.count >= maxAttempts) {
      const remaining = Math.ceil(
        (windowMs - (now - record.start)) / 1000
      );

      res.set("Retry-After", String(remaining));

      return res.status(429).json({
        error: "تعداد تلاش‌ها زیاد است. بعداً دوباره امتحان کن."
      });
    }

    record.count++;
    attempts.set(key, record);

    if (attempts.size > 5000) {
      for (const [savedKey, savedRecord] of attempts) {
        if (now - savedRecord.start >= windowMs) {
          attempts.delete(savedKey);
        }
      }
    }

    next();
  };
}

const loginLimiter = createRateLimiter(10, 900000, true);
const registerLimiter = createRateLimiter(10, 900000);
const adminLoginLimiter = createRateLimiter(10, 900000, true);

// نشست‌ها
app.use(session({
  name: "crashneon.sid",
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 24 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, "public")));

// دیتابیس
function loadDB() {
  if (!fs.existsSync(DB_FILE)) {
    throw new Error(
      "فایل db.json پیدا نشد. برای جلوگیری از حذف اطلاعات، سرور متوقف شد."
    );
  }

  let loaded;

  try {
    loaded = JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
  } catch (error) {
    throw new Error(
      "فایل db.json قابل خواندن نیست. قبل از ادامه از اطلاعات پشتیبان بگیر."
    );
  }

  if (
    !loaded ||
    typeof loaded !== "object" ||
    !Array.isArray(loaded.users) ||
    !Array.isArray(loaded.ledger) ||
    !Array.isArray(loaded.rounds)
  ) {
    throw new Error("ساختار db.json معتبر نیست.");
  }

  if (!loaded.settings || typeof loaded.settings !== "object") {
    loaded.settings = { minCrash: 1.2, maxCrash: 5 };
  }

  if (!Object.prototype.hasOwnProperty.call(loaded, "scheduledCrash")) {
    loaded.scheduledCrash = null;
  }

  if (!Number.isSafeInteger(Number(loaded.currentRoundId || 0))) {
    throw new Error("شماره دور فعلی در دیتابیس معتبر نیست.");
  }

  for (const user of loaded.users) {
    if (
      !user ||
      typeof user.id !== "string" ||
      typeof user.username !== "string" ||
      !Number.isSafeInteger(Number(user.coins)) ||
      Number(user.coins) < 0
    ) {
      throw new Error("اطلاعات یکی از کاربران در دیتابیس معتبر نیست.");
    }

    user.coins = Number(user.coins);
  }

  return loaded;
}

let db = loadDB();

// واحد پول را بدون تبدیل خودکار بررسی می‌کنیم.
if (db.currencyUnit && db.currencyUnit !== "rial") {
  throw new Error("واحد پول دیتابیس ناشناخته است. تبدیل خودکار انجام نشد.");
}

function saveDB() {
  const tempFile = DB_FILE + ".tmp";

  fs.writeFileSync(
    tempFile,
    JSON.stringify(db, null, 2),
    { encoding: "utf8", mode: 0o600 }
  );

  fs.renameSync(tempFile, DB_FILE);
}

if (!db.currencyUnit) {
  if (db.users.length > 0 || db.ledger.length > 0) {
    throw new Error(
      "واحد پول دیتابیس مشخص نیست. قبل از تعیین واحد، موجودی‌ها تغییر داده نمی‌شوند."
    );
  }

  db.currencyUnit = "rial";
  saveDB();
}

const onlineUsers = new Map();

function getOnlineCount() {
  const cutoff = Date.now() - ONLINE_TIMEOUT_MS;

  for (const [id, time] of onlineUsers) {
    if (time < cutoff) onlineUsers.delete(id);
  }

  return onlineUsers.size;
}

function markUserOnline(user) {
  if (user) onlineUsers.set(user.id, Date.now());
}

function getUser(req) {
  return db.users.find(user => user.id === req.session.userId);
}

function requireLogin(req, res, next) {
  if (!getUser(req)) {
    return res.status(401).json({ error: "ابتدا وارد حساب شو." });
  }

  next();
}

function requireAdmin(req, res, next) {
  if (!req.session.isAdmin) {
    return res.status(401).json({ error: "دسترسی مدیر لازم است." });
  }

  next();
}

function publicUser(user) {
  return {
    username: user.username,
    coins: user.coins
  };
}

function addLedger(username, amount, reason) {
  db.ledger.unshift({
    username,
    amount,
    reason,
    time: Date.now()
  });

  db.ledger = db.ledger.slice(0, 500);
}

function validAmount(value) {
  return Number.isSafeInteger(value) && value > 0;
}

// وضعیت بازی
let game = {
  phase: "waiting",
  multiplier: 1,
  roundId: Number(db.currentRoundId) || 0,
  crashAt: 2,
  startedAt: null,
  bets: {},
  history: db.rounds.slice(0, 30),
  plannedCrash: null
};

function randomCrash() {
  const min = Math.max(1.01, Number(db.settings.minCrash));
  const max = Math.max(min, Number(db.settings.maxCrash));

  return Number((min + Math.random() * (max - min)).toFixed(2));
}

function gameSnapshot(req) {
  const user = getUser(req);

  markUserOnline(user);

  return {
    phase: game.phase,
    multiplier: game.multiplier,
    roundId: game.roundId,
    user: user ? publicUser(user) : null,
    myBet: user ? game.bets[user.id] || null : null,
    history: game.history.slice(0, 15),
    onlineCount: getOnlineCount(),
    scheduledCrash: db.scheduledCrash || game.plannedCrash || null
  };
}

// ثبت‌نام
app.post("/api/register", registerLimiter, async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      return res.status(400).json({
        error: "نام کاربری باید ۳ تا ۲۰ حرف انگلیسی، عدد یا _ باشد."
      });
    }

    if (password.length < 6 || password.length > 72) {
      return res.status(400).json({
        error: "رمز عبور باید حداقل ۶ و حداکثر ۷۲ کاراکتر باشد."
      });
    }

    if (username.toLowerCase() === "admin") {
      return res.status(400).json({
        error: "این نام کاربری رزرو شده است."
      });
    }

    if (db.users.some(user =>
      user.username.toLowerCase() === username.toLowerCase()
    )) {
      return res.status(400).json({
        error: "این نام کاربری قبلاً ثبت شده است."
      });
    }

    const hash = await bcrypt.hash(password, 10);

    const user = {
      id: crypto.randomUUID(),
      username,
      password: hash,
      coins: 0
    };

    db.users.push(user);
    saveDB();

    req.session.regenerate(error => {
      if (error) {
        db.users = db.users.filter(item => item.id !== user.id);
        saveDB();

        return res.status(500).json({
          error: "خطا در ایجاد نشست."
        });
      }

      req.session.userId = user.id;

      req.session.save(error => {
        if (error) {
          return res.status(500).json({
            error: "خطا در ذخیره نشست."
          });
        }

        res.json({ user: publicUser(user) });
      });
    });
  } catch (error) {
    console.error("Register error:", error);
    res.status(500).json({ error: "خطا در ثبت‌نام." });
  }
});

// ورود کاربر
app.post("/api/login", loginLimiter, async (req, res) => {
  try {
    const username = String(req.body?.username || "").trim();
    const password = String(req.body?.password || "");

    const user = db.users.find(item =>
      item.username.toLowerCase() === username.toLowerCase()
    );

    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({
        error: "نام کاربری یا رمز عبور اشتباه است."
      });
    }

    req.session.regenerate(error => {
      if (error) {
        return res.status(500).json({ error: "خطا در ورود." });
      }

      req.session.userId = user.id;

      req.session.save(error => {
        if (error) {
          return res.status(500).json({
            error: "خطا در ذخیره نشست."
          });
        }

        res.json({ user: publicUser(user) });
      });
    });
  } catch (error) {
    res.status(500).json({ error: "خطا در ورود." });
  }
});

// خروج کاربر
app.post("/api/logout", (req, res) => {
  const user = getUser(req);

  if (user) onlineUsers.delete(user.id);

  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// اطلاعات حساب
app.get("/api/me", (req, res) => {
  const user = getUser(req);
  res.json({ user: user ? publicUser(user) : null });
});

// بازی
app.get("/api/game", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(gameSnapshot(req));
});

app.post("/api/heartbeat", requireLogin, (req, res) => {
  markUserOnline(getUser(req));
  res.set("Cache-Control", "no-store");
  res.json({ success: true, count: getOnlineCount() });
});

app.get("/api/online-users", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ count: getOnlineCount() });
});

// ثبت شرط
app.post("/api/bet", requireLogin, (req, res) => {
  if (game.phase !== "waiting") {
    return res.status(400).json({
      error: "فقط قبل از شروع دور می‌توانی شرط ببندی."
    });
  }

  const user = getUser(req);
  const amount = Number(req.body?.amount);

  if (!validAmount(amount) || amount < MIN_BET_RIAL) {
    return res.status(400).json({
      error: "حداقل مبلغ شرط ۱۰۰٬۰۰۰ ریال است."
    });
  }

  if (game.bets[user.id]) {
    return res.status(400).json({
      error: "برای این دور قبلاً شرط ثبت کرده‌ای."
    });
  }

  if (user.coins < amount) {
    return res.status(400).json({
      error: "موجودی ریالی کافی نداری."
    });
  }

  user.coins -= amount;

  game.bets[user.id] = {
    amount,
    cashedOut: false,
    cashoutMultiplier: null
  };

  addLedger(user.username, -amount, "ثبت شرط");
  saveDB();

  res.json({ success: true, user: publicUser(user) });
});

// برداشت
app.post("/api/cashout", requireLogin, (req, res) => {
  if (game.phase !== "running") {
    return res.status(400).json({
      error: "در حال حاضر امکان برداشت وجود ندارد."
    });
  }

  const user = getUser(req);
  const bet = game.bets[user.id];

  if (!bet || bet.cashedOut) {
    return res.status(400).json({
      error: "شرط فعالی برای برداشت نداری."
    });
  }

  const multiplier = game.multiplier;
  const reward = Math.floor(bet.amount * multiplier);

  if (
    !Number.isSafeInteger(reward) ||
    !Number.isSafeInteger(user.coins + reward)
  ) {
    return res.status(400).json({
      error: "مقدار جایزه بیش از حد مجاز است."
    });
  }

  bet.cashedOut = true;
  bet.cashoutMultiplier = multiplier;
  user.coins += reward;

  addLedger(user.username, reward, "برداشت از بازی");
  saveDB();

  res.json({
    success: true,
    reward,
    user: publicUser(user)
  });
});

// رمز مدیر
let adminPasswordHash = null;

async function prepareAdminPassword() {
  adminPasswordHash = await bcrypt.hash(
    process.env.ADMIN_PASSWORD,
    12
  );
}

// ورود مدیر
app.post("/api/admin/login", adminLoginLimiter, async (req, res) => {
  try {
    const username = String(req.body?.username || "");
    const password = String(req.body?.password || "");

    if (
      username !== process.env.ADMIN_USERNAME ||
      !adminPasswordHash ||
      !(await bcrypt.compare(password, adminPasswordHash))
    ) {
      return res.status(401).json({
        error: "اطلاعات مدیر اشتباه است."
      });
    }

    req.session.regenerate(error => {
      if (error) {
        return res.status(500).json({
          error: "خطا در ورود مدیر."
        });
      }

      req.session.isAdmin = true;

      req.session.save(error => {
        if (error) {
          return res.status(500).json({
            error: "خطا در ذخیره نشست مدیر."
          });
        }

        res.json({ success: true });
      });
    });
  } catch (error) {
    res.status(500).json({ error: "خطا در ورود مدیر." });
  }
});

// خروج مدیر
app.post("/api/admin/logout", requireAdmin, (req, res) => {
  req.session.destroy(() => {
    res.json({ success: true });
  });
});

// اطلاعات پنل مدیریت
app.get("/api/admin/data", requireAdmin, (req, res) => {
  res.json({
    users: db.users.map(publicUser),
    ledger: db.ledger,
    rounds: db.rounds.slice(0, 100),
    settings: db.settings,
    scheduledCrash: db.scheduledCrash,
    currentRoundId: game.roundId
  });
});

// برنامه‌ریزی نتیجه دور
app.post("/api/admin/schedule-crash", requireAdmin, (req, res) => {
  const roundId = Number(req.body?.roundId);
  const crashAt = Number(req.body?.crashAt);

  if (!Number.isSafeInteger(roundId) || roundId <= game.roundId) {
    return res.status(400).json({
      error: "شماره دور باید از دور فعلی بزرگ‌تر باشد."
    });
  }

  if (!Number.isFinite(crashAt) || crashAt < 1.01 || crashAt > 1000) {
    return res.status(400).json({
      error: "ضریب باید بین ۱٫۰۱ تا ۱۰۰۰ باشد."
    });
  }

  db.scheduledCrash = {
    roundId,
    crashAt: Number(crashAt.toFixed(2))
  };

  saveDB();

  res.json({ success: true, scheduledCrash: db.scheduledCrash });
});

// لغو نتیجه برنامه‌ریزی‌شده
app.post("/api/admin/clear-scheduled-crash", requireAdmin, (req, res) => {
  db.scheduledCrash = null;
  saveDB();
  res.json({ success: true });
});

// شارژ و کاهش موجودی
app.post("/api/admin/coins", requireAdmin, (req, res) => {
  const username = String(req.body?.username || "").trim();
  const amount = Number(req.body?.amount);

  if (!Number.isSafeInteger(amount) || amount === 0) {
    return res.status(400).json({
      error: "مبلغ ریالی نامعتبر است."
    });
  }

  const user = db.users.find(item =>
    item.username.toLowerCase() === username.toLowerCase()
  );

  if (!user) {
    return res.status(404).json({
      error: "کاربر پیدا نشد."
    });
  }

  const newBalance = user.coins + amount;

  if (!Number.isSafeInteger(newBalance) || newBalance < 0) {
    return res.status(400).json({
      error: "موجودی کافی نیست یا مقدار بیش از حد است."
    });
  }

  user.coins = newBalance;

  addLedger(
    user.username,
    amount,
    amount > 0 ? "شارژ ریالی توسط مدیر" : "کاهش ریالی توسط مدیر"
  );

  saveDB();

  res.json({ success: true, user: publicUser(user) });
});

// تنظیم ضرایب
app.post("/api/admin/settings", requireAdmin, (req, res) => {
  const minCrash = Number(req.body?.minCrash);
  const maxCrash = Number(req.body?.maxCrash);

  if (
    !Number.isFinite(minCrash) ||
    !Number.isFinite(maxCrash) ||
    minCrash < 1.01 ||
    maxCrash < minCrash ||
    maxCrash > 1000
  ) {
    return res.status(400).json({
      error: "محدوده ضرایب نامعتبر است."
    });
  }

  db.settings = { minCrash, maxCrash };
  saveDB();

  res.json({ success: true, settings: db.settings });
});

// شروع دور
function startRound() {
  game.roundId++;
  db.currentRoundId = game.roundId;
  saveDB();

  game.phase = "waiting";
  game.multiplier = 1;
  game.plannedCrash = null;

  if (
    db.scheduledCrash &&
    Number(db.scheduledCrash.roundId) === game.roundId
  ) {
    game.crashAt = Number(db.scheduledCrash.crashAt);
    game.plannedCrash = { ...db.scheduledCrash };
    db.scheduledCrash = null;
    saveDB();
  } else {
    game.crashAt = randomCrash();
  }

  game.startedAt = null;
  game.bets = {};

  setTimeout(() => {
    game.phase = "running";
    game.startedAt = Date.now();

    const tick = setInterval(() => {
      if (game.phase !== "running") {
        clearInterval(tick);
        return;
      }

      const elapsed = (Date.now() - game.startedAt) / 1000;

      game.multiplier = Number(
        Math.exp(elapsed * 0.12).toFixed(2)
      );

      if (game.multiplier >= game.crashAt) {
        game.multiplier = game.crashAt;
        game.phase = "crashed";

        const result = {
          roundId: game.roundId,
          crashAt: game.crashAt,
          time: Date.now()
        };

        game.history.unshift(result);
        game.history = game.history.slice(0, 30);

        db.rounds.unshift(result);
        db.rounds = db.rounds.slice(0, 500);

        saveDB();
        clearInterval(tick);

        setTimeout(startRound, 5000);
      }
    }, 100);
  }, 5000);
}

// صفحه مدیریت
app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "admin.html"));
});

// خطاهای عمومی
app.use((error, req, res, next) => {
  console.error("Server error:", error);
  res.status(500).json({ error: "خطای داخلی سرور." });
});

// راه‌اندازی
async function startServer() {
  await prepareAdminPassword();

  app.listen(PORT, "0.0.0.0", () => {
    console.log("CRASH NEON is running on port " + PORT);
    startRound();
  });
}

startServer().catch(error => {
  console.error("Startup error:", error);
  process.exit(1);
});
