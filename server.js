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
const RENDER_EXTERNAL_URL = (
  process.env.RENDER_EXTERNAL_URL ||
  process.env.KEEP_ALIVE_URL ||
  "https://phoenix-license-server.onrender.com"
).replace(/\/+$/, "");

const DATA_DIR = path.join(__dirname, "cloud_storage");
const KEYS_FILE = path.join(DATA_DIR, "keys.json");

const EXPIRED_MSG = "کلید تایمش تموم شده";
const INVALID_MSG = "کلید نامعتبر است";
const CLOSED_MSG = "کلید بسته شده است";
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

function isRateLimited(ipKey, maxHits = 60, windowMs = 60_000) {
  const now = Date.now();
  const entry = verifyRateMap.get(ipKey);
  if (!entry || now > entry.resetAt) {
    verifyRateMap.set(ipKey, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > maxHits;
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
      raw[k].statusTitle = EXPIRED_MSG;
      changed = true;
    }
  }
  if (changed) {
    writeKeys(raw);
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
  if (diffMs <= 0) return `0d 0h 0m (${EXPIRED_MSG})`;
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    return await res.json().catch(() => null);
  } catch (_) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function sendToLogGroup(text) {
  if (!BOT_TOKEN || !LOG_CHAT_ID) return;
  await telegramApi("sendMessage", {
    chat_id: LOG_CHAT_ID,
    text
  });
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
  rows.push([{ text: "⬅️ بازگشت", callback_data: "menu_home" }]);
  return { inline_keyboard: rows };
}

function buildTimeBuilderKeyboard(flow) {
  const { days, hours, mins, typeField } = flow;
  return {
    inline_keyboard: [
      [
        { text: "روز -", callback_data: "t_d_sub1" },
        { text: `📅 ${days} روز`, callback_data: "t_noop" },
        { text: "روز +", callback_data: "t_d_add1" },
        { text: "⌨️ تایپ روز", callback_data: "t_type_days" }
      ],
      [
        { text: "ساعت -", callback_data: "t_h_sub1" },
        { text: `🕒 ${hours} ساعت`, callback_data: "t_noop" },
        { text: "ساعت +", callback_data: "t_h_add1" },
        { text: "⌨️ تایپ ساعت", callback_data: "t_type_hours" }
      ],
      [
        { text: "دقیقه -", callback_data: "t_m_sub5" },
        { text: `⏱ ${mins} دقیقه`, callback_data: "t_noop" },
        { text: "دقیقه +", callback_data: "t_m_add5" },
        { text: "⌨️ تایپ دقیقه", callback_data: "t_type_mins" }
      ],
      [
        {
          text: typeField ? `✍️ حالت تایپ: ${typeField}` : "✅ تایید و اعمال زمان",
          callback_data: typeField ? "t_noop" : "t_apply"
        }
      ],
      [
        { text: "⬅️ بازگشت", callback_data: "menu_home" }
      ]
    ]
  };
}

function formatTimeBuilderText(flow, extraNotice = "") {
  const keys = readKeys();
  const rec = keys[flow.targetKey];
  const rem = rec ? formatRemaining(rec.expiresAt) : "نامشخص";
  const modeLabel =
    flow.action === "SUB"
      ? "➖ کم کردن زمان"
      : flow.action === "ADD"
        ? "➕ افزودن زمان"
        : "⏳ تمدید کلید";
  const noticeLine = extraNotice ? `\n\n${extraNotice}` : "";
  return (
    `${modeLabel}\n` +
    `• کلید: ${flow.targetKey}\n` +
    `• تایم فعلی کلید: ${rem}\n` +
    `• مقدار انتخاب‌شده: ${flow.days} روز | ${flow.hours} ساعت | ${flow.mins} دقیقه` +
    noticeLine
  );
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
  res.status(200).json({ ok: true, botConfigured: Boolean(BOT_TOKEN), ts: Date.now() });
});

