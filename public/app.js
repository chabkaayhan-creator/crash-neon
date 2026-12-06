
const $ = id => document.getElementById(id);

let loggedIn = false;
let currentUser = null;
let latestGame = null;
let refreshBusy = false;
let connectionLost = false;
let serverClockOffset = 0;
let displayRoundId = null;
let lastDisplayedMultiplier = 1;
let soundEnabled = false;
let audioContext = null;

let audioBus = null;
let audioMaster = null;
let neonMotionOscillator = null;
let neonMotionGain = null;
let neonMotionFilter = null;

function ensureAudio() {
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;

  if (!audioContext) {
    audioContext = new AudioCtor();
    const compressor = audioContext.createDynamicsCompressor();
    compressor.threshold.value = -18;
    compressor.knee.value = 20;
    compressor.ratio.value = 5;
    compressor.attack.value = 0.003;
    compressor.release.value = 0.2;

    const master = audioContext.createGain();
    master.gain.value = 1.3;
    compressor.connect(master);
    master.connect(audioContext.destination);

    audioBus = compressor;
    audioMaster = master;
  }

  if (audioContext.state === "suspended") audioContext.resume();
  return audioContext;
}

function stopNeonMotionSound() {
  if (!audioContext || !neonMotionOscillator || !neonMotionGain) return;

  const now = audioContext.currentTime;
  const oscillator = neonMotionOscillator;
  const gain = neonMotionGain;

  gain.gain.cancelScheduledValues(now);
  gain.gain.setTargetAtTime(0.0001, now, 0.035);

  try {
    oscillator.stop(now + 0.16);
  } catch (_) {}

  neonMotionOscillator = null;
  neonMotionGain = null;
  neonMotionFilter = null;
}

function updateNeonMotionSound(multiplier) {
  if (!soundEnabled) {
    stopNeonMotionSound();
    return;
  }

  const ctx = ensureAudio();
  if (!ctx || !audioBus) return;

  const value = Math.max(1, Number(multiplier) || 1);
  const frequency = Math.min(1800, 110 + Math.log(value) * 260);

  if (!neonMotionOscillator) {
    const oscillator = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    oscillator.type = "triangle";
    oscillator.frequency.setValueAtTime(frequency, ctx.currentTime);

    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1400, ctx.currentTime);
    filter.Q.value = 1.2;

    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.025, ctx.currentTime + 0.18);

    oscillator.connect(filter);
    filter.connect(gain);
    gain.connect(audioBus);

    oscillator.start();

    neonMotionOscillator = oscillator;
    neonMotionFilter = filter;
    neonMotionGain = gain;
  } else {
    neonMotionOscillator.frequency.setTargetAtTime(
      frequency,
      ctx.currentTime,
      0.12
    );

    neonMotionFilter.frequency.setTargetAtTime(
      Math.min(5000, 1400 + value * 180),
      ctx.currentTime,
      0.18
    );
  }
}

function playTone(frequency, duration, type = "sine", volume = 0.1, delay = 0) {
  if (!soundEnabled) return;
  const ctx = ensureAudio();
  if (!ctx || !audioBus) return;

  const start = ctx.currentTime + delay;
  const oscillator = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(Math.max(20, frequency), start);
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(9000, start);
  filter.Q.value = 0.7;

  const peak = Math.min(0.2, Math.max(0.0001, volume));
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  oscillator.connect(filter);
  filter.connect(gain);
  gain.connect(audioBus);

  oscillator.start(start);
  oscillator.stop(start + duration + 0.04);
}

function playSweep(from, to, duration, type = "sawtooth", volume = 0.1, delay = 0) {
  if (!soundEnabled) return;
  const ctx = ensureAudio();
  if (!ctx || !audioBus) return;

  const start = ctx.currentTime + delay;
  const oscillator = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  oscillator.type = type;
  oscillator.frequency.setValueAtTime(Math.max(20, from), start);
  oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, to), start + duration);

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(5000, start);
  filter.frequency.exponentialRampToValueAtTime(1200, start + duration);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(Math.min(0.16, volume), start + 0.04);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  oscillator.connect(filter);
  filter.connect(gain);
  gain.connect(audioBus);

  oscillator.start(start);
  oscillator.stop(start + duration + 0.04);
}

