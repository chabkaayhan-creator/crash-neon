
const $ = id => document.getElementById(id);

let adminUsers = [];

async function adminApi(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || "خطا در ارتباط با سرور");
  }

  return data;
}

function message(id, text, success = false) {
  const element = $(id);
  if (!element) return;

  element.textContent = text;
  element.style.color = success ? "#35df91" : "#ff6262";
}

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
}

function showPanel(isLoggedIn) {
  if ($("adminLogin")) {
    $("adminLogin").style.display = isLoggedIn ? "none" : "block";
  }

  if ($("adminPanel")) {
    $("adminPanel").style.display = isLoggedIn ? "block" : "none";
  }
}

function renderUsers(users) {
  adminUsers = Array.isArray(users) ? users : [];

  const container = $("usersList");
  if (!container) return;

  if (!adminUsers.length) {
    container.innerHTML = "<p>کاربری پیدا نشد.</p>";
    return;
  }

  container.innerHTML = adminUsers.map(user => `
    <div class="admin-user">
      <div>
        <strong>${escapeHTML(user.username)}</strong>
        <small>شناسه: ${escapeHTML(user.id)}</small>
      </div>
      <div>
        <strong>${rial(user.balance)}</strong>
        <button
          type="button"
          class="select-user-btn"
          data-username="${escapeHTML(user.username)}">
          انتخاب کاربر
        </button>
      </div>
    </div>
  `).join("");

  container.querySelectorAll(".select-user-btn").forEach(button => {
    button.addEventListener("click", () => {
      if ($("coinUsername")) {
        $("coinUsername").value = button.dataset.username;
      }
    });
  });
}

function renderLedger(items) {
  const container = $("ledger");
  if (!container) return;

  if (!items || !items.length) {
    container.innerHTML = "<p>تراکنشی وجود ندارد.</p>";
    return;
  }

  container.innerHTML = items.map(item => `
    <div class="admin-ledger-item">
      <strong>${escapeHTML(item.username || "کاربر")}</strong>
      <span>${escapeHTML(item.type)}</span>
      <span>${rial(item.amount)}</span>
      <span>موجودی: ${rial(item.balance_after)}</span>
      <small>${escapeHTML(item.note || "")}</small>
      <small>${item.created_at
        ? new Date(item.created_at).toLocaleString("fa-IR")
        : ""}</small>
    </div>
  `).join("");
}

function renderRounds(items) {
  const container = $("rounds");
  if (!container) return;

  if (!items || !items.length) {
    container.innerHTML = "<p>هنوز دوری ثبت نشده است.</p>";
    return;
  }

  container.innerHTML = items.map(round => `
    <div class="admin-round-item">
      <strong>دور ${escapeHTML(round.id)}</strong>
      <span>وضعیت: ${escapeHTML(round.status)}</span>
      <span>ضریب:
        ${round.crash_point == null
          ? "—"
          : Number(round.crash_point).toFixed(2) + "x"}
      </span>
      <small>${round.created_at
        ? new Date(round.created_at).toLocaleString("fa-IR")
        : ""}</small>
    </div>
  `).join("");
}

async function loadData() {
  const data = await adminApi("/api/admin/data");

  renderUsers(data.users);
  renderLedger(data.ledger);
  renderRounds(data.rounds);

  if ($("minCrash")) {
    $("minCrash").value = data.settings.minCrash;
  }

  if ($("maxCrash")) {
    $("maxCrash").value = data.settings.maxCrash;
  }

  // اگر بخش آمار در HTML وجود داشته باشد، مقداردهی می‌شود.
  const stats = data.stats || {};

  const statUsers = $("statUsers");
  const statBalance = $("statBalance");
  const statRounds = $("statRounds");
  const statOnline = $("statOnline");

  if (statUsers) statUsers.textContent =
    Number(stats.users || 0).toLocaleString("fa-IR");

  if (statBalance) statBalance.textContent =
    rial(stats.totalBalance);

  if (statRounds) statRounds.textContent =
    Number(stats.rounds || 0).toLocaleString("fa-IR");

  if (statOnline) statOnline.textContent =
    Number(stats.online || 0).toLocaleString("fa-IR");
}