app.post("/api/log-entry", async (req, res) => {
  const clientIp = getClientIp(req, req.body?.ip);
  if (isRateLimited(`log:${clientIp}`, 80, 60_000)) {
    return res.status(200).json({ ok: true });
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

  res.status(200).json({ ok: true });
});

async function handleVerifyKeyRequest(req, res) {
  const body = req.body || {};
  const rawKey = String(body.key || "").trim();
  const deviceInfo = String(body.deviceInfo || body.device_id || "Unknown Device").trim().slice(0, 120);
  const stageHeader = String(req.headers["x-client-stage"] || body.stage || "app_start").trim();
  const stageLabel = formatStageLabel(stageHeader);
  const ip = getClientIp(req, body.ip);

  if (isRateLimited(`verify:${ip}`, 80, 60_000)) {
    return res.status(200).json({
      valid: false,
      status: "RATE_LIMITED",
      key_title: "محدودیت موقت درخواست",
      message: "تعداد درخواست‌ها زیاد است؛ کمی صبر کنید."
    });
  }

  if (!rawKey || rawKey.length > 160) {
    return res.status(200).json({
      valid: false,
      status: "INVALID",
      key_title: INVALID_MSG,
      message: INVALID_MSG,
      messageEn: "Invalid license key.",
      messageFa: INVALID_MSG
    });
  }

  const keys = readKeys();
  const found = findKeyRecord(keys, rawKey);

  if (!found || !found.record) {
    sendToLogGroup(
      `❌ تلاش با کلید اشتباه یا حذف‌شده\n` +
        `• محل: ${stageLabel}\n` +
        `• وضعیت: ${INVALID_MSG}\n` +
        `• کلید: ${rawKey}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(200).json({
      valid: false,
      status: "INVALID",
      key_title: INVALID_MSG,
      message: INVALID_MSG,
      messageEn: "Invalid or deleted license key.",
      messageFa: INVALID_MSG
    });
  }

  const key = found.key;
  const record = found.record;
  const remainingMs = Number(record.expiresAt || 0) - Date.now();

  if (remainingMs <= 0) {
    keys[key].active = false;
    keys[key].statusTitle = EXPIRED_MSG;
    writeKeys(keys);

    sendToLogGroup(
      `⌛ تلاش با کلید منقضی\n` +
        `• محل: ${stageLabel}\n` +
        `• وضعیت: ${EXPIRED_MSG}\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(200).json({
      valid: false,
      status: "EXPIRED",
      key_title: EXPIRED_MSG,
      remaining: "0d 0h 0m",
      remainingFormatted: "0d 0h 0m",
      message: EXPIRED_MSG,
      messageEn: "License time has expired.",
      messageFa: EXPIRED_MSG
    });
  }

  if (!record.active) {
    sendToLogGroup(
      `🚫 تلاش با کلید بسته\n` +
        `• محل: ${stageLabel}\n` +
        `• وضعیت: ${CLOSED_MSG}\n` +
        `• کلید: ${key}\n` +
        `• دستگاه: ${deviceInfo}\n` +
        `• IP: ${ip}`
    );
    return res.status(200).json({
      valid: false,
      status: "CLOSED",
      key_title: CLOSED_MSG,
      message: CLOSED_MSG,
      messageEn: "License key is disabled.",
      messageFa: CLOSED_MSG
    });
  }

  const remText = formatRemaining(record.expiresAt);
  sendToLogGroup(
    `✅ ورود موفق با کلید معتبر\n` +
      `• محل: ${stageLabel}\n` +
      `• وضعیت: ${ACTIVE_TITLE}\n` +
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
    `🔑 کلید جدید ساخته شد:\n${newKey}\n• وضعیت: ${ACTIVE_TITLE}\n⏳ اعتبار اولیه: ${formatRemaining(keys[newKey].expiresAt)}`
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
      await finalizeCreatedKey(chatId, 7, 0, 0);
      return;
    }

    if (data === "menu_check") {
      adminFlows.set(userId, { action: "CHECK" });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "یکی از کلیدهای زیر را لمس کن تا وضعیت و تایمش بررسی شود:",
        reply_markup: buildKeyPickerKeyboard("pick_CHECK")
      });
      return;
    }

    if (data === "menu_close") {
      adminFlows.set(userId, { action: "CLOSE" });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "کلیدی که می‌خواهی بسته شود را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard("pick_CLOSE")
      });
      return;
    }

    if (data === "menu_open") {
      adminFlows.set(userId, { action: "OPEN" });
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: "کلیدی که می‌خواهی باز شود را انتخاب کن:",
        reply_markup: buildKeyPickerKeyboard("pick_OPEN")
      });
      return;
    }

    if (data === "menu_del") {
      adminFlows.set(userId, { action: "DELETE" });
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
        mins: 0,
        typeField: null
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
        await sendMainMenu(chatId, `${INVALID_MSG} یا پیدا نشد.`);
        return;
      }

      if (action === "CHECK") {
        adminFlows.delete(userId);
        const statusTitle =
          Number(rec.expiresAt || 0) <= Date.now()
            ? EXPIRED_MSG
            : rec.active
              ? ACTIVE_TITLE
              : CLOSED_MSG;
        await sendMainMenu(
          chatId,
          `🔍 وضعیت کلید:\n• کلید: ${key}\n• وضعیت: ${statusTitle}\n• تایم باقی‌مانده: ${formatRemaining(rec.expiresAt)}`
        );
      } else if (action === "CLOSE") {
        adminFlows.delete(userId);
        keys[key].active = false;
        keys[key].statusTitle = CLOSED_MSG;
        writeKeys(keys);
        await sendMainMenu(chatId, `🚫 کلید بسته شد:\n${key}\n• وضعیت: ${CLOSED_MSG}`);
      } else if (action === "OPEN") {
        adminFlows.delete(userId);
        if (Number(keys[key].expiresAt || 0) <= Date.now()) {
          keys[key].active = false;
          keys[key].statusTitle = EXPIRED_MSG;
          writeKeys(keys);
          await sendMainMenu(chatId, `⌛ ${EXPIRED_MSG}:\n${key}\nابتدا تایم آن را تمدید کن.`);
          return;
        }
        keys[key].active = true;
        keys[key].statusTitle = ACTIVE_TITLE;
        writeKeys(keys);
        await sendMainMenu(chatId, `🔓 کلید باز شد:\n${key}\n• وضعیت: ${ACTIVE_TITLE}\n• تایم باقی‌مانده: ${formatRemaining(keys[key].expiresAt)}`);
      } else if (action === "DELETE") {
        adminFlows.delete(userId);
        delete keys[key];
        writeKeys(keys);
        await sendMainMenu(chatId, `🗑 کلید به صورت کامل حذف شد و از کار افتاد:\n${key}`);
      } else if (action === "RENEW" || action === "ADD" || action === "SUB") {
        const flow = {
          action,
          targetKey: key,
          days: action === "RENEW" ? 7 : 0,
          hours: 0,
          mins: 0,
          typeField: null
        };
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text: formatTimeBuilderText(flow),
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
      }
      return;
    }

    if (data.startsWith("t_")) {
      const flow = adminFlows.get(userId);
      if (!flow || !flow.targetKey) return;

      if (data === "t_noop") return;

      if (data === "t_d_sub1") {
        flow.typeField = null;
        flow.days = Math.max(0, flow.days - 1);
      } else if (data === "t_d_add1") {
        flow.typeField = null;
        flow.days += 1;
      } else if (data === "t_h_sub1") {
        flow.typeField = null;
        flow.hours = Math.max(0, flow.hours - 1);
      } else if (data === "t_h_add1") {
        flow.typeField = null;
        flow.hours += 1;
      } else if (data === "t_m_sub5") {
        flow.typeField = null;
        flow.mins = Math.max(0, flow.mins - 5);
      } else if (data === "t_m_add5") {
        flow.typeField = null;
        flow.mins += 5;
      } else if (data === "t_type_days") {
        flow.typeField = "DAYS";
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text:
            flow.action === "SUB"
              ? "تایمی که می‌خوای از روز کم بشه رو بفرست (فقط عدد):"
              : "عددی که می‌خوای به روز اضافه یا تنظیم بشه رو بنویس (فقط عدد):",
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
        return;
      } else if (data === "t_type_hours") {
        flow.typeField = "HOURS";
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text:
            flow.action === "SUB"
              ? "تایمی که می‌خوای از ساعت کم بشه رو بفرست (فقط عدد):"
              : "عددی که می‌خوای به ساعت اضافه یا تنظیم بشه رو بنویس (فقط عدد):",
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
        return;
      } else if (data === "t_type_mins") {
        flow.typeField = "MINS";
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text:
            flow.action === "SUB"
              ? "تایمی که می‌خوای از دقیقه کم بشه رو بفرست (فقط عدد):"
              : "عددی که می‌خوای به دقیقه اضافه بشه رو بنویس (فقط عدد):",
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
        return;
      } else if (data === "t_apply") {
        const keys = readKeys();
        const k = flow.targetKey;
        if (!keys[k]) {
          adminFlows.delete(userId);
          await sendMainMenu(chatId, `${INVALID_MSG} یا پیدا نشد.`);
          return;
        }
        const deltaMs = durationToMs(flow.days, flow.hours, flow.mins);
        if (deltaMs <= 0) {
          await telegramApi("sendMessage", {
            chat_id: chatId,
            text: formatTimeBuilderText(flow, "⚠️ مقدار زمان باید بزرگ‌تر از صفر باشد."),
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
          const nextExp = Math.max(Date.now(), Number(keys[k].expiresAt || Date.now()) - deltaMs);
          keys[k].expiresAt = nextExp;
          if (nextExp <= Date.now()) {
            keys[k].active = false;
            keys[k].statusTitle = EXPIRED_MSG;
          }
        }

        writeKeys(keys);
        flow.typeField = null;
        adminFlows.set(userId, flow);
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text: formatTimeBuilderText(
            flow,
            `✅ تایم تنظیم شد!\nتایم باقی‌مانده فعلی کلید: ${formatRemaining(keys[k].expiresAt)}\nبرای خروج روی دکمه «بازگشت» بزن.`
          ),
          reply_markup: buildTimeBuilderKeyboard(flow)
        });
        return;
      }

      adminFlows.set(userId, flow);
      await telegramApi("editMessageText", {
        chat_id: chatId,
        message_id: cb.message.message_id,
        text: formatTimeBuilderText(flow),
        reply_markup: buildTimeBuilderKeyboard(flow)
      }).catch(async () => {
        await telegramApi("sendMessage", {
          chat_id: chatId,
          text: formatTimeBuilderText(flow),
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
                  ? EXPIRED_MSG
                  : v.active
                    ? ACTIVE_TITLE
                    : CLOSED_MSG;
              return `• ${k} | ${title} | ${formatRemaining(v.expiresAt)}`;
            })
            .join("\n")
        : "کلیدی ثبت نشده است.";
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: `📋 لیست کلیدها:\n${txt}`,
        reply_markup: {
          inline_keyboard: [[{ text: "⬅️ بازگشت", callback_data: "menu_home" }]]
        }
      });
      return;
    }

    if (data === "menu_bin") {
      const exists = fs.existsSync(defaultBinPath);
      const size = exists ? fs.statSync(defaultBinPath).size : 0;
      await telegramApi("sendMessage", {
        chat_id: chatId,
        text: `📦 وضعیت BIN:\nنام: default_profile.bin\nوضعیت: ${exists ? "موجود ✅" : "ناموجود ❌"}\nحجم: ${size} بایت\n\nبرای آپلود BIN جدید، یک فایل در چت بفرست.`,
        reply_markup: {
          inline_keyboard: [[{ text: "⬅️ بازگشت", callback_data: "menu_home" }]]
        }
      });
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

  const textVal = String(msg.text || "").trim();
  const activeFlow = adminFlows.get(userId);
  if (activeFlow && activeFlow.typeField && activeFlow.targetKey && /^-?\d+$/.test(textVal)) {
    const num = Math.max(0, parseInt(textVal, 10));
    if (activeFlow.typeField === "DAYS") activeFlow.days = num;
    else if (activeFlow.typeField === "HOURS") activeFlow.hours = num;
    else if (activeFlow.typeField === "MINS") activeFlow.mins = num;
    activeFlow.typeField = null;
    adminFlows.set(userId, activeFlow);

    await telegramApi("sendMessage", {
      chat_id: chatId,
      text: formatTimeBuilderText(
        activeFlow,
        `✅ تایم تنظیم شد!\nمقدار فعلی: ${activeFlow.days} روز | ${activeFlow.hours} ساعت | ${activeFlow.mins} دقیقه\nمنوی شیشه‌ای باز می‌ماند؛ برای برگشت دکمه «بازگشت» را بزن.`
      ),
      reply_markup: buildTimeBuilderKeyboard(activeFlow)
    });
    return;
  }

  await sendMainMenu(chatId);
});

function startKeepAliveLoop() {
  if (!RENDER_EXTERNAL_URL) return;
  setInterval(async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      await fetch(`${RENDER_EXTERNAL_URL}/health`, {
        method: "GET",
        signal: controller.signal
      });
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }, 55_000);
}

app.listen(PORT, async () => {
  console.log(`Server running on port ${PORT}`);
  startKeepAliveLoop();
  if (BOT_TOKEN && RENDER_EXTERNAL_URL) {
    const webhookUrl = `${RENDER_EXTERNAL_URL}/telegram/webhook`;
    await telegramApi("setWebhook", { url: webhookUrl });
  }
});
