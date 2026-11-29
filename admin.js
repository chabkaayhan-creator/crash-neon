const $ = id => document.getElementById(id);

let adminData = null;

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
      <span>${Number(user.coins).toLocaleString("fa-IR")} سکه</span>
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
      <span>${item.amount > 0 ? "+" : ""}${item.amount} سکه</span>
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

async function loadData() {
  adminData = await adminApi("/api/admin/data");

  $("minCrash").value = adminData.settings.minCrash;
  $("maxCrash").value = adminData.settings.maxCrash;
  $("targetRound").value = adminData.currentRoundId + 1;
  if (adminData.scheduledCrash) {
    message("scheduledCrashStatus", `برنامه فعال: دور ${adminData.scheduledCrash.roundId} با ضریب ${Number(adminData.scheduledCrash.crashAt).toFixed(2)}x`);
    $("targetRound").value = adminData.scheduledCrash.roundId;
    $("targetCrash").value = adminData.scheduledCrash.crashAt;
  } else {
    message("scheduledCrashStatus", "در حال حاضر نتیجه‌ای برنامه‌ریزی نشده است.");
  }

  renderUsers();
  renderLedger();
  renderRounds();
}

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

$("searchUser").addEventListener("input", () => {
  if (adminData) renderUsers();
});

$("changeCoinsBtn").addEventListener("click", async () => {
  try {
    const result = await adminApi("/api/admin/coins", "POST", {
      username: $("coinUsername").value.trim(),
      amount: Number($("coinAmount").value)
    });

    message(
      "coinMessage",
      "موجودی جدید: " + result.user.coins + " سکه"
    );
    await loadData();
  } catch (error) {
    message("coinMessage", error.message);
  }
});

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

$("saveScheduledCrashBtn").addEventListener("click", async () => {
  try {
    const result = await adminApi("/api/admin/schedule-crash", "POST", {
      roundId: Number($("targetRound").value),
      crashAt: Number($("targetCrash").value)
    });
    message("scheduledCrashMessage", `ثبت شد: دور ${result.scheduledCrash.roundId} با ضریب ${Number(result.scheduledCrash.crashAt).toFixed(2)}x`);
    await loadData();
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  }
});

$("clearScheduledCrashBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/clear-scheduled-crash", "POST", {});
    message("scheduledCrashMessage", "نتیجه برنامه‌ریزی‌شده لغو شد.");
    $("targetCrash").value = "";
    await loadData();
  } catch (error) {
    message("scheduledCrashMessage", error.message);
  }
});

$("adminLogoutBtn").addEventListener("click", async () => {
  try {
    await adminApi("/api/admin/logout", "POST");
    location.reload();
  } catch (error) {
    message("adminMessage", error.message);
  }
});