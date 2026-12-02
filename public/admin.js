
const $ = id => document.getElementById(id);

let adminData = null;
let ledgerSearch = "";
let loading = false;

function rial(value) {
  return Number(value || 0).toLocaleString("fa-IR") + " ریال";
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

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "نامشخص";
  return date.toLocaleString("fa-IR");
}

function message(id, text) {
  const element = $(id);
  if (element) element.textContent = text;
}

async function adminApi(url, method = "GET", data) {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: data !== undefined ? JSON.stringify(data) : undefined
  });

  const result = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(result.error || "درخواست ناموفق بود.");
  }

  return result;
}

function setButtonBusy(id, busy, busyText = "در حال انجام...") {
  const button = $(id);
  if (!button) return;

  if (busy) {
    button.dataset.oldText = button.textContent;
    button.textContent = busyText;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.oldText || button.textContent;
    button.disabled = false;
  }
}

/* ابزارهای پیشرفته */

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

      <button id="exportUsersBtn" type="button">
        👥 دانلود فهرست کاربران
      </button>
    </div>

    <p id="adminToolsMessage" role="status"></p>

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
        grid-template-columns: repeat(auto-fit, minmax(145px, 1fr));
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

      .admin-tools button:disabled {
        opacity: .5;
        cursor: wait;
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

      #adminToolsMessage {
        color: #ddd;
        min-height: 20px;
      }
    </style>
  `;

  panel.prepend(tools);

  const ledger = $("ledger");

  if (ledger && !$("ledgerSearch")) {
    const search = document.createElement("input");
    search.id = "ledgerSearch";
    search.type = "search";
    search.placeholder = "جست‌وجوی تراکنش بر اساس نام، مبلغ یا توضیحات...";

    ledger.parentElement.insertBefore(search, ledger);

    search.addEventListener("input", () => {
      ledgerSearch = search.value.trim().toLowerCase();
      renderLedger();
    });
  }

  $("refreshAdminBtn").addEventListener("click", async () => {
    try {
      await loadData();
      message("adminToolsMessage", "اطلاعات به‌روزرسانی شد.");
    } catch (error) {
      message("adminToolsMessage", error.message);
    }
  });

  $("exportLedgerBtn").addEventListener("click", exportLedger);
  $("exportUsersBtn").addEventListener("click", exportUsers);
}

/* آمار کلی */

function renderStats() {
  if (!adminData || !$("adminStats")) return;

  const users = adminData.users || [];
  const ledger = adminData.ledger || [];
  const rounds = adminData.rounds || [];

  const totalBalance = users.reduce(
    (sum, user) => sum + Number(user.coins || 0),
    0
  );

  const positiveTransactions = ledger
    .filter(item => Number(item.amount) > 0)
    .reduce((sum, item) => sum + Number(item.amount), 0);

  const negativeTransactions = ledger
    .filter(item => Number(item.amount) < 0)
    .reduce((sum, item) => sum + Math.abs(Number(item.amount)), 0);

  const stats = [
    ["تعداد کاربران", users.length],
    ["مجموع موجودی کاربران", rial(totalBalance)],
    ["تعداد تراکنش‌ها", ledger.length],
    ["تعداد دورهای ثبت‌شده", rounds.length],
    ["مجموع افزایش موجودی", rial(positiveTransactions)],
    ["مجموع کاهش موجودی", rial(negativeTransactions)]
  ];

  $("adminStats").innerHTML = stats.map(([label, value]) => `
    <div class="admin-stat">
      <small>${escapeHTML(label)}</small>
      <strong>${escapeHTML(value)}</strong>
    </div>
  `).join("");
}

/* خروجی CSV */

function csvCell(value) {
  let text = String(value ?? "");

  // جلوگیری از اجرای فرمول‌های خطرناک در نرم‌افزارهای صفحه‌گسترده
  if (/^[\s]*[=+\-@]/.test(text)) {
    text = "'" + text;
  }

  return '"' + text.replace(/"/g, '""') + '"';
}

function downloadCSV(filename, rows) {
  const csv = "\uFEFF" + rows
    .map(row => row.map(csvCell).join(","))
    .join("\r\n");

  const blob = new Blob([csv], {
    type: "text/csv;charset=utf-8;"
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = filename;

  document.body.appendChild(link);
  link.click();
  link.remove();

  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
      formatDate(item.time)
    ]);
  });

  downloadCSV("crash-neon-transactions.csv", rows);
  message("adminToolsMessage", "گزارش تراکنش‌ها آماده شد.");
}

function exportUsers() {
  const users = adminData?.users || [];

  if (!users.length) {
    message("adminToolsMessage", "کاربری برای دانلود وجود ندارد.");
    return;
  }

  const rows = [
    ["نام کاربری", "موجودی به ریال"]
  ];

  users.forEach(user => {
    rows.push([
      user.username,
      user.coins
    ]);
  });

  downloadCSV("crash-neon-users.csv", rows);
  message("adminToolsMessage", "فهرست کاربران آماده شد.");
}

/* نمایش پنل */

function showPanel() {
  if ($("adminLogin")) {
    $("adminLogin").classList.add("hidden");
  }

  if ($("adminPanel")) {
    $("adminPanel").classList.remove("hidden");
  }
}

/* کاربران */

function renderUsers() {
  if (!adminData || !$("usersList")) return;

  const search = ($("searchUser")?.value || "")
    .trim()
    .toLowerCase();

  const users = (adminData.users || []).filter(user =>
    String(user.username || "").toLowerCase().includes(search)
  );

  $("usersList").innerHTML = users.map(user => `
    <div class="user-item">
      <span>${escapeHTML(user.username)}</span>
      <span>${escapeHTML(rial(user.coins))}</span>
      <button
        class="small choose-user"
        type="button"
        data-user="${escapeHTML(user.username)}">
        انتخاب
      </button>
    </div>
  `).join("") || "<p>کاربری پیدا نشد.</p>";
}

$("usersList")?.addEventListener("click", event => {
  const button = event.target.closest(".choose-user");
  if (!button || !$("coinUsername")) return;

  $("coinUsername").value = button.dataset.user || "";
});

/* تراکنش‌ها */

function renderLedger() {
  if (!adminData || !$("ledger")) return;

  const ledger = adminData.ledger || [];

  const filtered = ledger.filter(item => {
    const searchable = [
      item.username,
      item.reason,
      item.amount,
      formatDate(item.time)
    ].join(" ").toLowerCase();

    return searchable.includes(ledgerSearch);
  });

  $("ledger").innerHTML = filtered.map(item => {
    const amount = Number(item.amount || 0);

    return `
      <div class="ledger-item">
        <span>${escapeHTML(item.username)}</span>
        <span>
          ${amount > 0 ? "+" : ""}
          ${escapeHTML(rial(amount))}
        </span>
        <span>${escapeHTML(item.reason)}</span>
        <small>${escapeHTML(formatDate(item.time))}</small>
      </div>
    `;
  }).join("") || "<p>تراکنشی پیدا نشد.</p>";
}

/* تاریخچه دورها */

function renderRounds() {
  if (!$("rounds")) return;

  $("rounds").innerHTML = (adminData?.rounds || []).map(round => {
    const multiplier = Number(round.crashAt);

    return `
      <div class="round-item">
        <span>دور ${escapeHTML(round.roundId)}</span>
        <strong>
          ${Number.isFinite(multiplier) ? multiplier.toFixed(2) : "—"}x
        </strong>
        <small>${escapeHTML(formatDate(round.time))}</small>
      </div>
    `;
  }).join("") || "<p>هنوز دوری ثبت نشده است.</p>";
}

/* برنامه دور */

function renderScheduledCrash() {
  const planned = adminData?.scheduledCrash;

  if (planned) {
    message(
      "scheduledCrashMessage",
      `برنامه ثبت‌شده: دور ${planned.roundId} با ضریب ${planned.crashAt}x`
    );

    if ($("targetRound")) {
      $("targetRound").value = planned.roundId;
    }

    if ($("targetCrash")) {
      $("targetCrash").value = planned.crashAt;
    }
  } else {
    message(
      "scheduledCrashMessage",
      "هیچ نتیجه‌ای برنامه‌ریزی نشده است."
    );

    if ($("targetRound")) $("targetRound").value = "";
    if ($("targetCrash")) $("targetCrash").value = "";
  }
}

/* دریافت اطلاعات */

async function loadData() {
  if (loading) return;

  loading = true;

  try {
    adminData = await adminApi("/api/admin/data");

    if ($("minCrash")) {
      $("minCrash").value = adminData.settings?.minCrash ?? "";
    }

    if ($("maxCrash")) {
      $("maxCrash").value = adminData.settings?.maxCrash ?? "";
    }

    renderStats();
    renderUsers();
    renderLedger();
    renderRounds();
    renderScheduledCrash();
  } finally {
    loading = false;
  }
}

/* ورود مدیر */

$("adminLoginBtn")?.addEventListener("click", async () => {
  setButtonBusy("adminLoginBtn", true, "در حال ورود...");

  try {
    await adminApi("/api/admin/login", "POST", {
      username: $("adminUsername")?.value || "",
      password: $("adminPassword")?.value || ""
    });

    showPanel();
    setupAdvancedTools();
    await loadData();

    message("adminMessage", "");
  } catch (error) {
    message("adminMessage", error.message);
  } finally {
    setButtonBusy("adminLoginBtn", false);
  }
});

/* ورود با کلید Enter */

["adminUsername", "adminPassword"].forEach(id => {
  $(id)?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      $("adminLoginBtn")?.click();
    }
  });
});

/* جست‌وجوی کاربران */

$("searchUser")?.addEventListener("input", renderUsers);

/* تغییر موجودی */

$("changeCoinsBtn")?.addEventListener("click", async () => {
  setButtonBusy("changeCoinsBtn", true, "در حال ثبت...");

  try {
    const amount = Number($("coinAmount")?.value);

    if (!Number.isSafeInteger(amount) || amount === 0) {
      throw new Error("مبلغ ریالی معتبر وارد کن.");
    }

    const username = $("coinUsername")?.value.trim();

    if (!username) {
      throw new Error("نام کاربری را وارد کن.");
    }

    const result = await adminApi("/api/admin/coins", "POST", {
      username,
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
  } finally {
    setButtonBusy("changeCoinsBtn", false);
  }
});

/* تنظیمات ضرایب */

$("saveSettingsBtn")?.addEventListener("click", async () => {
  setButtonBusy("saveSettingsBtn", true, "در حال ذخیره...");

  try {
    const minCrash = Number($("minCrash")?.value);
    const maxCrash = Number($("maxCrash")?.value);

    if (
      !Number.isFinite(minCrash) ||
      !Number.isFinite(maxCrash) ||
      minCrash < 1.01 ||
      maxCrash < minCrash
    ) {
      throw new Error("محدوده ضرایب معتبر نیست.");
    }

    const result = await adminApi("/api/admin/settings", "POST", {
      minCrash,
      maxCrash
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
  } finally {
    setButtonBusy("saveSettingsBtn", false);
  }
});

/* ثبت برنامه دور */

$("saveScheduledCrashBtn")?.addEventListener("click", async () => {
  setButtonBusy("saveScheduledCrashBtn", true, "در حال ثبت...");

  try {
    const roundId = Number($("targetRound")?.value);
    const crashAt = Number($("targetCrash")?.value);

    if (!Number.isInteger(roundId) || roundId < 1) {
      throw new Error("شماره دور معتبر نیست.");
    }

    if (
      !Number.isFinite(crashAt) ||
      crashAt < 1.01 ||
      crashAt > 1000
    ) {
      throw new Error("ضریب باید بین 1.01 و 1000 باشد.");
    }

    await adminApi("/api/admin/schedule-crash", "POST", {
      roundId,
      crashAt
    });

    await loadData();
    message("scheduledCrashMessage", "برنامه ثبت شد.");
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  } finally {
    setButtonBusy("saveScheduledCrashBtn", false);
  }
});

/* لغو برنامه دور */

$("clearScheduledCrashBtn")?.addEventListener("click", async () => {
  setButtonBusy("clearScheduledCrashBtn", true, "در حال لغو...");

  try {
    await adminApi("/api/admin/clear-scheduled-crash", "POST");

    await loadData();
    message("scheduledCrashMessage", "برنامه لغو شد.");
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  } finally {
    setButtonBusy("clearScheduledCrashBtn", false);
  }
});

/* خروج مدیر */

$("adminLogoutBtn")?.addEventListener("click", async () => {
  setButtonBusy("adminLogoutBtn", true, "در حال خروج...");

  try {
    await adminApi("/api/admin/logout", "POST");
    location.reload();
  } catch (error) {
    message("adminMessage", error.message);
    setButtonBusy("adminLogoutBtn", false);
  }
});

/* بررسی نشست قبلی مدیر */

async function initAdmin() {
  try {
    await loadData();
    showPanel();
    setupAdvancedTools();
  } catch {
    // اگر مدیر وارد نشده باشد، صفحه ورود نمایش داده می‌شود.
  }
}

initAdmin();
