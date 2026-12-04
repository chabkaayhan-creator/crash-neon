
const $ = id => document.getElementById(id);

let loggedIn = false;
let currentUser = null;
let latestGame = null;
let lastPhase = null;

let refreshing = false;
let refreshTimer = null;
let onlineTimer = null;

const VISIBLE_REFRESH_MS = 500;
const ONLINE_REFRESH_MS = 10000;

const rocket = document.querySelector(".rocket");
const track = document.querySelector(".track");

let animationFrame = null;
let targetProgress = 0;
let currentProgress = 0;
let lastFrameTime = 0;

let audioContext = null;
let masterGain = null;
let engineOscillator = null;
let engineOscillator2 = null;
let engineGain = null;
let engineFilter = null;
let soundEnabled = false;

/* نمایش ریال */

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
}

/* سیستم صدا */

function enableSound() {
  const AudioContextClass =
    window.AudioContext || window.webkitAudioContext;

  if (!AudioContextClass) return;

  if (!audioContext) {
    audioContext = new AudioContextClass();

    masterGain = audioContext.createGain();
    masterGain.gain.value = 0.65;

    const compressor = audioContext.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 20;
    compressor.ratio.value = 4;
    compressor.connect(masterGain);
    masterGain.connect(audioContext.destination);
  }

  if (audioContext.state === "suspended") {
    audioContext.resume();
  }

  soundEnabled = true;
}

function playTone(
  frequency,
  duration,
  type = "sine",
  volume = 0.1,
  endFrequency = null
) {
  if (!soundEnabled || !audioContext) return;

  const now = audioContext.currentTime;
  const oscillator = audioContext.createOscillator();
  const gain = audioContext.createGain();

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, now);

  if (endFrequency) {
    oscillator.frequency.exponentialRampToValueAtTime(
      Math.max(1, endFrequency),
      now + duration
    );
  }

  gain.gain.setValueAtTime(0.001, now);
  gain.gain.exponentialRampToValueAtTime(volume, now + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

  oscillator.connect(gain);
  gain.connect(masterGain);

  oscillator.start(now);
  oscillator.stop(now + duration + 0.03);
}

function playNoise(duration, volume, filterFrequency) {
  if (!soundEnabled || !audioContext) return;

  const now = audioContext.currentTime;
  const length = Math.floor(audioContext.sampleRate * duration);

  const buffer = audioContext.createBuffer(
    1,
    length,
    audioContext.sampleRate
  );

  const channel = buffer.getChannelData(0);

  for (let i = 0; i < length; i++) {
    channel[i] = Math.random() * 2 - 1;
  }

  const source = audioContext.createBufferSource();
  const filter = audioContext.createBiquadFilter();
  const gain = audioContext.createGain();

  source.buffer = buffer;
  filter.type = "lowpass";
  filter.frequency.value = filterFrequency;

  gain.gain.setValueAtTime(volume, now);
  gain.gain.exponentialRampToValueAtTime(0.001, now + duration);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(masterGain);

  source.start(now);
  source.stop(now + duration);
}

/* صدای موتور موشک */

function startEngineSound() {
  if (!soundEnabled || !audioContext || engineOscillator) return;

  const now = audioContext.currentTime;

  engineOscillator = audioContext.createOscillator();
  engineOscillator2 = audioContext.createOscillator();
  engineGain = audioContext.createGain();
  engineFilter = audioContext.createBiquadFilter();

  engineOscillator.type = "sawtooth";
  engineOscillator.frequency.value = 65;

  engineOscillator2.type = "triangle";
  engineOscillator2.frequency.value = 95;

  engineFilter.type = "lowpass";
  engineFilter.frequency.value = 240;

  engineGain.gain.setValueAtTime(0.001, now);
  engineGain.gain.linearRampToValueAtTime(0.035, now + 1);

  engineOscillator.connect(engineFilter);
  engineOscillator2.connect(engineFilter);
  engineFilter.connect(engineGain);
  engineGain.connect(masterGain);

  engineOscillator.start();
  engineOscillator2.start();
}

function updateEngineSound(progress) {
  if (!engineOscillator || !audioContext || !engineGain) return;

  const now = audioContext.currentTime;
  const level = Math.max(0, Math.min(1, progress));

  engineOscillator.frequency.setTargetAtTime(
    65 + level * 100,
    now,
    0.25
  );

  engineOscillator2.frequency.setTargetAtTime(
    95 + level * 170,
    now,
    0.25
  );

  engineFilter.frequency.setTargetAtTime(
    240 + level * 1100,
    now,
    0.3
  );

  engineGain.gain.setTargetAtTime(
    0.025 + level * 0.025,
    now,
    0.3
  );
}

