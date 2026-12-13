const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "10mb" }));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const ADMIN_ID = String(process.env.ADMIN_ID || "");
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
          binFile: "default_profile.bin"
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

function readKeys() {
  return JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
}

function writeKeys(data) {
  fs.writeFileSync(KEYS_FILE, JSON.stringify(data, null, 2));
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

async function sendTelegramMenu(chatId, text) {
  await telegramApi("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "🔑 ساخت کلید جدید", callback_data: "cmd_genkey" },
          { text: "📋 لیست کلیدها", callback_data: "cmd_keys" }
        ],
        [
          { text: "📦 وضعیت فایل BIN", callback_data: "cmd_bininfo" }
        ]
      ]
    }
  });
}

function generateKeyCode(prefix = "NO.ROOT") {
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}.${part()}.${part()}.${part()}.${part()}`;
}

app.get("/health", (req, res) => {
  res.json({ ok: true, botConfigured: Boolean(BOT_TOKEN) });
});

app.post("/api/verify-key", (req, res) => {
  const key = String(req.body.key || "").trim();
  const keys = readKeys();
  const record = keys[key];

  if (!record || !record.active) {
    return res.status(401).json({ valid: false, message: "Invalid or inactive key" });
  }

  return res.json({
    valid: true,
    plan: record.plan || "VIP",
    binName: record.binFile || "default_profile.bin"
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

async function handleBotCommand(chatId, commandText) {
  if (commandText === "/start") {
    await sendTelegramMenu(
      chatId,
      "منوی مدیریت کلید و BIN آماده است. یکی از دکمه‌های زیر را بزن:"
    );
  } else if (commandText === "/genkey") {
    const newKey = generateKeyCode();
    const keys = readKeys();
    keys[newKey] = { active: true, plan: "VIP", binFile: "default_profile.bin" };
    writeKeys(keys);
    await sendTelegramMenu(chatId, `کلید جدید ساخته شد:\n${newKey}`);
  } else if (commandText === "/keys") {
    const keys = readKeys();
    const list = Object.keys(keys);
    await sendTelegramMenu(
      chatId,
      list.length ? `کلیدهای ثبت‌شده:\n${list.join("\n")}` : "هیچ کلیدی ثبت نشده است."
    );
  } else if (commandText === "/bininfo") {
    const exists = fs.existsSync(defaultBinPath);
    const size = exists ? fs.statSync(defaultBinPath).size : 0;
    await sendTelegramMenu(
      chatId,
      `فایل BIN فعلی: default_profile.bin\nوضعیت: ${exists ? "موجود" : "ناموجود"}\nحجم: ${size} بایت\n\nبرای آپلود BIN جدید، یک فایل در چت بفرست.`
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

    if (data === "cmd_genkey") await handleBotCommand(chatId, "/genkey");
    else if (data === "cmd_keys") await handleBotCommand(chatId, "/keys");
    else if (data === "cmd_bininfo") await handleBotCommand(chatId, "/bininfo");
    return;
  }

  const msg = req.body?.message;
  if (!msg) return;

  const chatId = String(msg.chat.id);
  const userId = String(msg.from?.id || "");

  if (ADMIN_ID && userId !== ADMIN_ID) {
    await telegramApi("sendMessage", { chat_id: chatId, text: "دسترسی ادمین ندارید." });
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
      await sendTelegramMenu(
        chatId,
        `فایل BIN جدید ذخیره شد!\nنام: default_profile.bin\nحجم: ${buffer.length} بایت`
      );
      return;
    }
  }

  if (msg.text) {
    await handleBotCommand(chatId, msg.text.trim());
  }
});

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  if (BOT_TOKEN && RENDER_EXTERNAL_URL) {
    const webhookUrl = `${RENDER_EXTERNAL_URL}/telegram/webhook`;
    await telegramApi("setWebhook", { url: webhookUrl }).catch(() => {});
  }
});
