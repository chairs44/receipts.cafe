import { createHash, randomUUID } from "node:crypto";
import { Redis } from "@upstash/redis";

const QUEUE_KEY = "receipt-drop:queue";
const LOG_KEY = "receipt-drop:log";
const LOG_RETENTION = 10_000;

// Sites besides this one whose own form may send a message here.
const PARTNER_ORIGINS = new Set(["https://davidsutrin.xyz", "https://www.davidsutrin.xyz"]);

let redis;

function envValue(...names) {
  for (const name of names) {
    const value = process.env[name];
    if (value && !/^\*+$/.test(value)) return value;
  }
  return undefined;
}

export function getRedis() {
  if (!redis) {
    const url = envValue(
      "UPSTASH_REDIS_REST_KV_REST_API_URL",
      "UPSTASH_REDIS_REST_URL"
    );
    const token = envValue(
      "UPSTASH_REDIS_REST_KV_REST_API_TOKEN",
      "UPSTASH_REDIS_REST_TOKEN"
    );
    redis = new Redis({ url, token });
  }
  return redis;
}

function settingInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded) return forwarded.split(",")[0].trim();
  return req.headers["x-real-ip"] || "unknown";
}

function requestOrigin(req) {
  const forwardedHost = req.headers["x-forwarded-host"];
  const host = typeof forwardedHost === "string" && forwardedHost
    ? forwardedHost.split(",")[0].trim()
    : req.headers.host;
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protocol = typeof forwardedProto === "string" && forwardedProto
    ? forwardedProto.split(",")[0].trim()
    : "https";

  if (!host || !/^https?$/.test(protocol)) return null;
  return `${protocol}://${host}`;
}

function isAllowedJsonRequest(req) {
  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  return contentType.startsWith("application/json")
    && Boolean(req.headers.origin)
    && (req.headers.origin === requestOrigin(req) || PARTNER_ORIGINS.has(req.headers.origin));
}

function sanitizeMessage(value, maxChars) {
  const message = String(value || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!message) return { error: "Message is empty." };
  if (message.length > maxChars) return { error: `Message must be ${maxChars} characters or fewer.` };
  if (/https?:\/\/|www\./i.test(message)) return { error: "Links are not allowed." };
  return { message };
}

async function incrementWithExpiry(key, seconds) {
  const redisClient = getRedis();
  const count = await redisClient.incr(key);
  if (count === 1) await redisClient.expire(key, seconds);
  return count;
}

export default async function handler(req, res) {
  res.setHeader("Vary", "Origin");
  if (PARTNER_ORIGINS.has(req.headers.origin)) {
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "86400");
      return res.status(204).end();
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  if (!isAllowedJsonRequest(req)) {
    return res.status(403).json({ ok: false, error: "Submissions must come from receipts.cafe." });
  }

  try {
    if (process.env.PRINT_ENABLED === "false") {
      return res.status(503).json({ ok: false, error: "Printer submissions are paused." });
    }

    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
    if (body.website) return res.status(200).json({ ok: true });

    const maxChars = settingInt("MESSAGE_MAX_CHARS", 300);
    const rateMax = settingInt("RATE_LIMIT_MAX", 5);
    const rateWindow = settingInt("RATE_LIMIT_WINDOW_SECONDS", 1800);
    const dailyLimit = settingInt("DAILY_LIMIT", 100);
    const dailyIpLimit = settingInt("DAILY_IP_LIMIT", 10);
    const isImage = body.kind === "image";
    if (body.kind && !["text", "image"].includes(body.kind)) return res.status(400).json({ok:false,error:"Invalid receipt type."});
    // 512 × 512 monochrome pixels, packed MSB first. No file parser or remote URL.
    if (isImage && (body.message || typeof body.raster !== "string" || body.raster.length !== 43692 ||
        !/^[A-Za-z0-9+/]{43691}=$/.test(body.raster) ||
        Buffer.from(body.raster, "base64").toString("base64") !== body.raster)) {
      return res.status(400).json({ok:false,error:"Invalid image crop."});
    }
    const sanitized = isImage ? {message:"[Image receipt]"} : sanitizeMessage(body.message, maxChars);
    if (sanitized.error) return res.status(400).json({ ok: false, error: sanitized.error });

    const redisClient = getRedis();
    const ipHash = createHash("sha256").update(String(clientIp(req))).digest("hex").slice(0, 20);
    const rateKey = `receipt-drop:rate:${rateWindow}:${ipHash}`;
    const day = new Date().toISOString().slice(0, 10);
    const dailyKey = `receipt-drop:daily:${day}`;
    const dailyIpKey = `receipt-drop:daily:${day}:${ipHash}`;
    const duplicateHash = createHash("sha256").update(isImage ? body.raster : sanitized.message.toLowerCase()).digest("hex");
    const duplicateKey = `receipt-drop:dupe:${duplicateHash}`;

    const rateCount = await incrementWithExpiry(rateKey, rateWindow);
    if (rateCount > rateMax) {
      return res.status(429).json({ ok: false, error: "Slow down. Try again later." });
    }

    const dailyIpCount = await incrementWithExpiry(dailyIpKey, 36 * 60 * 60);
    if (dailyIpCount > dailyIpLimit) {
      return res.status(429).json({ ok: false, error: "You've sent enough messages for today." });
    }

    const dailyCount = await incrementWithExpiry(dailyKey, 36 * 60 * 60);
    if (dailyCount > dailyLimit) {
      return res.status(429).json({ ok: false, error: "The printer has had enough for today." });
    }

    const isDuplicate = await redisClient.set(duplicateKey, "1", { nx: true, ex: 6 * 60 * 60 });
    if (!isDuplicate) {
      return res.status(409).json({ ok: false, error: "That message was already sent recently." });
    }

    const item = {
      id: randomUUID(),
      message: sanitized.message,
      createdAt: new Date().toISOString(),
      ipHash,
      ...(isImage ? {kind:"image", width:512, height:512, sha256:createHash("sha256").update(Buffer.from(body.raster, "base64")).digest("hex")} : {}),
    };

    const token = randomUUID();
    const trackingKey = createHash("sha256").update(token).digest("hex");
    const tx = redisClient.multi();
    tx.set("receipt-drop:view:" + trackingKey, { state: "queued" }, { ex: 86400 });
    tx.rpush(QUEUE_KEY, JSON.stringify({...item, trackingKey, ...(isImage ? {raster:body.raster} : {})}));
    tx.lpush(LOG_KEY, JSON.stringify(item));
    tx.ltrim(LOG_KEY, 0, LOG_RETENTION - 1);
    await tx.exec();

    return res.status(200).json({ ok: true, token });
  } catch (error) {
    console.error("receipt submit failed", {
      message: error?.message,
      hasIntegrationUrl: Boolean(process.env.UPSTASH_REDIS_REST_KV_REST_API_URL),
      hasIntegrationToken: Boolean(process.env.UPSTASH_REDIS_REST_KV_REST_API_TOKEN),
      hasAliasUrl: Boolean(process.env.UPSTASH_REDIS_REST_URL),
      hasAliasToken: Boolean(process.env.UPSTASH_REDIS_REST_TOKEN),
    });
    return res.status(500).json({ ok: false, error: "Submission service is unavailable." });
  }
}
