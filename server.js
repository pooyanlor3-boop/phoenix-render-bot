const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));

const PORT = process.env.PORT || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const ADMIN_ID = String(process.env.ADMIN_ID || "");
const LOG_CHAT_ID = String(process.env.LOG_CHAT_ID || process.env.ADMIN_ID || "");
const RENDER_EXTERNAL_URL = (process.env.RENDER_EXTERNAL_URL || "").replace(/\/+$/, "");

const DATA_DIR = path.join(__dirname, "cloud_storage");
const KEYS_FILE = path.join(DATA_DIR, "keys.json");

const EXPIRED_TITLE = "منسوخ شده / انقضا تمام‌شده";
const CLOSED_TITLE = "بسته شده / غیرفعال";
const INVALID_TITLE = "نامعتبر / حذف‌شده";
const ACTIVE_TITLE = "معتبر و فعال";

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

const adminFlows = new Map();
const verifyRateMap = new Map();

function getClientIp(req, explicitIp = "") {
  const cleanExplicit = String(explicitIp || "").replace(/[\r\n]/g, "").trim();
  if (cleanExplicit) return cleanExplicit.slice(0, 64);
  const forwarded = req.headers["x-forwarded-for"]?.toString().split(",")[0]?.trim();
  const raw = forwarded || req.socket?.remoteAddress || "Unknown";
  return String(raw).replace("::ffff:", "").slice(0, 64);
}

function isRateLimited(ipKey, maxHits = 25, windowMs = 60_000) {
  const now = Date.now();
  const entry = verifyRateMap.get(ipKey);
  if (!entry || now > entry.resetAt) {
    verifyRateMap.set(ipKey, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  if (entry.count > maxHits) return true;
  return false;
}

function safeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ""), "utf8");
  const bufB = Buffer.from(String(b || ""), "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function findKeyRecord(keysObj, candidateKey) {
  const clean = String(candidateKey || "").trim();
  if (!clean || clean.length > 160) return null;
  for (const k of Object.keys(keysObj)) {
    if (safeEqualString(k, clean)) {
      return { key: k, record: keysObj[k] };
    }
  }
  return null;
}

function formatStageLabel(stageRaw) {
  const s = String(stageRaw || "").trim().toLowerCase();
  if (s === "overlay_menu" || s === "menu") {
    return "توی منو (Overlay Menu)";
  }
  return "اول برنامه (App Launch)";
}