function playNoise(duration, volume = 0.1, delay = 0) {
  if (!soundEnabled) return;
  const ctx = ensureAudio();
  if (!ctx || !audioBus) return;

  const start = ctx.currentTime + delay;
  const length = Math.max(1, Math.floor(ctx.sampleRate * duration));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const channel = buffer.getChannelData(0);

  for (let i = 0; i < length; i++) {
    channel[i] = (Math.random() * 2 - 1) * (1 - i / length);
  }

  const source = ctx.createBufferSource();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  source.buffer = buffer;
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(1800, start);
  filter.frequency.exponentialRampToValueAtTime(120, start + duration);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.linearRampToValueAtTime(Math.min(0.18, volume), start + 0.025);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(audioBus);
  source.start(start);
  source.stop(start + duration + 0.03);
}

function playGameSound(kind) {
  if (!soundEnabled) return;

  if (kind === "click") {
    playTone(740, 0.075, "sine", 0.075);
    playTone(1120, 0.09, "sine", 0.035, 0.035);
  } else if (kind === "launch") {
    playSweep(130, 620, 0.75, "sawtooth", 0.12);
    playTone(260, 0.42, "sine", 0.075, 0.08);
    playTone(520, 0.5, "triangle", 0.055, 0.28);
    playTone(780, 0.42, "sine", 0.045, 0.52);
  } else if (kind === "win") {
    playTone(523, 0.28, "sine", 0.11);
    playTone(659, 0.3, "sine", 0.105, 0.14);
    playTone(784, 0.34, "sine", 0.11, 0.28);
    playTone(1047, 0.55, "triangle", 0.085, 0.43);
    playTone(1318, 0.4, "sine", 0.045, 0.62);
  } else if (kind === "loss") {
    playTone(392, 0.28, "triangle", 0.095);
    playTone(311, 0.32, "triangle", 0.09, 0.18);
    playTone(233, 0.5, "sine", 0.085, 0.38);
  } else if (kind === "crash") {
    playSweep(420, 48, 0.72, "sawtooth", 0.15);
    playNoise(0.75, 0.15, 0.04);
    playTone(72, 0.65, "sine", 0.13, 0.08);
  } else if (kind === "tick") {
    playTone(1046, 0.09, "sine", 0.065);
    playTone(1568, 0.07, "sine", 0.025, 0.025);
  }
}
document.addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || button.disabled || button.id === "soundToggle") return;
  playGameSound("click");
});

$("soundToggle")?.addEventListener("click", () => {
  soundEnabled = !soundEnabled;
  const button = $("soundToggle");
  button.setAttribute("aria-pressed", String(soundEnabled));
  button.textContent = soundEnabled ? "🔊 صدا روشن" : "🔇 فعال‌کردن صدا";
  if (soundEnabled) {
    ensureAudio();
    playGameSound("click");
  } else {
    stopNeonMotionSound();
  }
});

async function api(url, method = "GET", data, signal) {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: data !== undefined ? JSON.stringify(data) : undefined,
    signal
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || "خطا در ارتباط با سرور");
  }

  return result;
}

function showMessage(id, message) {
  const element = $(id);
  if (element) element.textContent = message;
}

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
}

function setLoggedIn(user) {
  loggedIn = !!user;
  currentUser = user || null;

  $("authPanel")?.classList.toggle("hidden", loggedIn);
  $("gamePanel")?.classList.toggle("hidden", !loggedIn);
  $("logoutBtn")?.classList.toggle("hidden", !loggedIn);
  $("profileBtn")?.classList.toggle("hidden", !loggedIn);

  if (!loggedIn) {
    $("profilePanel")?.classList.add("hidden");
  }

  updateBalance();
}

function updateBalance(balance) {
  if (balance !== undefined && currentUser) {
    currentUser.balance = Number(balance);
    currentUser.coins = Number(balance);
  }

  const value = currentUser
    ? currentUser.balance ?? currentUser.coins ?? 0
    : 0;

  if ($("balance")) {
    $("balance").textContent = rial(value);
  }
}

function profileNumber(value) {
  return Number(value || 0).toLocaleString("fa-IR");
}

function formatProfileDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("fa-IR");
}

