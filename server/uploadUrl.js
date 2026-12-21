/**
 * ZIXPLON — Vercel serverless endpoint: presigned R2 upload URL
 *
 * Generic presign endpoint for any attachment that's too large (or too
 * variable in type) to stream through a Vercel function body — video,
 * voice notes, and chat/message file attachments all go through here.
 * The client asks for a short-lived, authorized PUT URL, then uploads
 * directly to R2.
 *
 * Required env vars (same R2 credentials already used by api/upload.js):
 *   R2_ACCOUNT_ID
 *   R2_ACCESS_KEY_ID
 *   R2_SECRET_ACCESS_KEY
 *   R2_BUCKET_NAME
 *   R2_PUBLIC_HOST   e.g. media.zixplon.in
 *
 * Login check (so only signed-in ZIXPLON users get upload URLs):
 *   SUPABASE_URL          your Supabase project URL
 *   SUPABASE_ANON_KEY     your Supabase anon (public) key
 *   REQUIRE_UPLOAD_AUTH   "true" = reject requests without a valid login (401)
 *                         anything else = only log a warning (safe while rolling out)
 */

import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "crypto";

const s3 = new S3Client({
  region: "auto",
  endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY,
  },
});

// R2 supports single-PUT objects up to 5GiB. This is a shared ceiling
// across video, voice notes, and file attachments.
const MAX_BYTES = 4 * 1024 * 1024 * 1024; // 4GB
const URL_EXPIRY_SECONDS = 60 * 30; // 30 min — generous for slow uploads

// Used only to pick a sensible stored filename extension — this is NOT
// an allow-list. We accept any contentType; this just prefers the
// original file's extension when we recognize it, and falls back to
// deriving one from contentType otherwise.
const KNOWN_EXTENSIONS = new Set([
  "jpg", "jpeg", "png", "webp", "gif",
  "mp4", "webm", "mov", "mkv", "m4v",
  "m4a", "mp3", "ogg", "wav",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "zip", "rar", "csv",
]);

// ── login check ──────────────────────────────────────────────────────────
const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  process.env.REACT_APP_SUPABASE_URL ||
  process.env.VITE_SUPABASE_URL ||
  process.env.NEXT_PUBLIC_SUPABASE_URL;

const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  process.env.REACT_APP_SUPABASE_ANON_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

const REQUIRE_AUTH = process.env.REQUIRE_UPLOAD_AUTH === "true";

// Returns the signed-in Supabase user, or null if the request has no valid login.
async function getAuthedUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !SUPABASE_URL || !SUPABASE_ANON_KEY) return null;

  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
    });
    if (!r.ok) return null;
    const user = await r.json();
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  // Only signed-in users may get an upload URL.
  if (REQUIRE_AUTH && (!SUPABASE_URL || !SUPABASE_ANON_KEY)) {
    console.error("[upload-url] REQUIRE_UPLOAD_AUTH is on but SUPABASE_URL / SUPABASE_ANON_KEY are missing");
    return res.status(500).json({ error: "Upload service is not configured" });
  }

  const user = await getAuthedUser(req);
  if (!user) {
    if (REQUIRE_AUTH) {
      return res.status(401).json({ error: "Please log in to upload files." });
    }
    console.warn("[upload-url] request without a valid login (allowed for now; set REQUIRE_UPLOAD_AUTH=true to block)");
  }

  const { contentType, fileSize, fileName } = req.body || {};

  if (!contentType || typeof contentType !== "string") {
    return res.status(400).json({ error: "contentType is required" });
  }

  if (!fileSize || typeof fileSize !== "number") {
    return res.status(400).json({ error: "fileSize is required" });
  }

  if (fileSize > MAX_BYTES) {
    return res.status(413).json({
      error: `File too large (max ${MAX_BYTES / (1024 * 1024 * 1024)}GB)`,
    });
  }

  try {
    const rawExt = (fileName || "").split(".").pop()?.toLowerCase();
    const ext =
      rawExt && KNOWN_EXTENSIONS.has(rawExt)
        ? rawExt
        : (contentType.split("/")[1] || "bin").replace(/[^a-z0-9]/gi, "") || "bin";

    const key = `attachments/${randomUUID()}.${ext}`;

    const command = new PutObjectCommand({
      Bucket: process.env.R2_BUCKET_NAME,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(s3, command, {
      expiresIn: URL_EXPIRY_SECONDS,
    });

    const publicUrl = `https://${process.env.R2_PUBLIC_HOST}/${key}`;

    return res.status(200).json({ uploadUrl, key, url: publicUrl });
  } catch (err) {
    console.error("R2 presign error:", err);
    return res.status(500).json({ error: "Failed to create upload URL" });
  }
}