function stopEngineSound() {
  if (!engineOscillator || !audioContext) return;

  const first = engineOscillator;
  const second = engineOscillator2;
  const gain = engineGain;

  engineOscillator = null;
  engineOscillator2 = null;
  engineGain = null;
  engineFilter = null;

  const now = audioContext.currentTime;

  gain.gain.cancelScheduledValues(now);
  gain.gain.setTargetAtTime(0.001, now, 0.12);

  setTimeout(() => {
    try {
      first.stop();
      second.stop();
    } catch {}
  }, 500);
}

function playCrashSound() {
  stopEngineSound();

  playNoise(0.8, 0.22, 900);
  playNoise(0.35, 0.12, 2500);

  playTone(90, 0.7, "sawtooth", 0.18, 28);
  playTone(48, 0.9, "sine", 0.2, 22);

  setTimeout(() => {
    playTone(65, 0.45, "triangle", 0.08, 30);
  }, 180);
}

function playCashoutSound() {
  playTone(523.25, 0.25, "sine", 0.09);

  setTimeout(() => {
    playTone(659.25, 0.25, "sine", 0.09);
  }, 110);

  setTimeout(() => {
    playTone(783.99, 0.3, "sine", 0.1);
  }, 220);

  setTimeout(() => {
    playTone(1046.5, 0.5, "sine", 0.11);
  }, 340);
}

function playClickSound() {
  playTone(650, 0.07, "sine", 0.035, 850);
}

/* ارتباط با سرور */

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: data !== undefined ? JSON.stringify(data) : undefined,
    cache: "no-store"
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || "خطا در ارتباط با سرور");
  }

  return result;
}

function showMessage(id, text) {
  const element = $(id);
  if (element) element.textContent = text;
}

/* کاربران آنلاین */

async function refreshOnlineCount() {
  try {
    if (loggedIn) {
      await api("/api/heartbeat", "POST");
    }

    const result = await api("/api/online-users");
    const countElement = $("onlineCount");

    if (countElement) {
      countElement.textContent =
        Number(result.count || 0).toLocaleString("fa-IR");
    }
  } catch {}
}

function startOnlineCounter() {
  if (onlineTimer) clearInterval(onlineTimer);

  refreshOnlineCount();

  onlineTimer = setInterval(
    refreshOnlineCount,
    ONLINE_REFRESH_MS
  );
}

/* وضعیت ورود */

function setLoggedIn(user) {
  currentUser = user || null;
  loggedIn = !!user;

  $("authPanel")?.classList.toggle("hidden", loggedIn);
  $("gamePanel")?.classList.toggle("hidden", !loggedIn);
  $("logoutBtn")?.classList.toggle("hidden", !loggedIn);

  const balance = $("balance");

  if (balance) {
    balance.textContent = user
      ? rial(user.balance ?? user.coins ?? 0)
      : "۰ ریال";
  }

  if (!loggedIn) {
    const betBtn = $("betBtn");
    const cashoutBtn = $("cashoutBtn");

    if (betBtn) betBtn.disabled = true;
    if (cashoutBtn) cashoutBtn.disabled = true;
  }
}

/* موقعیت موشک */

function getRocketPosition(progress) {
  const width = track ? track.clientWidth : 600;
  const height = track ? track.clientHeight : 180;

  const rocketWidth = rocket ? rocket.offsetWidth : 100;
  const rocketHeight = rocket ? rocket.offsetHeight : 80;

  const maxLeft = Math.max(0, width - rocketWidth - 12);
  const maxBottom = Math.max(15, height - rocketHeight - 5);

  const horizontal = 0.08 * maxLeft + progress * 0.92 * maxLeft;
  const vertical =
    15 + Math.sin(progress * Math.PI / 2) * (maxBottom - 15);

  return { horizontal, vertical };
}

function drawRocket(timestamp) {
  if (!rocket) {
    animationFrame = null;
    return;
  }

  if (!lastFrameTime) lastFrameTime = timestamp;

  const delta = Math.min(
    (timestamp - lastFrameTime) / 1000,
    0.05
  );

  lastFrameTime = timestamp;

  const smoothing = 1 - Math.exp(-delta * 7);

  currentProgress +=
    (targetProgress - currentProgress) * smoothing;

  if (Math.abs(targetProgress - currentProgress) < 0.0005) {
    currentProgress = targetProgress;
  }

  const position = getRocketPosition(currentProgress);

  rocket.style.left = position.horizontal + "px";
  rocket.style.bottom = position.vertical + "px";

  updateEngineSound(currentProgress);

  animationFrame = requestAnimationFrame(drawRocket);
}

function startRocketAnimation() {
  if (animationFrame || !rocket) return;

  lastFrameTime = 0;
  animationFrame = requestAnimationFrame(drawRocket);
}

