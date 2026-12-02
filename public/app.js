
const $ = id => document.getElementById(id);

let loggedIn = false;
let latestGame = null;
let lastPhase = null;

let refreshing = false;
let refreshTimer = null;

const rocket = document.querySelector(".rocket");
const track = document.querySelector(".track");

let animationFrame = null;
let targetProgress = 0;
let currentProgress = 0;
let currentPhase = "waiting";
let lastFrameTime = 0;

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
}

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined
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

function setLoggedIn(user) {
  loggedIn = !!user;

  $("authPanel").classList.toggle("hidden", loggedIn);
  $("gamePanel").classList.toggle("hidden", !loggedIn);
  $("logoutBtn").classList.toggle("hidden", !loggedIn);

  $("balance").textContent = user
    ? rial(user.coins)
    : "۰ ریال";
}

/* محاسبه موقعیت موشک */

function getRocketPosition(progress) {
  const width = track ? track.clientWidth : 600;
  const height = track ? track.clientHeight : 180;

  const rocketWidth = rocket ? rocket.offsetWidth : 100;
  const rocketHeight = rocket ? rocket.offsetHeight : 80;

  const maxLeft = Math.max(0, width - rocketWidth - 12);
  const maxBottom = Math.max(15, height - rocketHeight - 5);

  const horizontal = 0.08 * maxLeft + progress * 0.92 * maxLeft;
  const vertical = 15 + Math.sin(progress * Math.PI / 2) * (maxBottom - 15);

  return { horizontal, vertical };
}

/* حرکت پیوسته با requestAnimationFrame */

function drawRocket(timestamp) {
  if (!rocket) return;

  if (!lastFrameTime) lastFrameTime = timestamp;

  const delta = Math.min((timestamp - lastFrameTime) / 1000, 0.05);
  lastFrameTime = timestamp;

  const smoothing = 1 - Math.exp(-delta * 7);

  currentProgress += (targetProgress - currentProgress) * smoothing;

  if (Math.abs(targetProgress - currentProgress) < 0.0005) {
    currentProgress = targetProgress;
  }

  const position = getRocketPosition(currentProgress);

  rocket.style.left = position.horizontal + "px";
  rocket.style.bottom = position.vertical + "px";

  animationFrame = requestAnimationFrame(drawRocket);
}

function startRocketAnimation() {
  if (animationFrame || !rocket) return;

  lastFrameTime = 0;
  animationFrame = requestAnimationFrame(drawRocket);
}

function stopRocketAnimation() {
  if (animationFrame) {
    cancelAnimationFrame(animationFrame);
    animationFrame = null;
  }
}

/* دریافت وضعیت موشک از سرور */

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
      rocket.style.left = "8%";
      rocket.style.bottom = "15px";
    }
  }

  if (data.phase === "running") {
    if (lastPhase !== "running") {
      rocket.classList.remove("exploded");
      currentProgress = Math.max(currentProgress, progress);
    }

    targetProgress = Math.max(targetProgress, progress);
  }

  if (data.phase === "crashed") {
    if (lastPhase !== "crashed") {
      rocket.classList.add("exploded");
    }

    targetProgress = Math.max(targetProgress, progress);
  }

  currentPhase = data.phase;
  lastPhase = data.phase;
}

/* بروزرسانی بازی */

async function refresh() {
  if (refreshing) return;

  if (refreshTimer) {
    clearTimeout(refreshTimer);
    refreshTimer = null;
  }

  refreshing = true;

  try {
    const data = await api("/api/game");
    latestGame = data;

    if (data.user) {
      setLoggedIn(data.user);
    } else {
      setLoggedIn(null);
    }

    $("multiplier").textContent =
      Number(data.multiplier).toFixed(2) + "x";

    const status = {
      waiting: "در انتظار شروع دور بعدی...",
      running: "ضریب در حال افزایش است!",
      crashed: "💥 سقوط کرد!"
    };

    $("gameStatus").textContent = status[data.phase] || "";

    updateRocket(data);

    const bet = data.myBet;

    $("betBtn").disabled =
      !loggedIn || data.phase !== "waiting" || !!bet;

    $("cashoutBtn").disabled =
      !loggedIn ||
      data.phase !== "running" ||
      !bet ||
      bet.cashedOut;

    if (bet) {
      if (bet.cashedOut) {
        showMessage(
          "betMessage",
          "برداشت انجام شد؛ ضریب: " +
          bet.cashoutMultiplier + "x"
        );
      } else if (data.phase === "crashed") {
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

    $("history").replaceChildren();

    for (const item of (data.history || [])) {
      const span = document.createElement("span");

      span.textContent =
        Number(item.crashAt).toFixed(2) + "x";

      $("history").appendChild(span);
    }

  } catch (error) {
    showMessage("betMessage", error.message);

  } finally {
    refreshing = false;

    const delay = document.hidden ? 1500 : 250;

    refreshTimer = setTimeout(refresh, delay);
  }
}

/* ورود */

$("loginBtn").addEventListener("click", async () => {
  try {
    const result = await api("/api/login", "POST", {
      username: $("username").value,
      password: $("password").value
    });

    setLoggedIn(result.user);
    showMessage("authMessage", "");
    refresh();

  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

/* ثبت‌نام */

$("registerBtn").addEventListener("click", async () => {
  if (!$("acceptRules").checked) {
    showMessage(
      "authMessage",
      "برای ثبت‌نام باید قوانین و مقررات را بپذیرید."
    );
    return;
  }

  try {
    const result = await api("/api/register", "POST", {
      username: $("username").value,
      password: $("password").value
    });

    setLoggedIn(result.user);
    showMessage("authMessage", "حساب ساخته شد!");
    refresh();

  } catch (error) {
    showMessage("authMessage", error.message);
  }
});

/* خروج */

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", "POST");

    setLoggedIn(null);
    showMessage("authMessage", "از حساب خارج شدی");
    refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* ثبت شرط با ریال */

$("betBtn").addEventListener("click", async () => {
  try {
    const amountRial = Number($("betAmount").value);

    if (
      !Number.isSafeInteger(amountRial) ||
      amountRial < 100000 ||
      amountRial % 100000 !== 0
    ) {
      throw new Error(
        "مبلغ شرط باید حداقل ۱۰۰٬۰۰۰ ریال و مضربی از آن باشد."
      );
    }

    await api("/api/bet", "POST", {
      amount: amountRial
    });

    showMessage("betMessage", "شرط با موفقیت ثبت شد");
    refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* برداشت سود */

$("cashoutBtn").addEventListener("click", async () => {
  try {
    const result = await api("/api/cashout", "POST");

    showMessage(
      "betMessage",
      "برداشت موفق! " + rial(result.reward) + " دریافت کردی."
    );

    refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

/* هنگام تغییر اندازه صفحه */

window.addEventListener("resize", () => {
  if (rocket && latestGame) {
    const position = getRocketPosition(currentProgress);

    rocket.style.left = position.horizontal + "px";
    rocket.style.bottom = position.vertical + "px";
  }
});

/* مدیریت تب غیرفعال */

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    refresh();
  }
});

/* شروع برنامه */

async function init() {
  startRocketAnimation();

  try {
    const result = await api("/api/me");
    setLoggedIn(result.user);

  } catch {
    setLoggedIn(null);
  }

  refresh();
}

init();