function renderProfile(data) {
  const user = data.user || {};
  const stats = data.stats || {};

  $("profileUsername").textContent = user.username || "کاربر";
  $("profileEmail").textContent = user.email || "ایمیل ثبت نشده";
  $("profileBalance").textContent = rial(user.balance);
  $("profileGames").textContent = profileNumber(stats.gamesPlayed);
  $("profileWins").textContent = profileNumber(stats.wins);
  $("profileLosses").textContent = profileNumber(stats.losses);
  $("profileBest").textContent = Number(stats.bestMultiplier || 0).toFixed(2) + "x";
  $("profileWagered").textContent = rial(stats.totalWagered);
  $("profilePayout").textContent = rial(stats.totalPayout);
  $("profileJoined").textContent = formatProfileDate(user.joinedAt);

  const recent = $("profileRecent");
  recent.replaceChildren();

  if (!Array.isArray(data.recentGames) || data.recentGames.length === 0) {
    const empty = document.createElement("p");
    empty.className = "profile-muted";
    empty.textContent = "هنوز سابقه بازی ثبت نشده است.";
    recent.appendChild(empty);
    return;
  }

  data.recentGames.forEach(game => {
    const row = document.createElement("div");
    row.className = "profile-game-row";

    const info = document.createElement("div");
    info.className = "profile-game-info";

    const round = document.createElement("strong");
    round.textContent = "دور " + profileNumber(game.roundId);

    const amount = document.createElement("small");
    amount.textContent = "مبلغ شرط: " + rial(game.amount);

    const date = document.createElement("small");
    date.textContent = formatProfileDate(game.createdAt);

    info.append(round, amount, date);

    const result = document.createElement("span");
    const won = game.status === "cashed_out";
    result.className = "profile-game-result " + (won ? "win" : "loss");
    result.textContent = won
      ? "برد · " + Number(game.multiplier || 0).toFixed(2) + "x"
      : "باخت";

    row.append(info, result);
    recent.appendChild(row);
  });
}

async function openProfile() {
  if (!loggedIn) return;

  $("gamePanel")?.classList.add("hidden");
  $("profilePanel")?.classList.remove("hidden");
  showMessage("profileMessage", "در حال دریافت اطلاعات پروفایل...");

  try {
    const data = await api("/api/profile");
    renderProfile(data);
    showMessage("profileMessage", "");
  } catch (error) {
    showMessage("profileMessage", error.message);
  }
}

function closeProfile() {
  $("profilePanel")?.classList.add("hidden");
  if (loggedIn) $("gamePanel")?.classList.remove("hidden");
}

$("profileBtn")?.addEventListener("click", openProfile);
$("backToGameBtn")?.addEventListener("click", closeProfile);
function updateRocket(multiplier) {
  const track = document.querySelector(".track");
  const rocket = track?.querySelector(".rocket");
  if (!track || !rocket) return;

  const value = Number(multiplier);
  const safeMultiplier = Number.isFinite(value) ? Math.max(1, value) : 1;

  const progress = Math.min(1, Math.max(0, 1 - 1 / safeMultiplier));
  const positionRatio = 0.08 + progress * 0.92;
  const usableWidth = Math.max(0, track.clientWidth - rocket.offsetWidth);
  const left = usableWidth * positionRatio;

  const leftValue = left.toFixed(2) + "px";
  if (rocket.style.left !== leftValue) {
    rocket.style.left = leftValue;
  }

  const line = track.querySelector(".track-line");
  if (line) {
    const lineProgress = Math.min(
      1,
      Math.max(0, (left + rocket.offsetWidth / 2) / Math.max(1, track.clientWidth))
    );
    const transformValue = "scaleX(" + lineProgress + ")";
    if (line.style.transform !== transformValue) {
      line.style.transform = transformValue;
    }
  }
}

