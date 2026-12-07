import { ConflictException, Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { spawn } from 'child_process';
import { mkdir, readdir, rename, stat, unlink } from 'fs/promises';
import { join } from 'path';

// Deliberately not under uploads/, which is served to anyone holding a URL.
const BACKUP_DIR = process.env.BACKUP_DIR || join(process.cwd(), 'backups');
const NAME = /^[A-Za-z0-9_.-]+\.dump$/;

/**
 * Database backups on the server: a `pg_dump` custom-format archive (restore
 * with `pg_restore`). The file holds every organization's data and password
 * hashes, so no route serves it — it is collected from the server itself.
 * Uploaded files are not part of a database dump.
 */
@Injectable()
export class BackupService {
  private readonly logger = new Logger(BackupService.name);
  private running = false;

  async list() {
    await mkdir(BACKUP_DIR, { recursive: true });
    const files = (await readdir(BACKUP_DIR)).filter((f) => NAME.test(f));
    const rows = await Promise.all(
      files.map(async (name) => {
        const s = await stat(join(BACKUP_DIR, name));
        return { name, size: s.size, createdAt: s.mtime };
      }),
    );
    return { directory: BACKUP_DIR, backups: rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()) };
  }

  /** `label` marks why it was taken, e.g. `before-cleanup`. */
  async create(label = 'manual') {
    if (this.running) throw new ConflictException('A backup is already running — wait for it to finish');
    this.running = true;
    try {
      await mkdir(BACKUP_DIR, { recursive: true });
      const url = new URL(process.env.DATABASE_URL!);
      const database = url.pathname.slice(1);
      const when = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
      const name = `${database}_${when}_${label}.dump`;
      const target = join(BACKUP_DIR, name);
      const partial = `${target}.partial`;
      try {
        await this.dump(url, database, partial);
        await rename(partial, target);
      } catch (err) {
        await unlink(partial).catch(() => undefined);
        this.logger.error(`Backup failed: ${err instanceof Error ? err.message : String(err)}`);
        throw new InternalServerErrorException(
          `Backup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const s = await stat(target);
      this.logger.log(`Backup written: ${target} (${s.size} bytes)`);
      return { name, size: s.size, createdAt: s.mtime };
    } finally {
      this.running = false;
    }
  }

  private dump(url: URL, database: string, file: string) {
    return new Promise<void>((resolve, reject) => {
      // The password goes in the environment, never on the command line.
      const child = spawn(
        'pg_dump',
        ['-h', url.hostname, '-p', url.port || '5432', '-U', decodeURIComponent(url.username), '-F', 'c', '-f', file, database],
        { env: { ...process.env, PGPASSWORD: decodeURIComponent(url.password) } },
      );
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += String(d); });
      child.on('error', (err: NodeJS.ErrnoException) =>
        reject(err.code === 'ENOENT'
          ? new Error('pg_dump is not installed in the backend container — rebuild the backend image')
          : err));
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `pg_dump exited ${code}`))));
    });
  }
}
