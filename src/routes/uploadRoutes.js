import { Router } from "express";
import multer from "multer";

const maximumImageSize = 5 * 1024 * 1024;
const allowedImageTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maximumImageSize, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (!allowedImageTypes.has(file.mimetype)) {
      const error = new Error("Only JPEG, PNG, WebP, or GIF images are allowed.");
      error.code = "INVALID_IMAGE_TYPE";
      callback(error);
      return;
    }
    callback(null, true);
  },
});

function receiveImage(req, res, next) {
  upload.single("image")(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({
        success: false,
        message: "Image must be 5 MB or smaller.",
      });
    }
    if (error.code === "INVALID_IMAGE_TYPE") {
      return res.status(400).json({ success: false, message: error.message });
    }
    return res.status(400).json({
      success: false,
      message: "A single image file is required in the image field.",
    });
  });
}

function upstreamMessage(result) {
  const message = result?.error?.message;
  return typeof message === "string" ? message : "ImgBB rejected the upload.";
}

export function createUploadRoutes(authenticate) {
  const router = Router();

  router.post("/image", authenticate, (req, res, next) => {
    if (!process.env.IMGBB_API_KEY?.trim()) {
      return res.status(503).json({
        success: false,
        message: "Image uploads are temporarily unavailable.",
      });
    }
    return receiveImage(req, res, next);
  }, async (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        success: false,
        message: "An image file is required in the image field.",
      });
    }

    try {
      const endpoint = new URL("https://api.imgbb.com/1/upload");
      endpoint.searchParams.set("key", process.env.IMGBB_API_KEY.trim());
      const body = new URLSearchParams({
        image: req.file.buffer.toString("base64"),
      });
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body,
      });
      const result = await response.json();
      const url = result?.data?.display_url ?? result?.data?.url;
      if (!response.ok || result?.success !== true || typeof url !== "string") {
        console.warn(`ImgBB upload rejected with HTTP ${response.status}: ${upstreamMessage(result)}`);
        return res.status(502).json({
          success: false,
          message: `Image upload failed: ${upstreamMessage(result)}`,
        });
      }

      return res.status(200).json({ success: true, url });
    } catch (error) {
      console.warn(`ImgBB upload request failed: ${error instanceof Error ? error.name : "UnknownError"}`);
      return res.status(502).json({
        success: false,
        message: "Image upload failed: the image service could not be reached.",
      });
    }
  });

  return router;
}