function animateGameDisplay() {
  const data = latestGame;
  let multiplier = 1;

  if (data) {
    if (displayRoundId !== data.roundId) {
      displayRoundId = data.roundId;
      lastDisplayedMultiplier = 1;
    }

    if (data.phase === "running") {
      if (!connectionLost && Number.isFinite(Number(data.startedAt))) {
        const elapsed = Math.max(
          0,
          Date.now() + serverClockOffset - Number(data.startedAt)
        );
        const calculated = Number(Math.exp(elapsed / 10000).toFixed(2));
        multiplier = Math.max(lastDisplayedMultiplier, calculated);
      } else {
        multiplier = lastDisplayedMultiplier;
      }
      lastDisplayedMultiplier = multiplier;
    } else if (data.phase === "crashed") {
      multiplier = Number(data.multiplier);
      if (!Number.isFinite(multiplier)) multiplier = lastDisplayedMultiplier;
      lastDisplayedMultiplier = multiplier;
    } else {
      multiplier = 1;
      lastDisplayedMultiplier = 1;
    }
  }

  const display = $("multiplier");
  const multiplierText = multiplier.toFixed(2) + "x";
  if (display && display.textContent !== multiplierText) {
    display.textContent = multiplierText;
  }

  updateRocket(multiplier);
  requestAnimationFrame(animateGameDisplay);
}
requestAnimationFrame(animateGameDisplay);
function renderHistory(history) {
  const container = $("history");
  if (!container) return;

  container.replaceChildren();

  for (const item of history || []) {
    const span = document.createElement("span");
    span.textContent =
      Number(item.multiplier ?? item.crashAt ?? 1).toFixed(2) + "x";
    container.appendChild(span);
  }
}

function updateBetInterface(data) {
  const bet = data.myBet;
  const phase = data.phase; // COUNTDOWN_DEBUG

  const betButton = $("betBtn");
  const cashoutButton = $("cashoutBtn");

  if (betButton) {
    betButton.disabled =
      !loggedIn || phase !== "waiting" || !!bet;
  }

  if (cashoutButton) {
    cashoutButton.disabled =
      !loggedIn ||
      phase !== "running" ||
      !bet ||
      bet.cashedOut ||
      bet.status !== "active";
  }

  if (!bet) {
    if (phase === "waiting") {
      showMessage("betMessage", "آماده ثبت شرط هستید.");
    } else if (phase === "running") {
      showMessage("betMessage", "دور در حال اجراست.");
    } else {
      showMessage("betMessage", "دور به پایان رسید.");
    }
    return;
  }

  if (bet.cashedOut || bet.status === "cashed_out") {
    showMessage(
      "betMessage",
      "برداشت انجام شد؛ ضریب: " +
      Number(bet.cashoutMultiplier).toFixed(2) + "x"
    );
  } else if (phase === "crashed") {
    showMessage("betMessage", "این شرط با سقوط دور از دست رفت.");
  } else {
    showMessage("betMessage", "شرط فعال: " + rial(bet.amount));
  }
}

let soundRoundId = null;
let lastSoundMilestone = 2;

function handleGameSoundTransitions(previous, data) {
  if (data.phase === "running") {
    updateNeonMotionSound(data.multiplier);
  } else {
    stopNeonMotionSound();
  }

  if (!previous || previous.roundId !== data.roundId) {
    if (soundRoundId !== data.roundId) {
      soundRoundId = data.roundId;
      lastSoundMilestone = 2;
    }
    return;
  }

  if (previous.phase !== "running" && data.phase === "running") {
    playGameSound("launch");
  }

  if (previous.phase === "running" && data.phase === "crashed") {
    playGameSound("crash");
  }

  const oldBet = previous.myBet;
  const newBet = data.myBet;

  if (oldBet && newBet && oldBet.id === newBet.id && oldBet.status === "active") {
    if (newBet.status === "cashed_out") {
      playGameSound("win");
    } else if (newBet.status === "lost") {
      playGameSound("loss");
    }
  }

  if (data.phase === "running") {
    const milestone = Math.floor(Number(data.multiplier || 1) * 2);
    if (milestone > lastSoundMilestone) {
      lastSoundMilestone = milestone;
      playGameSound("tick");
    }
  }
}
let lastCountdownSecond = null;
let lastCountdownKey = null;

