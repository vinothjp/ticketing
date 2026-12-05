import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { randomUUID } from 'crypto';

/** Multer options every CR upload uses: files under uploads/change-requests, 5 MB each (kept in sync with frontend uploads.ts). */
export const CR_UPLOAD = {
  storage: diskStorage({
    destination: join(process.cwd(), 'uploads/change-requests'),
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname)}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
};