async function checkAdminLogin() {
  try {
    await adminApi("/api/admin/me");
    showPanel(true);
    await loadData();
  } catch {
    showPanel(false);
  }
}

// ورود مدیر
if ($("adminLoginBtn")) {
  $("adminLoginBtn").addEventListener("click", async () => {
    const username = $("adminUsername")?.value.trim();
    const password = $("adminPassword")?.value;

    if (!username || !password) {
      message("adminMessage", "نام کاربری و رمز عبور را وارد کنید.");
      return;
    }

    try {
      await adminApi("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ username, password })
      });

      message("adminMessage", "ورود موفق بود.", true);
      showPanel(true);
      await loadData();
    } catch (error) {
      message("adminMessage", error.message);
    }
  });
}

// جست‌وجوی کاربر
let searchTimeout;

if ($("searchUser")) {
  $("searchUser").addEventListener("input", () => {
    clearTimeout(searchTimeout);

    searchTimeout = setTimeout(async () => {
      try {
        const search = $("searchUser").value.trim();
        const data = await adminApi(
          "/api/admin/users?search=" + encodeURIComponent(search)
        );

        renderUsers(data.users);
      } catch (error) {
        message("coinMessage", error.message);
      }
    }, 300);
  });
}

// افزایش یا کاهش موجودی ریالی
if ($("changeCoinsBtn")) {
  $("changeCoinsBtn").addEventListener("click", async () => {
    const username = $("coinUsername")?.value.trim();
    const amount = Number($("coinAmount")?.value);

    if (!username) {
      message("coinMessage", "نام کاربری را وارد کنید.");
      return;
    }

    if (!Number.isSafeInteger(amount) || amount === 0) {
      message("coinMessage", "مبلغ معتبر وارد کنید.");
      return;
    }

    const user = adminUsers.find(
      item => item.username.toLowerCase() === username.toLowerCase()
    );

    if (!user) {
      message(
        "coinMessage",
        "کاربر در فهرست فعلی پیدا نشد. ابتدا جست‌وجو کنید."
      );
      return;
    }

    try {
      const result = await adminApi("/api/admin/coins", {
        method: "POST",
        body: JSON.stringify({
          userId: Number(user.id),
          amount,
          note: "تغییر موجودی توسط مدیر"
        })
      });

      message(
        "coinMessage",
        "موجودی جدید: " + rial(result.balance),
        true
      );

      await loadData();
    } catch (error) {
      message("coinMessage", error.message);
    }
  });
}

// ذخیره تنظیمات ضرایب
if ($("saveSettingsBtn")) {
  $("saveSettingsBtn").addEventListener("click", async () => {
    const minCrash = Number($("minCrash")?.value);
    const maxCrash = Number($("maxCrash")?.value);

    if (!Number.isFinite(minCrash) ||
        !Number.isFinite(maxCrash) ||
        minCrash < 1.01 ||
        maxCrash <= minCrash ||
        maxCrash > 1000) {
      message("settingsMessage", "محدوده ضرایب معتبر نیست.");
      return;
    }

    try {
      await adminApi("/api/admin/settings", {
        method: "POST",
        body: JSON.stringify({ minCrash, maxCrash })
      });

      message("settingsMessage", "تنظیمات ذخیره شد.", true);
    } catch (error) {
      message("settingsMessage", error.message);
    }
  });
}

// خروج مدیر
if ($("adminLogoutBtn")) {
  $("adminLogoutBtn").addEventListener("click", async () => {
    try {
      await adminApi("/api/admin/logout", {
        method: "POST"
      });

      showPanel(false);
    } catch (error) {
      message("adminMessage", error.message);
    }
  });
}

// شروع پنل
checkAdminLogin();
