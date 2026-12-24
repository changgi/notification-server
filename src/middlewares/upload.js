// src/middlewares/upload.js
const multer = require('multer');
const path   = require('path');
const fs     = require('fs');

const UPLOAD_DIR = path.join(__dirname, '../../data/uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// 허용 확장자
const ALLOWED_EXTS = [
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.hwp', '.hwpx', '.txt', '.csv', '.jpg', '.jpeg', '.png', '.gif', '.zip',
];

// 파일 크기 제한: 10MB
const MAX_SIZE = 10 * 1024 * 1024;

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const ts   = Date.now();
    const ext  = path.extname(file.originalname).toLowerCase();
    const base = path.basename(file.originalname, ext)
      .replace(/[^a-zA-Z0-9가-힣_-]/g, '_')
      .slice(0, 60);
    cb(null, `${ts}_${base}${ext}`);
  },
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname).toLowerCase();
  if (ALLOWED_EXTS.includes(ext)) {
    cb(null, true);
  } else {
    cb(new Error(`허용되지 않는 파일 형식: ${ext} (허용: ${ALLOWED_EXTS.join(', ')})`));
  }
};

// 단건 이메일용 (최대 5개 첨부)
const emailUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_SIZE, files: 5 },
});

/**
 * multer 에러 핸들러 미들웨어
 */
function handleUploadError(err, req, res, next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ success: false, message: '파일 크기는 10MB를 초과할 수 없습니다.' });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
      return res.status(400).json({ success: false, message: '첨부파일은 최대 5개까지 가능합니다.' });
    }
    return res.status(400).json({ success: false, message: err.message });
  }
  if (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
  next();
}

/**
 * 임시 업로드 파일 정리 (발송 완료 후 호출)
 */
function cleanupFiles(files = []) {
  files.forEach(f => {
    if (f.path && fs.existsSync(f.path)) {
      fs.unlink(f.path, (err) => {
        if (err) console.error('파일 삭제 실패:', f.path, err.message);
      });
    }
  });
}

module.exports = { emailUpload, handleUploadError, cleanupFiles };
