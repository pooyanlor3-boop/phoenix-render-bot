const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.use(express.json({ limit: "5mb" }));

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

async function sendTelegramMessage(chatId, text) {
  if (!BOT_TOKEN) return;
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

function generateKeyCode(prefix = "NO.ROOT") {
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}.${part()}.${part()}.${part()}.${part()}`;
}

app.get("/health", (req, res) => {
  res.json({ ok: true, botConfigured: Boolean(BOT_TOKEN) });
});

// بررسی کلید از اپ اندروید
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

// دانلود فایل BIN از فضای ابری سرور
app.get("/api/bin/:filename", (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(DATA_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, message: "BIN not found" });
  }
  res.setHeader("Content-Type", "application/octet-stream");
  return res.sendFile(filePath);
});

// وب‌هوک ربات تلگرام
app.post("/telegram/webhook", async (req, res) => {
  res.sendStatus(200);
  const msg = req.body?.message;
  if (!msg || !msg.text) return;

  const chatId = String(msg.chat.id);
  const userId = String(msg.from?.id || "");
  const text = msg.text.trim();

  if (ADMIN_ID && userId !== ADMIN_ID) {
    await sendTelegramMessage(chatId, "دسترسی ادمین ندارید.");
    return;
  }

  if (text === "/start") {
    await sendTelegramMessage(
      chatId,
      "ربات مدیریت کلید و BIN آماده است.\nدستورات:\n/genkey — ساخت کلید جدید\n/keys — نمایش کلیدهای ثبت‌شده"
    );
  } else if (text === "/genkey") {
    const newKey = generateKeyCode();
    const keys = readKeys();
    keys[newKey] = { active: true, plan: "VIP", binFile: "default_profile.bin" };
    writeKeys(keys);
    await sendTelegramMessage(chatId, `کلید جدید ساخته شد:\n${newKey}`);
  } else if (text === "/keys") {
    const keys = readKeys();
    const list = Object.keys(keys);
    await sendTelegramMessage(
      chatId,
      list.length ? `کلیدها:\n${list.join("\n")}` : "هیچ کلیدی ثبت نشده است."
    );
  }
});

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  if (BOT_TOKEN && RENDER_EXTERNAL_URL) {
    const webhookUrl = `${RENDER_EXTERNAL_URL}/telegram/webhook`;
    await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/setWebhook`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: webhookUrl })
    }).catch(() => {});
  }
});