function updateRoundCountdown(data) {
  const el = $("roundCountdown");
  if (!el) return;

  const phase = data.phase;
  const deadline = phase === "waiting"
    ? Number(data.startsAt)
    : phase === "crashed"
      ? Number(data.nextRoundAt)
      : 0;

  if (!["waiting", "crashed"].includes(phase) || !Number.isFinite(deadline) || deadline <= 0) {
    el.textContent = "";
    el.classList.remove("active");
    lastCountdownSecond = null;
    lastCountdownKey = null;
    return;
  }

  const key = String(data.roundId) + ":" + phase;
  if (key !== lastCountdownKey) {
    lastCountdownKey = key;
    lastCountdownSecond = null;
  }

  const seconds = Math.max(0, Math.ceil((deadline - (Date.now() + serverClockOffset)) / 1000));

  if (seconds > 0) {
    const label = phase === "crashed" ? "آماده‌سازی دور بعد" : "شروع دور جدید";
    el.innerHTML =
      '<span class="countdown-label">' + label + '</span>' +
      '<strong class="countdown-number">' + seconds.toLocaleString("fa-IR") + '</strong>' +
      '<span class="countdown-unit">ثانیه</span>';
    el.classList.add("active");

    if (seconds !== lastCountdownSecond) {
      lastCountdownSecond = seconds;
      playGameSound("tick");
    }
  } else {
    el.innerHTML = '<span class="countdown-ready">' +
      (phase === "crashed" ? "در حال آماده‌سازی دور بعدی..." : "آماده پرتاب!") +
      '</span>';
    el.classList.add("active");
    lastCountdownSecond = 0;
  }
}
async function refresh() {
  if (refreshBusy) return;
  refreshBusy = true;

  try {
    const requestStartedAt = Date.now();
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    let data;
    try {
      data = await api("/api/game", "GET", undefined, controller.signal);
    } finally {
      clearTimeout(timeoutId);
    }
    const requestFinishedAt = Date.now();
    const serverNow = Number(data.serverNow);
    const requestDuration = requestFinishedAt - requestStartedAt;

    if (Number.isFinite(serverNow) && requestDuration <= 2000) {
      const requestMidpoint = (requestStartedAt + requestFinishedAt) / 2;
      serverClockOffset = serverNow - requestMidpoint;
    }
    connectionLost = false;
    handleGameSoundTransitions(latestGame, data);
    latestGame = data;

    if (data.balance !== null && data.balance !== undefined) {
      if (currentUser) updateBalance(data.balance);
    }


    const statuses = {
      waiting: "در انتظار شروع دور بعدی...",
      running: "ضریب در حال افزایش است!",
      crashed: "سقوط کرد!"
    };

    if ($("gameStatus")) {
      $("gameStatus").textContent = statuses[data.phase] || "";
    }

    updateRoundCountdown(data);

    if ($("plannedCrashNotice")) {
      $("plannedCrashNotice").textContent = "";
    }

    updateBetInterface(data);
    renderHistory(data.history);

  } catch (error) {
    connectionLost = true;
    stopNeonMotionSound();
    showMessage("betMessage", error.message);
  } finally {
    refreshBusy = false;
  }
}

