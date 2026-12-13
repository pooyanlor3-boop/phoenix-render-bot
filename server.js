const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "10mb" }));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const ADMIN_ID = String(process.env.ADMIN_ID || "");
const LOG_CHAT_ID = String(process.env.LOG_CHAT_ID || process.env.ADMIN_ID || "");
const RENDER_EXTERNAL_URL = (process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");

const DATA_DIR = path.join(__dirname, "cloud_storage");
const KEYS_FILE = path.join(DATA_DIR, "keys.json");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (!fs.existsSync(KEYS_FILE)) {
  fs.writeFileSync(
    KEYS_FILE,
    JSON.stringify(
      {
        "NO.ROOT.ABG1.VDNGS.BDNH1.DNJG": {
          active: true,
          plan: "VIP",
          binFile: "default_profile.bin",
          expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000
        }
      },
      null,
      2
    )
  );
}

const defaultBinPath = path.join(DATA_DIR, "default_profile.bin");
if (!fs.existsSync(defaultBinPath)) {
  fs.writeFileSync(defaultBinPath, Buffer.from("PHOENIX_CLOUD_BIN_V1", "utf8"));
}

const adminStates = new Map();

function readKeys() {
  const raw = JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
  for (const k of Object.keys(raw)) {
    if (!raw[k].expiresAt) {
      raw[k].expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
    }
  }
  return raw;
}

function writeKeys(data) {
  fs.writeFileSync(KEYS_FILE, JSON.stringify(data, null, 2));
}

function formatRemaining(expiresAt) {
  const diffMs = Number(expiresAt || 0) - Date.now();
  if (diffMs <= 0) return "Expired (0m)";
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  return `${days}d ${hours}h ${mins}m`;
}

function parseDurationToMs(input) {
  const s = String(input || "").trim().toLowerCase();
  const match = s.match(/^(\d+)\s*(m|h|d)$/);
  if (!match) return null;
  const val = parseInt(match[1], 10);
  const unit = match[2];
  if (val <= 0) return null;
  if (unit === "m") return val * 60 * 1000;
  if (unit === "h") return val * 60 * 60 * 1000;
  if (unit === "d") return val * 24 * 60 * 60 * 1000;
  return null;
}

async function telegramApi(method, payload) {
  if (!BOT_TOKEN) return null;
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return res.json().catch(() => null);
}

async function sendToLogGroup(text) {
  if (!BOT_TOKEN || !LOG_CHAT_ID) return;
  await telegramApi("sendMessage", {
    chat_id: LOG_CHAT_ID,
    text
  }).catch(() => {});
}

const mainReplyKeyboard = {
  keyboard: [
    [{ text: "🔑 ساخت کلید" }, { text: "🔍 بررسی کلید" }],
    [{ text: "⏳ تمدید کلید" }, { text: "➕ افزودن زمان" }],
    [{ text: "➖ کم کردن زمان" }, { text: "🚫 بستن کلید" }],
    [{ text: "📋 لیست کلیدها" }, { text: "📦 وضعیت BIN" }]
  ],
  resize_keyboard: true
};

const mainInlineKeyboard = {
  inline_keyboard: [
    [
      { text: "🔑 ساخت کلید (7d)", callback_data: "cmd_genkey_7d" },
      { text: "🔍 بررسی کلید", callback_data: "cmd_ask_check" }
    ],
    [
      { text: "⏳ تمدید (+7d)", callback_data: "cmd_ask_renew" },
      { text: "🚫 بستن کلید", callback_data: "cmd_ask_close" }
    ],
    [
      { text: "📋 لیست کلیدها", callback_data: "cmd_keys" },
      { text: "📦 وضعیت BIN", callback_data: "cmd_bininfo" }
    ]
  ]
};

async function sendPanelMessage(chatId, text) {
  await telegramApi("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: mainInlineKeyboard
  });
}

async function sendMenuKeyboardMessage(chatId, text) {
  await telegramApi("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: mainReplyKeyboard
  });
}

