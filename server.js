require("dotenv").config();

const express = require("express");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const BOT_USERNAME = (process.env.BOT_USERNAME || "").replace(/^@/, "");
const APP_SHORT_NAME = process.env.APP_SHORT_NAME || "app";
const ADMIN_TELEGRAM_ID = process.env.ADMIN_TELEGRAM_ID || "";
const IS_PRODUCTION = process.env.NODE_ENV === "production";

if (IS_PRODUCTION && !BOT_TOKEN) {
  throw new Error("BOT_TOKEN is required when NODE_ENV=production");
}

const dataDir = process.env.DATA_DIR || "./data";
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, "nexus-arena.sqlite"));
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    telegram_id TEXT PRIMARY KEY,
    first_name TEXT NOT NULL,
    username TEXT DEFAULT '',
    photo_url TEXT DEFAULT '',
    balance INTEGER NOT NULL DEFAULT 500,
    referred_by TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    title TEXT NOT NULL,
    amount INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    item_title TEXT NOT NULL,
    price INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    telegram_id TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
`);

const catalog = [
  { id: "starter", title: "Стартовый набор", description: "Подборка полезных игровых советов", price: 120, tag: "ПОПУЛЯРНО", icon: "🎮" },
  { id: "strategy", title: "Разбор стратегии", description: "Персональный разбор игровой тактики", price: 220, tag: "АНАЛИТИКА", icon: "🧠" },
  { id: "coach", title: "Игровая консультация", description: "Помощь с настройками и развитием навыков", price: 350, tag: "PRO", icon: "⚡" }
];

function validateInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  if (!receivedHash) return null;

  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Math.abs(Date.now() / 1000 - authDate) > 86400) return null;

  params.delete("hash");
  const dataCheckString = [...params.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");

  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const calculatedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest("hex");

  try {
    const a = Buffer.from(calculatedHash, "hex");
    const b = Buffer.from(receivedHash, "hex");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }

  try {
    const user = JSON.parse(params.get("user") || "null");
    if (!user || !user.id) return null;
    return { user, startParam: params.get("start_param") || "" };
  } catch {
    return null;
  }
}

function auth(req, res, next) {
  const initData = req.get("X-Telegram-Init-Data") || "";
  const verified = validateInitData(initData);

  if (verified) {
    req.telegramUser = verified.user;
    req.startParam = verified.startParam;
    return next();
  }

  // Demo mode is available only on a local development server.
  if (!IS_PRODUCTION && !initData) {
    req.telegramUser = { id: 100000001, first_name: "Игрок", username: "demo_player" };
    req.startParam = "";
    return next();
  }

  return res.status(401).json({ error: "Не удалось проверить Telegram. Откройте приложение через бота." });
}

function ensureUser(tgUser, startParam = "") {
  const id = String(tgUser.id);
  const firstName = String(tgUser.first_name || "Игрок").slice(0, 64);
  const username = String(tgUser.username || "").slice(0, 64);
  const photoUrl = String(tgUser.photo_url || "").slice(0, 500);
  const existing = db.prepare("SELECT * FROM users WHERE telegram_id = ?").get(id);

  if (!existing) {
    const match = /^ref_(\d+)$/.exec(startParam);
    const referrerId = match && match[1] !== id
      ? (db.prepare("SELECT telegram_id FROM users WHERE telegram_id = ?").get(match[1])?.telegram_id || "")
      : "";

    const insert = db.prepare(`
      INSERT INTO users (telegram_id, first_name, username, photo_url, balance, referred_by, created_at)
      VALUES (?, ?, ?, ?, 500, ?, ?)
    `);
    const addTransaction = db.prepare(`
      INSERT INTO transactions (telegram_id, kind, title, amount, created_at)
      VALUES (?, 'bonus', 'Стартовый бонус', 500, ?)
    `);
    const now = new Date().toISOString();
    const createUser = db.transaction(() => {
      insert.run(id, firstName, username, photoUrl, referrerId, now);
      addTransaction.run(id, now);
      if (referrerId) {
        db.prepare("UPDATE users SET balance = balance + 100 WHERE telegram_id = ?").run(referrerId);
        db.prepare(`
          INSERT INTO transactions (telegram_id, kind, title, amount, created_at)
          VALUES (?, 'referral', 'Бонус за приглашение', 100, ?)
        `).run(referrerId, now);
      }
    });
    createUser();
  } else {
    db.prepare("UPDATE users SET first_name = ?, username = ?, photo_url = ? WHERE telegram_id = ?")
      .run(firstName, username, photoUrl, id);
  }
  return db.prepare("SELECT * FROM users WHERE telegram_id = ?").get(id);
}

function publicUser(user) {
  const referrals = db.prepare("SELECT COUNT(*) AS count FROM users WHERE referred_by = ?").get(user.telegram_id).count;
  return {
    id: user.telegram_id,
    firstName: user.first_name,
    username: user.username,
    photoUrl: user.photo_url,
    balance: user.balance,
    referrals
  };
}

app.use(express.json({ limit: "20kb" }));
app.use(express.static(path.join(__dirname, "public")));

app.get("/health", (_req, res) => res.json({ ok: true }));

app.get("/api/me", auth, (req, res) => {
  const user = ensureUser(req.telegramUser, req.startParam);
  const transactions = db.prepare(`
    SELECT id, kind, title, amount, created_at AS createdAt
    FROM transactions WHERE telegram_id = ?
    ORDER BY id DESC LIMIT 30
  `).all(user.telegram_id);
  res.json({
    user: publicUser(user),
    transactions,
    catalog,
    botUsername: BOT_USERNAME,
    appShortName: APP_SHORT_NAME
  });
});

app.post("/api/purchase", auth, (req, res) => {
  const user = ensureUser(req.telegramUser, req.startParam);
  const item = catalog.find(x => x.id === req.body.itemId);
  if (!item) return res.status(404).json({ error: "Услуга не найдена" });
  if (user.balance < item.price) return res.status(400).json({ error: "Недостаточно игровых монет" });

  const now = new Date().toISOString();
  const purchase = db.transaction(() => {
    db.prepare("UPDATE users SET balance = balance - ? WHERE telegram_id = ?").run(item.price, user.telegram_id);
    db.prepare(`
      INSERT INTO transactions (telegram_id, kind, title, amount, created_at)
      VALUES (?, 'purchase', ?, ?, ?)
    `).run(user.telegram_id, item.title, -item.price, now);
    db.prepare(`
      INSERT INTO purchases (telegram_id, item_id, item_title, price, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(user.telegram_id, item.id, item.title, item.price, now);
  });
  purchase();
  const updated = db.prepare("SELECT * FROM users WHERE telegram_id = ?").get(user.telegram_id);
  res.json({ ok: true, user: publicUser(updated) });
});