// ورود با ایمیل و رمز عبور
$("loginBtn")?.addEventListener("click", async () => {
  const email = $("username")?.value.trim().toLowerCase();
  const password = $("password")?.value;

  try {
    if (!email || !password) {
      throw new Error("ایمیل و رمز عبور را وارد کنید.");
    }

    const result = await api("/api/login", "POST", {
      email,
      password
    });

    setLoggedIn(result.user);
    showMessage("authMessage", "ورود موفق بود.");
    await refresh();

  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

// ثبت‌نام ایمیلی و تأیید کد
$("registerBtn")?.addEventListener("click", async () => {
  const email = $("username")?.value.trim().toLowerCase();
  const password = $("password")?.value;
  const codeInput = $("verificationCode");
  const registerButton = $("registerBtn");

  try {
    if (!email || !password) {
      throw new Error("ایمیل و رمز عبور را وارد کنید.");
    }

    // مرحله اول: ارسال کد
    if (codeInput?.classList.contains("hidden")) {
      await api("/api/email/send-code", "POST", {
        email,
        password
      });

      codeInput.classList.remove("hidden");
      codeInput.value = "";

      if (registerButton) {
        registerButton.textContent = "تأیید کد و ساخت حساب";
      }

      showMessage(
        "authMessage",
        "کد تأیید به ایمیل شما ارسال شد. کد ۶ رقمی را وارد کنید."
      );
      codeInput.focus();
      return;
    }

    // مرحله دوم: تأیید کد و ساخت حساب
    const code = codeInput.value.trim();

    if (!/^\d{6}$/.test(code)) {
      throw new Error("کد تأیید باید ۶ رقم باشد.");
    }

    await api("/api/email/verify", "POST", {
      email,
      code
    });

    showMessage("authMessage", "حساب ساخته شد؛ در حال ورود...");

    // پس از ساخت حساب، ورود خودکار
    const loginResult = await api("/api/login", "POST", {
      email,
      password
    });

    setLoggedIn(loginResult.user);
    codeInput.classList.add("hidden");
    codeInput.value = "";

    if (registerButton) {
      registerButton.textContent = "ثبت‌نام";
    }

    showMessage("authMessage", "ثبت‌نام و ورود موفق بود!");
    await refresh();

  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

// خروج

$("forgotPasswordBtn")?.addEventListener("click", () => {
  $("resetEmail").value = $("username")?.value.trim() || "";
  $("resetPanel")?.classList.remove("hidden");
  showMessage("authMessage", "");
});

$("cancelResetBtn")?.addEventListener("click", () => {
  $("resetPanel")?.classList.add("hidden");
  showMessage("authMessage", "");
});

$("sendResetCodeBtn")?.addEventListener("click", async () => {
  const email = $("resetEmail")?.value.trim().toLowerCase();

  try {
    if (!email) throw new Error("آدرس ایمیل را وارد کنید.");

    await api("/api/password/forgot", "POST", { email });
    showMessage("authMessage", "اگر این ایمیل در سامانه ثبت شده باشد، کد بازیابی برای آن ارسال می‌شود.");
  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

$("resetPasswordBtn")?.addEventListener("click", async () => {
  const email = $("resetEmail")?.value.trim().toLowerCase();
  const code = $("resetCode")?.value.trim();
  const newPassword = $("resetPassword")?.value;

  try {
    if (!email || !/^\d{6}$/.test(code || "")) {
      throw new Error("ایمیل و کد ۶ رقمی را درست وارد کنید.");
    }
    if (!newPassword || newPassword.length < 8 || newPassword.length > 100) {
      throw new Error("رمز جدید باید بین ۸ تا ۱۰۰ کاراکتر باشد.");
    }

    await api("/api/password/reset", "POST", { email, code, newPassword });

    $("username").value = email;
    $("password").value = newPassword;
    $("resetCode").value = "";
    $("resetPassword").value = "";
    $("resetPanel")?.classList.add("hidden");

    showMessage("authMessage", "رمز عبور با موفقیت تغییر کرد. اکنون وارد شوید.");
  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

$("logoutBtn")?.addEventListener("click", async () => {
  try {
    await api("/api/logout", "POST");

    setLoggedIn(null);
    showMessage("authMessage", "از حساب خارج شدید.");
    showMessage("betMessage", "");

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// ثبت شرط
$("betBtn")?.addEventListener("click", async () => {
  try {
    const amount = Number($("betAmount")?.value);

    if (!Number.isSafeInteger(amount) || amount < 100000) {
      throw new Error("حداقل مبلغ شرط ۱۰۰٬۰۰۰ ریال است.");
    }

    const autoInput = $("autoCashout");
    const autoCashout = autoInput ? Number(autoInput.value) : null;

    const payload = { amount };

    if (Number.isFinite(autoCashout) && autoCashout >= 1.01) {
      payload.autoCashout = autoCashout;
    }

    await api("/api/bet", "POST", payload);

    showMessage("betMessage", "شرط با موفقیت ثبت شد.");
    await refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// برداشت سود
$("cashoutBtn")?.addEventListener("click", async () => {
  try {
    const result = await api("/api/cashout", "POST");

    showMessage(
      "betMessage",
      "برداشت موفق! " + rial(result.payout) + " دریافت کردید."
    );

    updateBalance(result.balance);
    await refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// بررسی نشست کاربر
async function init() {
  try {
    const result = await api("/api/me");

    if (result.user) {
      setLoggedIn(result.user);
    } else {
      setLoggedIn(null);
    }

  } catch {
    setLoggedIn(null);
  }

  await refresh();

  setInterval(refresh, 1000);

  setInterval(async () => {
    if (!loggedIn) return;

    try {
      await api("/api/heartbeat", "POST");
    } catch (error) {
      console.error("Heartbeat error:", error);
    }
  }, 20000);
}

init();