function generateKeyCode(prefix = "NO.ROOT") {
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}.${part()}.${part()}.${part()}.${part()}`;
}

app.get("/health", (req, res) => {
  res.json({ ok: true, botConfigured: Boolean(BOT_TOKEN) });
});

// لاگ ورود کاربر به اپ اندروید
app.post("/api/log-entry", async (req, res) => {
  const {
    deviceName = "Unknown Device",
    brand = "Unknown",
    model = "Unknown",
    androidVersion = "Unknown",
    sdkInt = "",
    ip = "",
    enteredAt = "",
    extraInfo = ""
  } = req.body || {};

  const clientIp =
    ip ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "Unknown";

  const timeStr = enteredAt || new Date().toISOString();

  await sendToLogGroup(
    `📲 ورود جدید به برنامه\n` +
      `• گوشی: ${deviceName} (${brand} / ${model})\n` +
      `• اندروید: ${androidVersion} (API ${sdkInt})\n` +
      `• IP: ${clientIp}\n` +
      `• زمان ورود: ${timeStr}\n` +
      (extraInfo ? `• اطلاعات بیشتر: ${extraInfo}` : "")
  );

  res.json({ ok: true });
});

// بررسی کلید و ارسال نتیجه به گروه لاگ
app.post("/api/verify-key", async (req, res) => {
  const key = String(req.body.key || "").trim();
  const deviceInfo = String(req.body.deviceInfo || "Unknown Device");
  const ip =
    String(req.body.ip || "") ||
    req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim() ||
    req.socket?.remoteAddress ||
    "Unknown";

  const keys = readKeys();
  const record = keys[key];

  if (!record) {
    await sendToLogGroup(
      `❌ تلاش با کلید اشتباه\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(401).json({
      valid: false,
      status: "INVALID",
      messageEn: "Invalid license key.",
      messageFa: "کلید واردشده اشتباه است."
    });
  }

  if (!record.active) {
    await sendToLogGroup(
      `🚫 تلاش با کلید بسته/غیرفعال\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(403).json({
      valid: false,
      status: "CLOSED",
      messageEn: "License key is disabled.",
      messageFa: "این کلید بسته و غیرفعال شده است."
    });
  }

  const remainingMs = Number(record.expiresAt || 0) - Date.now();
  if (remainingMs <= 0) {
    await sendToLogGroup(
      `⌛ تلاش با کلید منقضی‌شده\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(402).json({
      valid: false,
      status: "EXPIRED",
      remainingFormatted: "0d 0h 0m",
      messageEn: "License time has expired.",
      messageFa: "زمان اعتبار کلید شما تمام شده است."
    });
  }

  const remText = formatRemaining(record.expiresAt);
  await sendToLogGroup(
    `✅ ورود موفق با کلید معتبر\n` +
      `• کلید: ${key}\n` +
      `• زمان باقی‌مانده: ${remText}\n` +
      `• دستگاه: ${deviceInfo}\n` +
      `• IP: ${ip}`
  );

  return res.json({
    valid: true,
    status: "ACTIVE",
    plan: record.plan || "VIP",
    binName: record.binFile || "default_profile.bin",
    expiresAt: record.expiresAt,
    remainingSeconds: Math.floor(remainingMs / 1000),
    remainingFormatted: remText
  });
});

app.get("/api/bin/:filename", (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(DATA_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, message: "BIN not found" });
  }
  res.setHeader("Content-Type", "application/octet-stream");
  return res.sendFile(filePath);
});

async function createNewKey(chatId, durationStr = "7d") {
  const durMs = parseDurationToMs(durationStr) || 7 * 24 * 60 * 60 * 1000;
  const newKey = generateKeyCode();
  const keys = readKeys();
  keys[newKey] = {
    active: true,
    plan: "VIP",
    binFile: "default_profile.bin",
    expiresAt: Date.now() + durMs
  };
  writeKeys(keys);
  await sendPanelMessage(
    chatId,
    `🔑 کلید جدید ساخته شد:\n${newKey}\n⏳ اعتبار: ${formatRemaining(keys[newKey].expiresAt)}`
  );
}