app.post("/api/support", auth, async (req, res) => {
  const user = ensureUser(req.telegramUser, req.startParam);
  const message = String(req.body.message || "").trim();
  if (message.length < 5 || message.length > 1000) {
    return res.status(400).json({ error: "Сообщение должно содержать от 5 до 1000 символов" });
  }
  const now = new Date().toISOString();
  const result = db.prepare("INSERT INTO tickets (telegram_id, message, created_at) VALUES (?, ?, ?)")
    .run(user.telegram_id, message, now);

  if (BOT_TOKEN && ADMIN_TELEGRAM_ID) {
    const text = `Новая заявка поддержки #${result.lastInsertRowid}\nПользователь: ${user.first_name} (${user.telegram_id})\n\n${message}`;
    try {
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: ADMIN_TELEGRAM_ID, text })
      });
    } catch (e) {
      console.error("Не удалось отправить уведомление администратору:", e.message);
    }
  }
  res.json({ ok: true, message: "Обращение принято. Мы свяжемся с вами." });
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

app.listen(PORT, () => {
  console.log(`NEXUS ARENA запущен: http://localhost:${PORT}`);
});
async function startTelegramBot() {
  if (!BOT_TOKEN) {
    console.log("Telegram-бот не запущен: отсутствует BOT_TOKEN");
    return;
  }

  const api = `https://api.telegram.org/bot${BOT_TOKEN}`;
  let offset = 0;

  console.log("Telegram-бот NEXUS ARENA запущен");

  while (true) {
    try {
      const response = await fetch(`${api}/getUpdates?offset=${offset}&timeout=25&allowed_updates=%5B%22message%22%5D`);
      const data = await response.json();

      if (!data.ok) {
        console.error("Ошибка Telegram:", data.description);
        await new Promise(resolve => setTimeout(resolve, 5000));
        continue;
      }

      for (const update of data.result) {
        offset = update.update_id + 1;

        const message = update.message;
        if (!message || !message.text) continue;

        if (message.text.trim().split(/\s+/)[0].split("@")[0] === "/start") {
          await fetch(`${api}/sendMessage`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              chat_id: message.chat.id,
              text: "Добро пожаловать в NEXUS ARENA! 🎮\n\nНажми кнопку ниже, чтобы открыть приложение.",
              reply_markup: {
                inline_keyboard: [[
                  {
                    text: "🚀 Открыть NEXUS ARENA",
                    web_app: {
                      url: "https://nexus-arena-2kuu.onrender.com"
                    }
                  }
                ]]
              }
            })
          });
        }
      }
    } catch (error) {
      console.error("Ошибка работы бота:", error.message);
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
}

startTelegramBot();
