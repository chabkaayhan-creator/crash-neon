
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
    if (!button.dataset.oldText) {
      button.dataset.oldText = button.textContent;
    }
    button.textContent = busyText;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.oldText || button.textContent;
    button.disabled = false;
    delete button.dataset.oldText;
  }
}

/* ابزارهای گزارش‌گیری */

function setupAdvancedTools() {
  if ($("advancedAdminTools")) return;

  const panel = $("adminPanel");
  if (!panel) return;

  const tools = document.createElement("section");
  tools.id = "advancedAdminTools";
  tools.className = "panel";

  tools.innerHTML = `
    <h3>ابزارهای مدیریت</h3>

    <div class="buttons">
      <button id="refreshAdminBtn" type="button">
        به‌روزرسانی اطلاعات
      </button>

      <button id="exportLedgerBtn" type="button" class="secondary">
        دانلود گزارش تراکنش‌ها
      </button>

      <button id="exportUsersBtn" type="button" class="secondary">
        دانلود فهرست کاربران
      </button>
    </div>

    <p id="adminToolsMessage" class="message" aria-live="polite"></p>
  `;

  panel.prepend(tools);

  const ledger = $("ledger");

  if (ledger && !$("ledgerSearch")) {
    const search = document.createElement("input");
    search.id = "ledgerSearch";
    search.type = "search";
    search.placeholder = "جست‌وجوی تراکنش...";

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
  if (!adminData) return;

  const stats = adminData.stats || {};

  if ($("statUsers")) {
    $("statUsers").textContent =
      Number(stats.users || 0).toLocaleString("fa-IR");
  }

  if ($("statBalance")) {
    $("statBalance").textContent = rial(stats.totalBalance);
  }

  if ($("statRounds")) {
    $("statRounds").textContent =
      Number(stats.rounds || 0).toLocaleString("fa-IR");
  }

  if ($("statOnline")) {
    $("statOnline").textContent =
      Number(stats.online || 0).toLocaleString("fa-IR");
  }
}

/* خروجی CSV */

function csvCell(value) {
  let text = String(value ?? "");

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
    ["شناسه", "نام کاربر", "نوع تراکنش", "مبلغ ریال",
      "موجودی پس از تراکنش", "توضیحات", "تاریخ"]
  ];

  ledger.forEach(item => {
    rows.push([
      item.id,
      item.username,
      item.type,
      item.amount,
      item.balance_after,
      item.note,
      formatDate(item.created_at)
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
    ["شناسه", "نام کاربری", "موجودی ریال", "تاریخ ثبت‌نام"]
  ];

  users.forEach(user => {
    rows.push([
      user.id,
      user.username,
      user.balance,
      formatDate(user.created_at)
    ]);
  });

  downloadCSV("crash-neon-users.csv", rows);
  message("adminToolsMessage", "فهرست کاربران آماده شد.");
}

/* نمایش پنل */

function showPanel() {
  $("adminLogin")?.classList.add("hidden");
  $("adminPanel")?.classList.remove("hidden");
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
      <span>${escapeHTML(rial(user.balance))}</span>

      <button
        class="small choose-user"
        type="button"
        data-user-id="${escapeHTML(user.id)}"
        data-username="${escapeHTML(user.username)}">
        انتخاب
      </button>
    </div>
  `).join("") || "<p>کاربری پیدا نشد.</p>";
}

$("usersList")?.addEventListener("click", event => {
  const button = event.target.closest(".choose-user");
  if (!button) return;

  if ($("coinUsername")) {
    $("coinUsername").value = button.dataset.username || "";
  }
});

/* تراکنش‌ها */

function renderLedger() {
  if (!adminData || !$("ledger")) return;

  const ledger = adminData.ledger || [];

  const filtered = ledger.filter(item => {
    const searchable = [
      item.username,
      item.type,
      item.note,
      item.amount,
      item.balance_after,
      formatDate(item.created_at)
    ].join(" ").toLowerCase();

    return searchable.includes(ledgerSearch);
  });

  $("ledger").innerHTML = filtered.map(item => {
    const amount = Number(item.amount || 0);

    return `
      <div class="ledger-item">
        <span>${escapeHTML(item.username || "نامشخص")}</span>

        <span>
          ${amount > 0 ? "+" : ""}
          ${escapeHTML(rial(amount))}
        </span>

        <span>${escapeHTML(item.note || item.type)}</span>

        <small>${escapeHTML(formatDate(item.created_at))}</small>
      </div>
    `;
  }).join("") || "<p>تراکنشی پیدا نشد.</p>";
}

/* تاریخچه دورها */

function renderRounds() {
  if (!$("rounds")) return;

  $("rounds").innerHTML = (adminData?.rounds || []).map(round => {
    const multiplier = Number(round.crash_point);

    return `
      <div class="round-item">
        <span>دور ${escapeHTML(round.id)}</span>

        <strong>
          ${Number.isFinite(multiplier)
            ? multiplier.toFixed(2) + "x"
            : "—"}
        </strong>

        <small>${escapeHTML(round.status)}</small>
        <small>${escapeHTML(formatDate(round.created_at))}</small>
      </div>
    `;
  }).join("") || "<p>هنوز دوری ثبت نشده است.</p>";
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

/* ورود با Enter */

["adminUsername", "adminPassword"].forEach(id => {
  $(id)?.addEventListener("keydown", event => {
    if (event.key === "Enter") {
      $("adminLoginBtn")?.click();
    }
  });
});

/* جست‌وجوی کاربران */

$("searchUser")?.addEventListener("input", renderUsers);

/* تغییر موجودی ریالی */

$("changeCoinsBtn")?.addEventListener("click", async () => {
  setButtonBusy("changeCoinsBtn", true, "در حال ثبت...");

  try {
    const username = $("coinUsername")?.value.trim();
    const amount = Number($("coinAmount")?.value);

    if (!username) {
      throw new Error("نام کاربری را وارد کن.");
    }

    if (!Number.isSafeInteger(amount) || amount === 0) {
      throw new Error("مبلغ ریالی معتبر وارد کن.");
    }

    const user = (adminData?.users || []).find(
      item => item.username.toLowerCase() === username.toLowerCase()
    );

    if (!user) {
      throw new Error("کاربر را ابتدا از فهرست انتخاب کن.");
    }

    const result = await adminApi("/api/admin/coins", "POST", {
      userId: Number(user.id),
      amount
    });

    message(
      "coinMessage",
      "موجودی جدید: " + rial(result.balance)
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
      maxCrash <= minCrash ||
      maxCrash > 1000
    ) {
      throw new Error("محدوده ضرایب معتبر نیست.");
    }

    await adminApi("/api/admin/settings", "POST", {
      minCrash,
      maxCrash
    });

    message("settingsMessage", "تنظیمات با موفقیت ذخیره شد.");
    await loadData();
  } catch (error) {
    message("settingsMessage", error.message);
  } finally {
    setButtonBusy("saveSettingsBtn", false);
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

/* بررسی نشست مدیر */

async function initAdmin() {
  try {
    await adminApi("/api/admin/me");
    showPanel();
    setupAdvancedTools();
    await loadData();
  } catch {
    $("adminLogin")?.classList.remove("hidden");
    $("adminPanel")?.classList.add("hidden");
  }
}

initAdmin();
