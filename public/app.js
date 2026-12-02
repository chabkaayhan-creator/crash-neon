
const $ = id => document.getElementById(id);

let loggedIn = false;
let latestGame = null;
let lastPhase = null;

const rocket = document.querySelector(".rocket");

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
  $(id).textContent = message;
}

function setLoggedIn(user) {
  loggedIn = !!user;

  $("authPanel").classList.toggle("hidden", loggedIn);
  $("gamePanel").classList.toggle("hidden", !loggedIn);
  $("logoutBtn").classList.toggle("hidden", !loggedIn);

  $("balance").textContent = user
    ? user.coins.toLocaleString("fa-IR") + " سکه"
    : "۰ سکه";
}

function updateRocket(data) {
  const multiplier = Number(data.multiplier) || 1;

  // پیشرفت حرکت موشک
  const progress = Math.max(
    0,
    Math.min(1, (multiplier - 1) / 4)
  );

  // حرکت افقی و قوسی
  const horizontal = 8 + progress * 82;
  const vertical = 15 + Math.sin(progress * Math.PI / 2) * 105;

  rocket.style.left = horizontal + "%";
  rocket.style.bottom = vertical + "px";

  // افکت سقوط و انفجار
  if (data.phase === "crashed" && lastPhase !== "crashed") {
    rocket.classList.add("exploded");
  }

  // آماده‌سازی موشک برای دور بعد
  if (data.phase === "waiting" && lastPhase !== "waiting") {
    rocket.classList.remove("exploded");
    rocket.style.left = "8%";
    rocket.style.bottom = "15px";
  }

  lastPhase = data.phase;
}

async function refresh() {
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
          "برداشت انجام شد؛ ضریب: " + bet.cashoutMultiplier + "x"
        );
      } else if (data.phase === "crashed") {
        showMessage(
          "betMessage",
          "این شرط با سقوط دور از دست رفت."
        );
      } else {
        showMessage(
          "betMessage",
          "شرط فعال: " + bet.amount + " سکه"
        );
      }
    }

    $("history").replaceChildren();

    for (const item of data.history) {
      const span = document.createElement("span");
      span.textContent =
        Number(item.crashAt).toFixed(2) + "x";

      $("history").appendChild(span);
    }
  } catch (error) {
    showMessage("betMessage", error.message);
  }
}

// ورود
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

// ثبت‌نام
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

// خروج
$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", "POST");
    setLoggedIn(null);
    showMessage("authMessage", "از حساب خارج شدی");
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// ثبت شرط
$("betBtn").addEventListener("click", async () => {
  try {
    const amount = Number($("betAmount").value);

    await api("/api/bet", "POST", { amount });

    showMessage("betMessage", "شرط با موفقیت ثبت شد");
    refresh();
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// برداشت سود
$("cashoutBtn").addEventListener("click", async () => {
  try {
    const result = await api("/api/cashout", "POST");

    showMessage(
      "betMessage",
      "برداشت موفق! " + result.reward + " سکه دریافت کردی."
    );

    refresh();
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// شروع برنامه
async function init() {
  try {
    const result = await api("/api/me");
    setLoggedIn(result.user);
  } catch {
    setLoggedIn(null);
  }

  refresh();
  setInterval(refresh, 300);
}

init();
