
const $ = id => document.getElementById(id);

let loggedIn = false;
let currentUser = null;
let latestGame = null;
let refreshBusy = false;

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: data !== undefined ? JSON.stringify(data) : undefined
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

function updateRocket(multiplier) {
  const rocket = document.querySelector(".rocket");
  if (!rocket) return;

  const position = Math.min(
    90,
    Math.max(8, 8 + (Number(multiplier) - 1) * 8)
  );

  rocket.style.left = position + "%";
}

function animateGameDisplay() {
  const data = latestGame;
  let multiplier = Number(data?.multiplier || 1);

  if (data?.phase === "running" && Number.isFinite(Number(data.startedAt))) {
    const elapsed = Math.max(0, Date.now() - Number(data.startedAt));
    multiplier = Number(Math.exp(elapsed / 10000).toFixed(2));
    if (Number.isFinite(Number(data.crashAt))) {
      multiplier = Math.min(multiplier, Number(data.crashAt));
    }
  }

  const display = $("multiplier");
  if (display) display.textContent = multiplier.toFixed(2) + "x";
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
  const phase = data.phase;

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

async function refresh() {
  if (refreshBusy) return;
  refreshBusy = true;

  try {
    const data = await api("/api/game");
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

    if ($("plannedCrashNotice")) {
      $("plannedCrashNotice").textContent = "";
    }

    updateBetInterface(data);
    renderHistory(data.history);

  } catch (error) {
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

  setInterval(refresh, 500);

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
