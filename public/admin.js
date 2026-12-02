
const $ = id => document.getElementById(id);

let adminData = null;
let ledgerSearch = "";

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
}

async function adminApi(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: data ? JSON.stringify(data) : undefined
  });

  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "خطا");
  return result;
}

function message(id, text) {
  const element = $(id);
  if (element) element.textContent = text;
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

/* ابزارهای جدید پنل مدیریت */

function setupAdvancedTools() {
  if ($("advancedAdminTools")) return;

  const panel = $("adminPanel");
  if (!panel) return;

  const tools = document.createElement("section");
  tools.id = "advancedAdminTools";
  tools.innerHTML = `
    <h2>آمار و ابزارهای مدیریت</h2>

    <div id="adminStats" class="admin-stats"></div>

    <div class="admin-tools">
      <button id="refreshAdminBtn" type="button">
        🔄 به‌روزرسانی اطلاعات
      </button>

      <button id="exportLedgerBtn" type="button">
        📥 دانلود گزارش تراکنش‌ها
      </button>
    </div>

    <p id="adminToolsMessage"></p>

    <style>
      #advancedAdminTools {
        margin: 20px 0;
        padding: 18px;
        border: 1px solid #642020;
        border-radius: 14px;
        background: #160909;
        color: white;
      }

      #advancedAdminTools h2 {
        color: #ff4545;
        margin-top: 0;
      }

      .admin-stats {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
        gap: 12px;
        margin: 15px 0;
      }

      .admin-stat {
        background: #260d0d;
        border: 1px solid #713030;
        border-radius: 10px;
        padding: 14px;
        overflow-wrap: anywhere;
      }

      .admin-stat small {
        display: block;
        color: #bbb;
        margin-bottom: 8px;
      }

      .admin-stat strong {
        color: #ff6565;
        font-size: 17px;
      }

      .admin-tools {
        display: flex;
        flex-wrap: wrap;
        gap: 10px;
      }

      .admin-tools button {
        cursor: pointer;
        padding: 11px 16px;
        border: 0;
        border-radius: 8px;
        background: #b91c1c;
        color: white;
        font-weight: bold;
      }

      .admin-tools button:hover {
        background: #ef3030;
      }

      #ledgerSearch {
        width: 100%;
        box-sizing: border-box;
        padding: 11px;
        margin: 10px 0;
        border-radius: 8px;
        border: 1px solid #713030;
        background: #170909;
        color: white;
      }
    </style>
  `;

  panel.prepend(tools);

  const ledger = $("ledger");

  if (ledger && !$("ledgerSearch")) {
    const search = document.createElement("input");
    search.id = "ledgerSearch";
    search.placeholder = "جست‌وجوی تراکنش بر اساس نام یا توضیحات...";
    search.type = "search";

    ledger.parentElement.insertBefore(search, ledger);

    search.addEventListener("input", () => {
      ledgerSearch = search.value.trim().toLowerCase();
      renderLedger();
    });
  }

  $("refreshAdminBtn").addEventListener("click", async () => {
    try {
      await loadData();
      message("adminToolsMessage", "اطلاعات با موفقیت به‌روزرسانی شد.");
    } catch (error) {
      message("adminToolsMessage", error.message);
    }
  });

  $("exportLedgerBtn").addEventListener("click", exportLedger);
}

function renderStats() {
  const users = adminData.users || [];
  const ledger = adminData.ledger || [];
  const rounds = adminData.rounds || [];

  const totalCoins = users.reduce(
    (sum, user) => sum + Number(user.coins || 0),
    0
  );

  const stats = [
    ["تعداد کاربران", users.length],
    ["مجموع موجودی کاربران", rial(totalCoins)],
    ["تعداد تراکنش‌ها", ledger.length],
    ["تعداد دورهای ثبت‌شده", rounds.length]
  ];

  $("adminStats").innerHTML = stats.map(([label, value]) => `
    <div class="admin-stat">
      <small>${escapeHTML(label)}</small>
      <strong>${escapeHTML(value)}</strong>
    </div>
  `).join("");
}

function exportLedger() {
  const ledger = adminData?.ledger || [];

  if (!ledger.length) {
    message("adminToolsMessage", "تراکنشی برای دانلود وجود ندارد.");
    return;
  }

  const rows = [
    ["نام کاربر", "مبلغ به ریال", "توضیحات", "تاریخ"]
  ];

  ledger.forEach(item => {
    rows.push([
      item.username,
      item.amount,
      item.reason,
      new Date(item.time).toLocaleString("fa-IR")
    ]);
  });

  const csv = "\uFEFF" + rows.map(row =>
    row.map(value =>
      '"' + String(value ?? "").replace(/"/g, '""') + '"'
    ).join(",")
  ).join("\r\n");

  const blob = new Blob([csv], {
    type: "text/csv;charset=utf-8;"
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = "crash-neon-transactions.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();

  URL.revokeObjectURL(url);

  message("adminToolsMessage", "گزارش تراکنش‌ها آماده شد.");
}

/* نمایش پنل */

function showPanel() {
  $("adminLogin").classList.add("hidden");
  $("adminPanel").classList.remove("hidden");
}

/* کاربران */

function renderUsers() {
  const search = $("searchUser").value.trim().toLowerCase();

  const users = (adminData.users || []).filter(user =>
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

/* تراکنش‌ها */

function renderLedger() {
  const ledger = adminData.ledger || [];

  const filtered = ledger.filter(item => {
    const searchable = [
      item.username,
      item.reason,
      item.amount
    ].join(" ").toLowerCase();

    return searchable.includes(ledgerSearch);
  });

  $("ledger").innerHTML = filtered.map(item => `
    <div class="ledger-item">
      <span>${escapeHTML(item.username)}</span>
      <span>
        ${item.amount > 0 ? "+" : ""}
        ${rial(item.amount)}
      </span>
      <span>${escapeHTML(item.reason)}</span>
      <small>${escapeHTML(new Date(item.time).toLocaleString("fa-IR"))}</small>
    </div>
  `).join("") || "<p>تراکنشی پیدا نشد.</p>";
}

/* تاریخچه دورها */

function renderRounds() {
  $("rounds").innerHTML = (adminData.rounds || []).map(round => `
    <div class="round-item">
      <span>دور ${escapeHTML(round.roundId)}</span>
      <strong>${Number(round.crashAt).toFixed(2)}x</strong>
      <small>${escapeHTML(new Date(round.time).toLocaleString("fa-IR"))}</small>
    </div>
  `).join("") || "<p>هنوز دوری ثبت نشده است.</p>";
}

/* برنامه دور */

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

/* دریافت اطلاعات */

async function loadData() {
  adminData = await adminApi("/api/admin/data");

  $("minCrash").value = adminData.settings.minCrash;
  $("maxCrash").value = adminData.settings.maxCrash;

  renderStats();
  renderUsers();
  renderLedger();
  renderRounds();
  renderScheduledCrash();
}

/* ورود مدیر */

$("adminLoginBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/login", "POST", {
      username: $("adminUsername").value,
      password: $("adminPassword").value
    });

    showPanel();
    setupAdvancedTools();
    await loadData();

    message("adminMessage", "");
  } catch (error) {
    message("adminMessage", error.message);
  }
});

/* جست‌وجوی کاربران */

$("searchUser").addEventListener("input", () => {
  if (adminData) renderUsers();
});

/* تغییر موجودی */

$("changeCoinsBtn").addEventListener("click", async () => {
  try {
    const amount = Number($("coinAmount").value);

    if (!Number.isSafeInteger(amount) || amount === 0) {
      throw new Error("مبلغ ریالی معتبر وارد کن.");
    }

    const result = await adminApi("/api/admin/coins", "POST", {
      username: $("coinUsername").value.trim(),
      amount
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

/* تنظیمات ضرایب */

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

/* ثبت برنامه دور */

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
      "برنامه ثبت شد."
    );
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  }
});

/* لغو برنامه دور */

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

/* خروج مدیر */

$("adminLogoutBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/logout", "POST");
    location.reload();
  } catch (error) {
    message("adminMessage", error.message);
  }
});

