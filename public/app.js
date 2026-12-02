
const $ = id => document.getElementById(id);

let loggedIn = false;
let latestGame = null;
let lastPhase = null;

let refreshing = false;
let refreshTimer = null;

const rocket = document.querySelector(".rocket");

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

function updateRocket(data) {
  if (!rocket) return;

  const multiplier = Number(data.multiplier) || 1;

  const progress = Math.max(
    0,
    Math.min(1, (multiplier - 1) / 4)
  );

  const horizontal = 8 + progress * 82;
  const vertical = 15 + Math.sin(progress * Math.PI / 2) * 105;

  rocket.style.left = horizontal + "%";
  rocket.style.bottom = vertical + "px";

  if (data.phase === "crashed" && lastPhase !== "crashed") {
    rocket.classList.add("exploded");
  }

  if (data.phase === "waiting" && lastPhase !== "waiting") {
    rocket.classList.remove("exploded");
    rocket.style.left = "8%";
    rocket.style.bottom = "15px";
  }

  lastPhase = data.phase;
}

async function refresh() {
  // جلوگیری از درخواست‌های هم‌زمان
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

    // در تب غیرفعال درخواست‌ها کمتر شوند
    const delay = document.hidden ? 1500 : 500;

    refreshTimer = setTimeout(refresh, delay);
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
    refresh();

  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

// ثبت شرط مستقیم با ریال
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

// برداشت سود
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

// شروع برنامه
async function init() {
  try {
    const result = await api("/api/me");
    setLoggedIn(result.user);

  } catch {
    setLoggedIn(null);
  }

  refresh();
}

init();