async function applyPendingAction(chatId, userId, text) {
  const state = adminStates.get(userId);
  if (!state) return false;

  const keys = readKeys();

  if (state.step === "CHECK_KEY") {
    adminStates.delete(userId);
    const k = text.trim();
    const rec = keys[k];
    if (!rec) {
      await sendPanelMessage(chatId, `کلید ${k} پیدا نشد.`);
    } else {
      await sendPanelMessage(
        chatId,
        `🔍 وضعیت کلید:\n• کلید: ${k}\n• وضعیت: ${rec.active ? "فعال ✅" : "بسته 🚫"}\n• زمان باقی‌مانده: ${formatRemaining(rec.expiresAt)}`
      );
    }
    return true;
  }

  if (state.step === "CLOSE_KEY") {
    adminStates.delete(userId);
    const k = text.trim();
    if (!keys[k]) {
      await sendPanelMessage(chatId, `کلید ${k} وجود ندارد.`);
    } else {
      keys[k].active = false;
      writeKeys(keys);
      await sendPanelMessage(chatId, `🚫 کلید بسته شد:\n${k}`);
    }
    return true;
  }

  if (state.step === "RENEW_KEY") {
    adminStates.delete(userId);
    const parts = text.trim().split(/\s+/);
    const k = parts[0];
    const dur = parseDurationToMs(parts[1] || "7d") || 7 * 24 * 60 * 60 * 1000;
    if (!keys[k]) {
      await sendPanelMessage(chatId, `کلید ${k} وجود ندارد.`);
    } else {
      const base = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()));
      keys[k].expiresAt = base + dur;
      keys[k].active = true;
      writeKeys(keys);
      await sendPanelMessage(
        chatId,
        `⏳ کلید تمدید شد:\n${k}\nزمان جدید: ${formatRemaining(keys[k].expiresAt)}`
      );
    }
    return true;
  }

  if (state.step === "ADD_TIME") {
    adminStates.delete(userId);
    const parts = text.trim().split(/\s+/);
    const k = parts[0];
    const dur = parseDurationToMs(parts[1] || "");
    if (!keys[k] || !dur) {
      await sendPanelMessage(chatId, "فرمت صحیح: کلید + فاصله + زمان (مثال: NO.ROOT... 2d یا 5h یا 30m)");
    } else {
      const base = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()));
      keys[k].expiresAt = base + dur;
      writeKeys(keys);
      await sendPanelMessage(
        chatId,
        `➕ زمان اضافه شد:\n${k}\nباقیمانده: ${formatRemaining(keys[k].expiresAt)}`
      );
    }
    return true;
  }

  if (state.step === "SUB_TIME") {
    adminStates.delete(userId);
    const parts = text.trim().split(/\s+/);
    const k = parts[0];
    const dur = parseDurationToMs(parts[1] || "");
    if (!keys[k] || !dur) {
      await sendPanelMessage(chatId, "فرمت صحیح: کلید + فاصله + زمان (مثال: NO.ROOT... 1d یا 3h)");
    } else {
      keys[k].expiresAt = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()) - dur);
      writeKeys(keys);
      await sendPanelMessage(
        chatId,
        `➖ زمان کم شد:\n${k}\nباقیمانده: ${formatRemaining(keys[k].expiresAt)}`
      );
    }
    return true;
  }

  return false;
}

