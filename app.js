const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  try { tg.setHeaderColor("#090711"); tg.setBackgroundColor("#090711"); } catch (_) {}
}

const initData = tg?.initData || "";
let state = { user: null, transactions: [], catalog: [], botUsername: "", appShortName: "app" };
const $ = (id) => document.getElementById(id);
const money = (n) => `${Number(n).toLocaleString("ru-RU")} ◈`;

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 2400);
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      "X-Telegram-Init-Data": initData,
      ...(options.headers || {})
    }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Ошибка запроса");
  return data;
}

function go(screen) {
  document.querySelectorAll(".screen").forEach(el => el.classList.toggle("active", el.id === screen));
  document.querySelectorAll(".nav-item").forEach(el => el.classList.toggle("active", el.dataset.go === screen));
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function renderUser() {
  const u = state.user;
  if (!u) return;
  $("hero-balance").textContent = Number(u.balance).toLocaleString("ru-RU");
  $("stat-balance").textContent = Number(u.balance).toLocaleString("ru-RU");
  $("profile-balance").textContent = Number(u.balance).toLocaleString("ru-RU");
  $("catalog-balance").textContent = money(u.balance);
  $("stat-referrals").textContent = u.referrals;
  $("profile-referrals").textContent = u.referrals;
  $("profile-name").textContent = u.firstName;
  $("profile-username").textContent = u.username ? `@${u.username}` : `ID: ${u.id}`;
  $("avatar").textContent = (u.firstName || "N").slice(0, 1).toUpperCase();
  if (u.photoUrl) $("avatar").style.backgroundImage = `url("${u.photoUrl}")`;
  const link = state.botUsername
    ? `https://t.me/${state.botUsername}/${state.appShortName}?startapp=ref_${u.id}`
    : "Настройте BOT_USERNAME и APP_SHORT_NAME в .env";
  $("ref-link").textContent = link;
}

function renderCatalog() {
  $("catalog-list").innerHTML = state.catalog.map(item => `
    <article class="service-card">
      <div class="service-top">
        <div class="service-icon">${item.icon}</div>
        <div><h3>${escapeHtml(item.title)}</h3><p>${escapeHtml(item.description)}</p></div>
        <span class="service-tag">${escapeHtml(item.tag)}</span>
      </div>
      <div class="service-bottom"><span class="price">${money(item.price)}</span><button class="buy-btn" data-buy="${item.id}">ВЫБРАТЬ</button></div>
    </article>
  `).join("");
  document.querySelectorAll("[data-buy]").forEach(btn => btn.addEventListener("click", () => buy(btn.dataset.buy)));
}

function renderTransactions() {
  const list = state.transactions;
  if (!list.length) {
    $("transactions").innerHTML = '<div class="empty-state">Операций пока нет</div>';
    return;
  }
  $("transactions").innerHTML = list.map(tx => {
    const plus = tx.amount >= 0;
    const date = new Date(tx.createdAt).toLocaleString("ru-RU", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
    const symbol = tx.kind === "purchase" ? "↘" : tx.kind === "referral" ? "♧" : "↗";
    return `<article class="transaction"><div class="tx-icon">${symbol}</div><div class="tx-info"><b>${escapeHtml(tx.title)}</b><small>${date}</small></div><div class="tx-amount ${plus ? "plus" : "minus"}">${plus ? "+" : ""}${tx.amount} ◈</div></article>`;
  }).join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

async function buy(itemId) {
  const item = state.catalog.find(x => x.id === itemId);
  if (!item) return;
  const confirmed = tg?.showConfirm ? await new Promise(resolve => tg.showConfirm(`Потратить ${item.price} игровых монет на «${item.title}»?`, resolve)) : confirm(`Потратить ${item.price} игровых монет?`);
  if (!confirmed) return;
  try {
    const result = await api("/api/purchase", { method: "POST", body: JSON.stringify({ itemId }) });
    state.user = result.user;
    const fresh = await api("/api/me");
    state.transactions = fresh.transactions;
    renderUser(); renderTransactions();
    toast("Покупка оформлена (демо)");
  } catch (e) { toast(e.message); }
}

async function sendSupport() {
  const message = $("support-message").value.trim();
  if (message.length < 5) return toast("Напиши сообщение хотя бы из 5 символов");
  $("send-support").disabled = true;
  try {
    const result = await api("/api/support", { method: "POST", body: JSON.stringify({ message }) });
    $("support-status").textContent = result.message;
    $("support-message").value = "";
  } catch (e) {
    $("support-status").textContent = e.message;
  } finally {
    $("send-support").disabled = false;
  }
}

async function copyReferral() {
  const value = $("ref-link").textContent;
  if (!value.startsWith("https://")) return toast("Сначала настрой бота и ссылку Mini App");
  try {
    await navigator.clipboard.writeText(value);
    toast("Ссылка скопирована");
  } catch (_) {
    if (tg?.showPopup) tg.showPopup({ message: value });
    else toast(value);
  }
}

async function init() {
  try {
    const data = await api("/api/me");
    state = { ...state, ...data };
    renderUser(); renderCatalog(); renderTransactions();
  } catch (e) {
    toast(e.message);
    $("profile-name").textContent = "Не удалось загрузить профиль";
    $("ref-link").textContent = "Откройте приложение через Telegram-бота";
  }
}

document.querySelectorAll("[data-go]").forEach(btn => btn.addEventListener("click", () => go(btn.dataset.go)));
$("send-support").addEventListener("click", sendSupport);
$("copy-ref").addEventListener("click", copyReferral);
init();
