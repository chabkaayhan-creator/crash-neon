const $ = id => document.getElementById(id);

let loggedIn = false;
let latestGame = null;

async function api(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "خطا در ارتباط با سرور");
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

  if (user) {
    $("balance").textContent = user.coins.toLocaleString("fa-IR") + " سکه";
  } else {
    $("balance").textContent = "۰ سکه";
  }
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
      crashed: "سقوط کرد!"
    };

    $("gameStatus").textContent = status[data.phase] || "";

    const rocketPosition = Math.min(
      90,
      Math.max(8, 8 + (Number(data.multiplier) - 1) * 8)
    );
    document.querySelector(".rocket").style.left = rocketPosition + "%";

    const bet = data.myBet;
    $("betBtn").disabled =
      !loggedIn || data.phase !== "waiting" || !!bet;

    $("cashoutBtn").disabled =
      !loggedIn || data.phase !== "running" ||
      !bet || bet.cashedOut;

    if (bet) {
      if (bet.cashedOut) {
        showMessage(
          "betMessage",
          "برداشت انجام شد؛ ضریب: " + bet.cashoutMultiplier + "x"
        );
      } else if (data.phase === "crashed") {
        showMessage("betMessage", "این شرط با سقوط دور از دست رفت.");
      } else {
        showMessage("betMessage", "شرط فعال: " + bet.amount + " سکه");
      }
    }

    $("history").replaceChildren();
    for (const item of data.history) {
      const span = document.createElement("span");
      span.textContent = Number(item.crashAt).toFixed(2) + "x";
      $("history").appendChild(span);
    }
  } catch (error) {
    showMessage("betMessage", error.message);
  }
}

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


$("registerBtn").addEventListener("click", async () => {
  if (!$("acceptRules").checked) {
    showMessage("authMessage", "برای ثبت‌نام باید قوانین و مقررات را بپذیرید.");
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

$("logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/logout", "POST");
    setLoggedIn(null);
    showMessage("authMessage", "از حساب خارج شدی");
  } catch (error) {
    showMessage("betMessage", error.message);
  }
});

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