async function handleTextCommand(chatId, userId, rawText) {
  const text = rawText.trim();

  if (await applyPendingAction(chatId, userId, text)) return;

  if (text === "/start" || text === "/menu") {
    await sendMenuKeyboardMessage(chatId, "منوی کیبوردی مدیریت کلید و BIN فعال شد.");
    await sendPanelMessage(chatId, "پنل سریع مدیریت:");
    return;
  }

  if (text === "🔑 ساخت کلید" || text === "/genkey") {
    await createNewKey(chatId, "7d");
    return;
  }

  if (text.startsWith("/genkey ")) {
    await createNewKey(chatId, text.split(/\s+/)[1]);
    return;
  }

  if (text === "🔍 بررسی کلید" || text === "/check") {
    adminStates.set(userId, { step: "CHECK_KEY" });
    await telegramApi("sendMessage", { chat_id: chatId, text: "کلید مورد نظر را بفرست:" });
    return;
  }

  if (text === "⏳ تمدید کلید" || text === "/renew") {
    adminStates.set(userId, { step: "RENEW_KEY" });
    await telegramApi("sendMessage", {
      chat_id: chatId,
      text: "کلید و مدت تمدید را بفرست (مثال: NO.ROOT.XXXX.XXXX.XXXX.XXXX 7d):"
    });
    return;
  }

  if (text === "➕ افزودن زمان" || text === "/addtime") {
    adminStates.set(userId, { step: "ADD_TIME" });
    await telegramApi("sendMessage", {
      chat_id: chatId,
      text: "کلید و زمان افزودن را بفرست (مثال: NO.ROOT.XXXX.XXXX.XXXX.XXXX 2d یا 12h):"
    });
    return;
  }

  if (text === "➖ کم کردن زمان" || text === "/subtime") {
    adminStates.set(userId, { step: "SUB_TIME" });
    await telegramApi("sendMessage", {
      chat_id: chatId,
      text: "کلید و زمان کسر را بفرست (مثال: NO.ROOT.XXXX.XXXX.XXXX.XXXX 1d یا 6h):"
    });
    return;
  }

  if (text === "🚫 بستن کلید" || text === "/closekey") {
    adminStates.set(userId, { step: "CLOSE_KEY" });
    await telegramApi("sendMessage", { chat_id: chatId, text: "کلیدی که می‌خواهی بسته شود را بفرست:" });
    return;
  }

  if (text === "📋 لیست کلیدها" || text === "/keys") {
    const keys = readKeys();
    const entries = Object.entries(keys);
    if (!entries.length) {
      await sendPanelMessage(chatId, "هیچ کلیدی ثبت نشده است.");
    } else {
      const formatted = entries
        .map(([k, v]) => `• ${k} | ${v.active ? "فعال" : "بسته"} | ${formatRemaining(v.expiresAt)}`)
        .join("\n");
      await sendPanelMessage(chatId, `لیست کلیدها:\n${formatted}`);
    }
    return;
  }

  if (text === "📦 وضعیت BIN" || text === "/bininfo") {
    const exists = fs.existsSync(defaultBinPath);
    const size = exists ? fs.statSync(defaultBinPath).size : 0;
    await sendPanelMessage(
      chatId,
      `فایل BIN فعلی: default_profile.bin\nوضعیت: ${exists ? "موجود ✅" : "ناموجود ❌"}\nحجم: ${size} بایت\n\nبرای آپلود BIN جدید، یک فایل در چت بفرست.`
    );
  }
}

app.post("/telegram/webhook", async (req, res) => {
  res.sendStatus(200);

  const callbackQuery = req.body?.callback_query;
  if (callbackQuery) {
    const chatId = String(callbackQuery.message?.chat?.id || "");
    const userId = String(callbackQuery.from?.id || "");
    const data = String(callbackQuery.data || "");

    if (ADMIN_ID && userId !== ADMIN_ID) {
      await telegramApi("answerCallbackQuery", {
        callback_query_id: callbackQuery.id,
        text: "دسترسی ادمین ندارید",
        show_alert: true
      });
      return;
    }

    await telegramApi("answerCallbackQuery", { callback_query_id: callbackQuery.id });

    if (data === "cmd_genkey_7d") await createNewKey(chatId, "7d");
    else if (data === "cmd_ask_check") await handleTextCommand(chatId, userId, "/check");
    else if (data === "cmd_ask_renew") await handleTextCommand(chatId, userId, "/renew");
    else if (data === "cmd_ask_close") await handleTextCommand(chatId, userId, "/closekey");
    else if (data === "cmd_keys") await handleTextCommand(chatId, userId, "/keys");
    else if (data === "cmd_bininfo") await handleTextCommand(chatId, userId, "/bininfo");
    return;
  }

  const msg = req.body?.message;
  if (!msg) return;

  const chatId = String(msg.chat.id);
  const userId = String(msg.from?.id || "");

  if (ADMIN_ID && userId !== ADMIN_ID) {
    return;
  }

  if (msg.document && BOT_TOKEN) {
    const fileId = msg.document.file_id;
    const info = await telegramApi("getFile", { file_id: fileId });
    const filePathRemote = info?.result?.file_path;
    if (filePathRemote) {
      const fileUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePathRemote}`;
      const resp = await fetch(fileUrl);
      const arrayBuf = await resp.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      fs.writeFileSync(defaultBinPath, buffer);
      await sendPanelMessage(
        chatId,
        `فایل BIN جدید ذخیره شد!\nنام: default_profile.bin\nحجم: ${buffer.length} بایت`
      );
      return;
    }
  }

  if (msg.text) {
    await handleTextCommand(chatId, userId, msg.text);
  }
});

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  if (BOT_TOKEN && RENDER_EXTERNAL_URL) {
    const webhookUrl = `${RENDER_EXTERNAL_URL}/telegram/webhook`;
    await telegramApi("setWebhook", { url: webhookUrl }).catch(() => {});
  }
});