/* وضعیت بازی */

function updateRocket(data) {
  if (!rocket) return;

  const multiplier = Number(data.multiplier) || 1;

  const progress = Math.max(
    0,
    Math.min(1, (multiplier - 1) / 4)
  );

  if (data.phase === "waiting") {
    targetProgress = 0;

    if (lastPhase !== "waiting") {
      rocket.classList.remove("exploded");
      currentProgress = 0;
      stopEngineSound();
    }
  }

  if (data.phase === "running") {
    if (lastPhase !== "running") {
      rocket.classList.remove("exploded");
      currentProgress = Math.max(currentProgress, progress);
      startEngineSound();
    }

    targetProgress = Math.max(targetProgress, progress);
  }

  if (data.phase === "crashed") {
    if (lastPhase !== "crashed") {
      rocket.classList.add("exploded");
      playCrashSound();
    }

    targetProgress = Math.max(targetProgress, progress);
  }

  lastPhase = data.phase;
}

/* تاریخچه */

function renderHistory(history) {
  const historyElement = $("history");
  if (!historyElement) return;

  const fragment = document.createDocumentFragment();

  for (const item of (history || [])) {
    const span = document.createElement("span");
    span.textContent =
      Number(item.multiplier || 0).toFixed(2) + "x";

    fragment.appendChild(span);
  }

  historyElement.replaceChildren(fragment);
}

/* دریافت اطلاعات بازی */

async function refresh() {
  if (refreshing || document.hidden) return;

  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }

  refreshing = true;

  try {
    const data = await api("/api/game");
    latestGame = data;

    /*
      نکته امنیتی:
      پاسخ /api/game مجوز ورود نیست.
      فقط کاربری که از /api/me یا ورود موفق
      تأیید شده باشد می‌تواند پنل بازی را ببیند.
    */

    if (!loggedIn || !currentUser) {
      setLoggedIn(null);
      return;
    }

    /* به‌روزرسانی موجودی کاربر واردشده */

    if (data.balance !== null && data.balance !== undefined) {
      currentUser.balance = Number(data.balance);

      const balance = $("balance");
      if (balance) {
        balance.textContent = rial(currentUser.balance);
      }
    }

    const multiplierElement = $("multiplier");

    if (multiplierElement) {
      multiplierElement.textContent =
        Number(data.multiplier || 1).toFixed(2) + "x";
    }

    const status = {
      waiting: "در انتظار شروع دور بعدی...",
      running: "ضریب در حال افزایش است!",
      crashed: "💥 سقوط کرد!"
    };

    const statusElement = $("gameStatus");
    if (statusElement) {
      statusElement.textContent = status[data.phase] || "";
    }

    updateRocket(data);

    const bet = data.myBet;
    const betBtn = $("betBtn");
    const cashoutBtn = $("cashoutBtn");

    if (betBtn) {
      betBtn.disabled =
        !loggedIn || data.phase !== "waiting" || !!bet;
    }

    if (cashoutBtn) {
      cashoutBtn.disabled =
        !loggedIn ||
        data.phase !== "running" ||
        !bet ||
        bet.status !== "active";
    }

    if (bet) {
      if (bet.cashedOut || bet.status === "cashed_out") {
        showMessage(
          "betMessage",
          "برداشت انجام شد؛ ضریب: " +
          bet.cashoutMultiplier + "x"
        );
      } else if (bet.status === "lost" || data.phase === "crashed") {
        showMessage(
          "betMessage",
          "این شرط با سقوط دور از دست رفت."
        );
      } else {
        showMessage(
          "betMessage",
          "شرط فعال: " + rial(bet.amount)
        );
      }
    }

    renderHistory(data.history);

  } catch (error) {
    showMessage("betMessage", error.message);
  } finally {
    refreshing = false;
    scheduleRefresh();
  }
}

/* زمان‌بندی دریافت اطلاعات */

function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer);
  if (document.hidden) return;

  refreshTimer = setTimeout(refresh, VISIBLE_REFRESH_MS);
}


/* ورود با ایمیل */

$("loginBtn")?.addEventListener("click", async () => {
  enableSound();
  playClickSound();

  const email = $("username")?.value.trim() || "";
  const password = $("password")?.value || "";

  try {
    const result = await api("/api/login", "POST", {
      email,
      password
    });

    if (!result.user) {
      throw new Error("اطلاعات ورود معتبر نیست.");
    }

    setLoggedIn(result.user);
    showMessage("authMessage", "با موفقیت وارد شدید!");

    refreshOnlineCount();
    refresh();
  } catch (error) {
    showMessage("authMessage", error.message);
  }
});