function readKeys() {
  const raw = JSON.parse(fs.readFileSync(KEYS_FILE, "utf8"));
  let changed = false;
  const now = Date.now();
  for (const k of Object.keys(raw)) {
    if (!raw[k].expiresAt) {
      raw[k].expiresAt = now + 7 * 24 * 60 * 60 * 1000;
      changed = true;
    }
    if (raw[k].active && Number(raw[k].expiresAt) <= now) {
      raw[k].active = false;
      raw[k].statusTitle = EXPIRED_TITLE;
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(KEYS_FILE, JSON.stringify(raw, null, 2));
  }
  return raw;
}

function writeKeys(data) {
  const tmpFile = `${KEYS_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(data, null, 2));
  fs.renameSync(tmpFile, KEYS_FILE);
}

function formatRemaining(expiresAt) {
  const diffMs = Number(expiresAt || 0) - Date.now();
  if (diffMs <= 0) return `0d 0h 0m (${EXPIRED_TITLE})`;
  const totalMins = Math.floor(diffMs / 60000);
  const days = Math.floor(totalMins / (60 * 24));
  const hours = Math.floor((totalMins % (60 * 24)) / 60);
  const mins = totalMins % 60;
  return `${days}d ${hours}h ${mins}m`;
}

function durationToMs(days = 0, hours = 0, mins = 0) {
  return ((days * 24 + hours) * 60 + mins) * 60 * 1000;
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

function buildMainInlineKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "🔑 ساخت کلید", callback_data: "menu_gen" },
        { text: "🔍 بررسی کلید", callback_data: "menu_check" }
      ],
      [
        { text: "⏳ تمدید کلید", callback_data: "menu_renew" },
        { text: "➕ افزودن زمان", callback_data: "menu_add" }
      ],
      [
        { text: "➖ کم کردن زمان", callback_data: "menu_sub" },
        { text: "🚫 بستن کلید", callback_data: "menu_close" }
      ],
      [
        { text: "🔓 باز کردن کلید", callback_data: "menu_open" },
        { text: "🗑 حذف کلید", callback_data: "menu_del" }
      ],
      [
        { text: "📋 لیست کلیدها", callback_data: "menu_keys" },
        { text: "📦 وضعیت BIN", callback_data: "menu_bin" }
      ]
    ]
  };
}

function buildKeyPickerKeyboard(prefix) {
  const keys = Object.keys(readKeys());
  const rows = keys.slice(0, 12).map((k) => [
    { text: k, callback_data: `${prefix}:${k}` }
  ]);
  rows.push([{ text: "⬅️ بازگشت به منوی اصلی", callback_data: "menu_home" }]);
  return { inline_keyboard: rows };
}

function buildTimeBuilderKeyboard(flow) {
  const { days, hours, mins } = flow;
  return {
    inline_keyboard: [
      [
        { text: "روز -1", callback_data: "t_d_-1" },
        { text: `📅 ${days} روز`, callback_data: "t_noop" },
        { text: "روز +1", callback_data: "t_d_+1" },
        { text: "روز +7", callback_data: "t_d_+7" }
      ],
      [
        { text: "ساعت -1", callback_data: "t_h_-1" },
        { text: `🕒 ${hours} ساعت`, callback_data: "t_noop" },
        { text: "ساعت +1", callback_data: "t_h_+1" },
        { text: "ساعت +2", callback_data: "t_h_+2" }
      ],
      [
        { text: "دقیقه 0", callback_data: "t_m_set0" },
        { text: "دقیقه 15", callback_data: "t_m_set15" },
        { text: "دقیقه 30", callback_data: "t_m_set30" },
        { text: "دقیقه 60", callback_data: "t_m_set60" }
      ],
      [
        { text: "دقیقه -5", callback_data: "t_m_-5" },
        { text: `⏱ ${mins} دقیقه`, callback_data: "t_noop" },
        { text: "دقیقه +5", callback_data: "t_m_+5" },
        { text: "دقیقه +10", callback_data: "t_m_+10" }
      ],
      [
        { text: "✅ تایید و اجرا", callback_data: "t_apply" },
        { text: "⬅️ منو", callback_data: "menu_home" }
      ]
    ]
  };
}

async function sendMainMenu(chatId, text = "منوی کامل مدیریت لایسنس و BIN:") {
  await telegramApi("sendMessage", {
    chat_id: chatId,
    text,
    reply_markup: buildMainInlineKeyboard()
  });
}

function generateKeyCode(prefix = "NO.ROOT") {
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${prefix}.${part()}.${part()}.${part()}.${part()}`;
}

app.get("/health", (req, res) => {
  res.json({ ok: true, botConfigured: Boolean(BOT_TOKEN) });
});

app.post("/api/log-entry", async (req, res) => {
  const clientIp = getClientIp(req, req.body?.ip);
  if (isRateLimited(`log:${clientIp}`, 40, 60_000)) {
    return res.status(429).json({ ok: false, message: "Too many requests" });
  }

  const {
    deviceName = "Unknown Device",
    brand = "Unknown",
    model = "Unknown",
    androidVersion = "Unknown",
    sdkInt = "",
    enteredAt = "",
    extraInfo = "",
    stage = "app_start"
  } = req.body || {};

  const stageLabel = formatStageLabel(stage);
  const timeStr = enteredAt || new Date().toISOString();

  await sendToLogGroup(
    `📲 ورود جدید به برنامه\n` +
      `• محل ورود: ${stageLabel}\n` +
      `• گوشی: ${deviceName} (${brand} / ${model})\n` +
      `• اندروید: ${androidVersion} (API ${sdkInt})\n` +
      `• IP: ${clientIp}\n` +
      `• زمان ورود: ${timeStr}\n` +
      (extraInfo ? `• اطلاعات بیشتر: ${extraInfo}` : "")
  );

  res.json({ ok: true });
});

async function handleVerifyKeyRequest(req, res) {
  const body = req.body || {};
  const rawKey = String(body.key || "").trim();
  const deviceInfo = String(body.deviceInfo || body.device_id || "Unknown Device").trim().slice(0, 120);
  const stageHeader = String(req.headers["x-client-stage"] || body.stage || "app_start").trim();
  const stageLabel = formatStageLabel(stageHeader);
  const ip = getClientIp(req, body.ip);

  if (isRateLimited(`verify:${ip}`, 30, 60_000)) {
    return res.status(429).json({
      valid: false,
      status: "RATE_LIMITED",
      key_title: "محدودیت موقت درخواست",
      message: "تعداد درخواست‌ها زیاد است؛ کمی صبر کنید."
    });
  }

  if (!rawKey || rawKey.length > 160) {
    return res.status(400).json({
      valid: false,
      status: "EMPTY",
      key_title: INVALID_TITLE,
      message: "کلید لایسنس خالی یا نامعتبر است.",
      messageEn: "License key is empty.",
      messageFa: "کلید لایسنس خالی یا نامعتبر است."
    });
  }

  const keys = readKeys();
  const found = findKeyRecord(keys, rawKey);

  if (!found || !found.record) {
    await sendToLogGroup(
      `❌ تلاش با کلید اشتباه یا حذف‌شده\n` +
        `• محل: ${stageLabel}\n` +
        `• عنوان: ${INVALID_TITLE}\n` +
        `• کلید: ${rawKey}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(401).json({
      valid: false,
      status: "INVALID",
      key_title: INVALID_TITLE,
      message: `کلید ${INVALID_TITLE} است.`,
      messageEn: "Invalid or deleted license key.",
      messageFa: `کلید ${INVALID_TITLE} است.`
    });
  }

  const key = found.key;
  const record = found.record;
  const remainingMs = Number(record.expiresAt || 0) - Date.now();

  if (remainingMs <= 0) {
    keys[key].active = false;
    keys[key].statusTitle = EXPIRED_TITLE;
    writeKeys(keys);

    await sendToLogGroup(
      `⌛ تلاش با کلید منقضی\n` +
        `• محل: ${stageLabel}\n` +
        `• عنوان: ${EXPIRED_TITLE}\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(402).json({
      valid: false,
      status: "EXPIRED",
      key_title: EXPIRED_TITLE,
      remaining: "0d 0h 0m",
      remainingFormatted: "0d 0h 0m",
      message: `کلید ${EXPIRED_TITLE} است.`,
      messageEn: "License time has expired.",
      messageFa: `کلید ${EXPIRED_TITLE} است.`
    });
  }

  if (!record.active) {
    await sendToLogGroup(
      `🚫 تلاش با کلید بسته\n` +
        `• محل: ${stageLabel}\n` +
        `• عنوان: ${CLOSED_TITLE}\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(403).json({
      valid: false,
      status: "CLOSED",
      key_title: CLOSED_TITLE,
      message: `کلید ${CLOSED_TITLE} است.`,
      messageEn: "License key is disabled.",
      messageFa: `کلید ${CLOSED_TITLE} است.`
    });
  }

  const remText = formatRemaining(record.expiresAt);
  await sendToLogGroup(
    `✅ ورود موفق با کلید معتبر\n` +
      `• محل: ${stageLabel}\n` +
      `• عنوان: ${ACTIVE_TITLE}\n` +
      `• کلید: ${key}\n` +
      `• زمان باقی‌مانده: ${remText}\n` +
      `• دستگاه: ${deviceInfo}\n` +
      `• IP: ${ip}`
  );

  return res.status(200).json({
    valid: true,
    status: "ACTIVE",
    key_title: ACTIVE_TITLE,
    message: "لایسنس با موفقیت تایید شد.",
    plan: record.plan || "VIP",
    binName: record.binFile || "default_profile.bin",
    expiresAt: record.expiresAt,
    expires_at: record.expiresAt,
    remaining: remText,
    remaining_text: remText,
    remainingSeconds: Math.floor(remainingMs / 1000),
    remainingFormatted: remText
  });
}

app.post("/api/verify-key", handleVerifyKeyRequest);
app.post("/api/verify", handleVerifyKeyRequest);

app.get("/api/bin/:filename", (req, res) => {
  const safeName = path.basename(req.params.filename);
  const filePath = path.join(DATA_DIR, safeName);
  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ ok: false, message: "BIN not found" });
  }
  res.setHeader("Content-Type", "application/octet-stream");
  return res.sendFile(filePath);
});

async function finalizeCreatedKey(chatId, days, hours, mins) {
  const ms = durationToMs(days, hours, mins) || durationToMs(7, 0, 0);
  const newKey = generateKeyCode();
  const keys = readKeys();
  keys[newKey] = {
    active: true,
    statusTitle: ACTIVE_TITLE,
    plan: "VIP",
    binFile: "default_profile.bin",
    expiresAt: Date.now() + ms
  };
  writeKeys(keys);
  await sendMainMenu(
    chatId,
    `🔑 کلید جدید ساخته شد:\n${newKey}\n• عنوان: ${ACTIVE_TITLE}\n⏳ اعتبار اولیه: ${formatRemaining(keys[newKey].expiresAt)}`
  );
}

app.post("/telegram/webhook", async (req, res) => {
  res.sendStatus(200);

  const cb = req.body?.callback_query;
  if (cb) {
    const chatId = String(cb.message?.chat?.id || "");
    const userId = String(cb.from?.id || "");
    const data = String(cb.data || "");

    if (ADMIN_ID && userId !== ADMIN_ID) {
      await telegramApi("answerCallbackQuery", {
        callback_query_id: cb.id,
        text: "فقط ادمین دسترسی دارد",
        show_alert: true
      });
      return;
    }

    await telegramApi("answerCallbackQuery", { callback_query_id: cb.id });

    if (data === "menu_home") {
      adminFlows.delete(userId);
      await sendMainMenu(chatId);
      return;
    }

    if (data === "menu_gen") {
      await telegramApi("sendMessage", { chat_id: chatId, text: "در حال ساخت کلید جدید..." });
      await finalizeCreatedKey(chatId, 7, 0, 0);
      return;
    }

    if (data === "menu_check") {
      adminFlows.set(userId, { action: "CHECK", days: 0, hours: 0, mins: 0 });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "یکی از کلیدهای زیر را لمس کن تا وضعیت و تایمش بررسی شود:",
        reply_markup: buildKeyPickerKeyboard("pick_CHECK")
      });
      return;
    }

    if (data === "menu_close") {
      adminFlows.set(userId, { action: "CLOSE", days: 0, hours: 0, mins: 0 });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "کلیدی که می‌خواهی بسته شود را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard("pick_CLOSE")
      });
      return;
    }

    if (data === "menu_open") {
      adminFlows.set(userId, { action: "OPEN", days: 0, hours: 0, mins: 0 });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "کلیدی که می‌خواهی باز شود را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard("pick_OPEN")
      });
      return;
    }

    if (data === "menu_del") {
      adminFlows.set(userId, { action: "DELETE", days: 0, hours: 0, mins: 0 });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "کلیدی که می‌خواهی کامل حذف شود را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard("pick_DELETE")
      });
      return;
    }

    if (data === "menu_renew" || data === "menu_add" || data === "menu_sub") {
      const action = data === "menu_renew" ? "RENEW" : data === "menu_add" ? "ADD" : "SUB";
      adminFlows.set(userId, {
        action,
        targetKey: null,
        days: action === "RENEW" ? 7 : 0,
        hours: 0,
        mins: 0
      });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "ابتدا کلید مورد نظر را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard(`pick_${action}`)
      });
      return;
    }

    if (data.startsWith("pick_")) {
      const rest = data.slice(5);
      const sep = rest.indexOf(":");
      const action = rest.slice(0, sep);
      const key = rest.slice(sep + 1);
      const keys = readKeys();
      const rec = keys[key];

      if (!rec) {
        await sendMainMenu(chatId, `کلید ${INVALID_TITLE} است یا پیدا نشد.`);
        return;
      }

      if (action === "CHECK") {
        adminFlows.delete(userId);
        const statusTitle =
          Number(rec.expiresAt || 0) <= Date.now()
            ? EXPIRED_TITLE
            : rec.active
              ? ACTIVE_TITLE
              : CLOSED_TITLE;
        await sendMainMenu(
          chatId,
          `🔍 وضعیت کلید:\n• کلید: ${key}\n• عنوان: ${statusTitle}\n• وضعیت: ${rec.active ? "فعال ✅" : "بسته 🚫"}\n• تایم باقی‌مانده: ${formatRemaining(rec.expiresAt)}`
        );
      } else if (action === "CLOSE") {
        adminFlows.delete(userId);
        keys[key].active = false;
        keys[key].statusTitle = CLOSED_TITLE;
        writeKeys(keys);
        await sendMainMenu(chatId, `🚫 کلید بسته شد:\n${key}\n• عنوان: ${CLOSED_TITLE}`);
      } else if (action === "OPEN") {
        adminFlows.delete(userId);
        if (Number(keys[key].expiresAt || 0) <= Date.now()) {
          keys[key].active = false;
          keys[key].statusTitle = EXPIRED_TITLE;
          writeKeys(keys);
          await sendMainMenu(chatId, `⌛ کلید منقضی است:\n${key}\n• عنوان: ${EXPIRED_TITLE}\nابتدا تایم آن را تمدید کن.`);
          return;
        }
        keys[key].active = true;
        keys[key].statusTitle = ACTIVE_TITLE;
        writeKeys(keys);
        await sendMainMenu(chatId, `🔓 کلید باز شد:\n${key}\n• عنوان: ${ACTIVE_TITLE}\n• تایم باقی‌مانده: ${formatRemaining(keys[key].expiresAt)}`);
      } else if (action === "DELETE") {
        adminFlows.delete(userId);
        delete keys[key];
        writeKeys(keys);
        await sendMainMenu(chatId, `🗑 کلید حذف شد:\n${key}\n• عنوان: ${INVALID_TITLE}`);
      } else if (action === "RENEW" || action === "ADD" || action === "SUB") {
        const flow = {
          action,
          targetKey: key,
          days: action === "RENEW" ? 7 : 1,
          hours: 0,
          mins: 0
        };
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text: `تنظیم زمان برای کلید:\n${key}\nتایم فعلی: ${formatRemaining(rec.expiresAt)}\n\nمقدار مورد نظر را با دکمه‌ها انتخاب کن:`,
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
      }
      return;
    }

    if (data.startsWith("t_")) {
      const flow = adminFlows.get(userId);
      if (!flow || !flow.targetKey) return;

      if (data === "t_noop") return;

      if (data === "t_d_-1") flow.days = Math.max(0, flow.days - 1);
      else if (data === "t_d_+1") flow.days += 1;
      else if (data === "t_d_+7") flow.days += 7;
      else if (data === "t_h_-1") flow.hours = Math.max(0, flow.hours - 1);
      else if (data === "t_h_+1") flow.hours = (flow.hours + 1) % 24;
      else if (data === "t_h_+2") flow.hours = (flow.hours + 2) % 24;
      else if (data === "t_m_set0") flow.mins = 0;
      else if (data === "t_m_set15") flow.mins = 15;
      else if (data === "t_m_set30") flow.mins = 30;
      else if (data === "t_m_set60") {
        flow.mins = 0;
        flow.hours += 1;
      } else if (data === "t_m_-5") flow.mins = Math.max(0, flow.mins - 5);
      else if (data === "t_m_+5") {
        flow.mins += 5;
        if (flow.mins >= 60) {
          flow.mins -= 60;
          flow.hours += 1;
        }
      } else if (data === "t_m_+10") {
        flow.mins += 10;
        if (flow.mins >= 60) {
          flow.mins -= 60;
          flow.hours += 1;
        }
      } else if (data === "t_apply") {
        const keys = readKeys();
        const k = flow.targetKey;
        if (!keys[k]) {
          adminFlows.delete(userId);
          await sendMainMenu(chatId, `کلید ${INVALID_TITLE} است یا پیدا نشد.`);
          return;
        }
        const deltaMs = durationToMs(flow.days, flow.hours, flow.mins);
        if (deltaMs <= 0) {
          await telegramApi("sendMessage", {
            chat_id: chatId,
            text: "مقدار زمان باید بزرگ‌تر از صفر باشد.",
            reply_markup: buildTimeBuilderKeyboard(flow)
          });
          return;
        }

        if (flow.action === "RENEW" || flow.action === "ADD") {
          const base = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()));
          keys[k].expiresAt = base + deltaMs;
          keys[k].active = true;
          keys[k].statusTitle = ACTIVE_TITLE;
        } else if (flow.action === "SUB") {
          keys[k].expiresAt = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()) - deltaMs);
        }

        writeKeys(keys);
        adminFlows.delete(userId);
        await sendMainMenu(
          chatId,
          `✅ انجام شد!\n• کلید: ${k}\n• عنوان: ${keys[k].active ? ACTIVE_TITLE : CLOSED_TITLE}\n• تغییر اعمال‌شده: ${flow.days}d ${flow.hours}h ${flow.mins}m\n• تایم باقی‌مانده جدید: ${formatRemaining(keys[k].expiresAt)}`
        );
        return;
      }

      adminFlows.set(userId, flow);
      await telegramApi("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        reply_markup: buildTimeBuilderKeyboard(flow)
      }).catch(async () => {
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text: `انتخاب فعلی: ${flow.days} روز | ${flow.hours} ساعت | ${flow.mins} دقیقه`,
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
      });
      return;
    }

    if (data === "menu_keys") {
      const keys = readKeys();
      const entries = Object.entries(keys);
      const txt = entries.length
        ? entries
            .map(([k, v]) => {
              const title =
                Number(v.expiresAt || 0) <= Date.now()
                  ? EXPIRED_TITLE
                  : v.active
                    ? ACTIVE_TITLE
                    : CLOSED_TITLE;
              return `• ${k} | ${title} | ${formatRemaining(v.expiresAt)}`;
            })
            .join("\n")
        : "کلیدی ثبت نشده است.";
      await sendMainMenu(chatId, `📋 لیست کلیدها:\n${txt}`);
      return;
    }

    if (data === "menu_bin") {
      const exists = fs.existsSync(defaultBinPath);
      const size = exists ? fs.statSync(defaultBinPath).size : 0;
      await sendMainMenu(
        chatId,
        `📦 وضعیت BIN:\nنام: default_profile.bin\nوضعیت: ${exists ? "موجود ✅" : "ناموجود ❌"}\nحجم: ${size} بایت\n\nبرای آپلود BIN جدید، یک فایل در چت بفرست.`
      );
    }
    return;
  }

  const msg = req.body?.message;
  if (!msg) return;

  const chatId = String(msg.chat.id);
  const userId = String(msg.from?.id || "");
  if (ADMIN_ID && userId !== ADMIN_ID) return;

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
      await sendMainMenu(
        chatId,
        `📦 فایل BIN جدید ذخیره شد!\nنام: default_profile.bin\nحجم: ${buffer.length} بایت`
      );
      return;
    }
  }

  await sendMainMenu(chatId);
});

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  if (BOT_TOKEN && RENDER_EXTERNAL_URL) {
    const webhookUrl = `${RENDER_EXTERNAL_URL}/telegram/webhook`;
    await telegramApi("setWebhook", { url: webhookUrl }).catch(() => {});
  }
});
