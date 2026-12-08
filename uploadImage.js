import multer from "multer";

// Product images (and other public, non-sensitive images) are buffered in
// memory and pushed to Cloudinary — unlike employee documents (see
// upload.js), which stay on local disk behind an authenticated download
// endpoint on purpose, since those are private paperwork, not a public
// catalog image.
const storage = multer.memoryStorage();

const allowedTypes = ["image/png", "image/jpeg", "image/jpg", "image/webp"];

const fileFilter = (req, file, cb) => {
  if (allowedTypes.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(new Error("Only PNG, JPG, and WEBP images are allowed"), false);
  }
};

const uploadImage = multer({
  storage,
  fileFilter,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
});

export default uploadImage;