/* ثبت‌نام با ایمیل و کد تأیید */

let registrationCodeSent = false;

$("registerBtn")?.addEventListener("click", async () => {
  enableSound();
  playClickSound();

  const email = $("username")?.value.trim() || "";
  const password = $("password")?.value || "";
  const codeInput = $("verificationCode");

  try {
    if (!registrationCodeSent) {
      const result = await api("/api/email/send-code", "POST", {
        email,
        password
      });

      if (!result.success) {
        throw new Error("ارسال کد تأیید انجام نشد.");
      }

      registrationCodeSent = true;

      if (codeInput) {
        codeInput.classList.remove("hidden");
        codeInput.focus();
      }

      $("registerBtn").textContent = "تأیید کد و ساخت حساب";

      showMessage(
        "authMessage",
        "کد تأیید به ایمیل شما ارسال شد. کد ۶ رقمی را وارد کنید."
      );

      return;
    }

    const code = codeInput?.value.trim() || "";

    if (!/^\d{6}$/.test(code)) {
      throw new Error("کد تأیید باید ۶ رقم باشد.");
    }

    const result = await api("/api/email/verify", "POST", {
      email,
      code
    });

    if (!result.success) {
      throw new Error("تأیید ایمیل انجام نشد.");
    }

    registrationCodeSent = false;

    if (codeInput) {
      codeInput.value = "";
      codeInput.classList.add("hidden");
    }

    $("registerBtn").textContent = "ثبت‌نام";

    showMessage(
      "authMessage",
      "حساب شما ساخته شد! حالا با ایمیل و رمز عبور وارد شوید."
    );

  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

/* خروج */

$("logoutBtn")?.addEventListener("click", async () => {
  playClickSound();

  try {
    await api("/api/logout", "POST");

    setLoggedIn(null);
    stopEngineSound();

    showMessage("authMessage", "از حساب خارج شدی");

    refreshOnlineCount();
    refresh();
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* ثبت شرط */

$("betBtn")?.addEventListener("click", async () => {
  enableSound();
  playClickSound();

  if (!loggedIn || !currentUser) {
    setLoggedIn(null);
    showMessage("authMessage", "ابتدا وارد حساب کاربری شو.");
    return;
  }

  try {
    const amount = Number($("betAmount")?.value);

    if (
      !Number.isSafeInteger(amount) ||
      amount < 100000 ||
      amount % 100000 !== 0
    ) {
      throw new Error(
        "مبلغ شرط باید حداقل ۱۰۰٬۰۰۰ ریال و مضربی از آن باشد."
      );
    }

    const autoValue = $("autoCashout")?.value.trim();
    let autoCashout;

    if (autoValue) {
      autoCashout = Number(autoValue);

      if (
        !Number.isFinite(autoCashout) ||
        autoCashout < 1.01 ||
        autoCashout > 1000
      ) {
        throw new Error("ضریب برداشت خودکار باید بین ۱٫۰۱ تا ۱۰۰۰ باشد.");
      }
    }

    await api("/api/bet", "POST", {
      amount,
      ...(autoCashout !== undefined ? { autoCashout } : {})
    });

    showMessage("betMessage", "شرط با موفقیت ثبت شد.");
    refresh();
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* برداشت سود */

$("cashoutBtn")?.addEventListener("click", async () => {
  enableSound();
  playClickSound();

  if (!loggedIn || !currentUser) {
    setLoggedIn(null);
    showMessage("authMessage", "ابتدا وارد حساب کاربری شو.");
    return;
  }

  try {
    const result = await api("/api/cashout", "POST");

    playCashoutSound();

    showMessage(
      "betMessage",
      "برداشت موفق! " + rial(result.payout) + " دریافت کردی."
    );

    refresh();
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* تغییر اندازه صفحه */

window.addEventListener("resize", () => {
  if (rocket && latestGame) {
    const position = getRocketPosition(currentProgress);

    rocket.style.left = position.horizontal + "px";
    rocket.style.bottom = position.vertical + "px";
  }
});

/* مدیریت تب فعال و غیرفعال */

document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }

    stopEngineSound();
  } else {
    lastFrameTime = 0;

    if (latestGame && latestGame.phase === "running" && loggedIn) {
      startEngineSound();
    }

    refresh();
    refreshOnlineCount();
  }
});

/* شروع برنامه */

async function init() {
  startRocketAnimation();

  // فقط /api/me وضعیت واقعی ورود را تعیین می‌کند.
  try {
    const result = await api("/api/me");

    if (result && result.user) {
      setLoggedIn(result.user);
    } else {
      setLoggedIn(null);
    }
  } catch {
    setLoggedIn(null);
  }

  startOnlineCounter();
  refresh();
}

init();
