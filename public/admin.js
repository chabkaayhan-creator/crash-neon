
const $ = id => document.getElementById(id);

const RIAL_PER_COIN = 100000;

let adminData = null;

function rial(value) {
  return (Number(value || 0) * RIAL_PER_COIN)
    .toLocaleString("fa-IR") + " ریال";
}

async function adminApi(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || "خطا");
  }

  return result;
}

function message(id, text) {
  $(id).textContent = text;
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function showPanel() {
  $("adminLogin").classList.add("hidden");
  $("adminPanel").classList.remove("hidden");
}

function renderUsers() {
  const search = $("searchUser").value.trim().toLowerCase();

  const users = adminData.users.filter(user =>
    user.username.toLowerCase().includes(search)
  );

  $("usersList").innerHTML = users.map(user => `
    <div class="user-item">
      <span>${escapeHTML(user.username)}</span>
      <span>${rial(user.coins)}</span>
      <button class="small choose-user"
        data-user="${escapeHTML(user.username)}">انتخاب</button>
    </div>
  `).join("") || "<p>کاربری پیدا نشد.</p>";

  document.querySelectorAll(".choose-user").forEach(button => {
    button.addEventListener("click", () => {
      $("coinUsername").value = button.dataset.user;
    });
  });
}

function renderLedger() {
  $("ledger").innerHTML = adminData.ledger.map(item => `
    <div class="ledger-item">
      <span>${escapeHTML(item.username)}</span>
      <span>
        ${item.amount > 0 ? "+" : ""}
        ${rial(item.amount)}
      </span>
      <span>${escapeHTML(item.reason)}</span>
      <small>${escapeHTML(new Date(item.time).toLocaleString("fa-IR"))}</small>
    </div>
  `).join("") || "<p>تراکنشی وجود ندارد.</p>";
}

function renderRounds() {
  $("rounds").innerHTML = adminData.rounds.map(round => `
    <div class="round-item">
      <span>دور ${round.roundId}</span>
      <strong>${Number(round.crashAt).toFixed(2)}x</strong>
      <small>${escapeHTML(new Date(round.time).toLocaleString("fa-IR"))}</small>
    </div>
  `).join("") || "<p>هنوز دوری ثبت نشده است.</p>";
}

function renderScheduledCrash() {
  const planned = adminData.scheduledCrash;

  if (planned) {
    message(
      "scheduledCrashMessage",
      `برنامه ثبت‌شده: دور ${planned.roundId} با ضریب ${planned.crashAt}x`
    );

    $("targetRound").value = planned.roundId;
    $("targetCrash").value = planned.crashAt;
  } else {
    message(
      "scheduledCrashMessage",
      "هیچ نتیجه‌ای برنامه‌ریزی نشده است."
    );
  }
}

async function loadData() {
  adminData = await adminApi("/api/admin/data");

  $("minCrash").value = adminData.settings.minCrash;
  $("maxCrash").value = adminData.settings.maxCrash;

  renderUsers();
  renderLedger();
  renderRounds();
  renderScheduledCrash();
}

// ورود مدیر
$("adminLoginBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/login", "POST", {
      username: $("adminUsername").value,
      password: $("adminPassword").value
    });

    showPanel();
    await loadData();

    message("adminMessage", "");
  } catch (error) {
    message("adminMessage", error.message);
  }
});

// جست‌وجوی کاربران
$("searchUser").addEventListener("input", () => {
  if (adminData) renderUsers();
});

// تغییر موجودی با ریال
$("changeCoinsBtn").addEventListener("click", async () => {
  try {
    const amountRial = Number($("coinAmount").value);

    if (
      !Number.isSafeInteger(amountRial) ||
      amountRial === 0 ||
      amountRial % RIAL_PER_COIN !== 0
    ) {
      throw new Error(
        "مبلغ باید غیرصفر و مضربی از ۱۰۰٬۰۰۰ ریال باشد."
      );
    }

    const amountCoins = amountRial / RIAL_PER_COIN;

    const result = await adminApi("/api/admin/coins", "POST", {
      username: $("coinUsername").value.trim(),
      amount: amountCoins
    });

    message(
      "coinMessage",
      "موجودی جدید: " + rial(result.user.coins)
    );

    $("coinAmount").value = "";

    await loadData();
  } catch (error) {
    message("coinMessage", error.message);
  }
});

// تنظیم ضرایب
$("saveSettingsBtn").addEventListener("click", async () => {
  try {
    const result = await adminApi("/api/admin/settings", "POST", {
      minCrash: Number($("minCrash").value),
      maxCrash: Number($("maxCrash").value)
    });

    message(
      "settingsMessage",
      "تنظیمات ذخیره شد: " +
      result.settings.minCrash + " تا " +
      result.settings.maxCrash
    );

    await loadData();
  } catch (error) {
    message("settingsMessage", error.message);
  }
});

// تعیین نتیجه برنامه‌ریزی‌شده
$("saveScheduledCrashBtn").addEventListener("click", async () => {
  try {
    const roundId = Number($("targetRound").value);
    const crashAt = Number($("targetCrash").value);

    if (!Number.isInteger(roundId) || roundId < 1) {
      throw new Error("شماره دور معتبر نیست.");
    }

    if (!Number.isFinite(crashAt) || crashAt < 1.01 || crashAt > 1000) {
      throw new Error("ضریب باید بین 1.01 و 1000 باشد.");
    }

    await adminApi("/api/admin/schedule-crash", "POST", {
      roundId,
      crashAt
    });

    await loadData();

    message(
      "scheduledCrashMessage",
      "برنامه ثبت شد و باید به بازیکنان اعلام شود."
    );
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  }
});

// لغو برنامه
$("clearScheduledCrashBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/clear-scheduled-crash", "POST");

    $("targetRound").value = "";
    $("targetCrash").value = "";

    await loadData();

    message("scheduledCrashMessage", "برنامه لغو شد.");
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  }
});

// خروج مدیر
$("adminLogoutBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/logout", "POST");
    location.reload();
  } catch (error) {
    message("adminMessage", error.message);
  }
});
