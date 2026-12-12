import {
  Body, Controller, Get, Param, Patch, Post, Request, UploadedFiles, UseGuards, UseInterceptors, BadRequestException,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname } from 'path';
import { randomUUID } from 'crypto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { StaffGuard } from '../auth/staff.guard';
import { BugReportsService, BUG_UPLOADS, type BugActor } from './bug-reports.service';
import { BugCommentDto, BugStatusDto, CreateBugReportDto, ReopenBugDto } from './dto/bug-report.dto';

type AuthedRequest = { user: BugActor };

/** Up to 5 files × 10 MB; `imagesOnly` for the report's screenshots. */
const files = (imagesOnly: boolean) => FilesInterceptor('files', 5, {
  storage: diskStorage({
    destination: BUG_UPLOADS,
    filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname)}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => (!imagesOnly || file.mimetype.startsWith('image/')
    ? cb(null, true)
    : cb(new BadRequestException('Screenshots must be images'), false)),
});

/**
 * Ticketing Bug Reporting — internal staff only (client request): `StaffGuard`
 * refuses every customer login. Who sees and changes what is the service's call.
 */
@UseGuards(JwtAuthGuard, TenantGuard, StaffGuard)
@Controller('api/bug-reports')
export class BugReportsController {
  constructor(private readonly bugs: BugReportsService) {}

  // Declared before `:id`, or the param route swallows it.
  @Get('access')
  access(@Request() req: AuthedRequest) {
    return this.bugs.access(req.user);
  }

  @Get()
  list(@Request() req: AuthedRequest) {
    return this.bugs.list(req.user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.bugs.findOne(id, req.user);
  }

  @Post()
  @UseInterceptors(files(true))
  create(@Body() dto: CreateBugReportDto, @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Request() req: AuthedRequest) {
    return this.bugs.create(req.user, dto, uploaded ?? []);
  }

  @Patch(':id/status')
  setStatus(@Param('id') id: string, @Body() dto: BugStatusDto, @Request() req: AuthedRequest) {
    return this.bugs.setStatus(id, dto, req.user);
  }

  @Post(':id/close')
  close(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.bugs.close(id, req.user);
  }

  @Post(':id/reopen')
  reopen(@Param('id') id: string, @Body() dto: ReopenBugDto, @Request() req: AuthedRequest) {
    return this.bugs.reopen(id, dto, req.user);
  }

  @Post(':id/comments')
  @UseInterceptors(files(false))
  comment(
    @Param('id') id: string, @Body() dto: BugCommentDto,
    @UploadedFiles() uploaded: Express.Multer.File[] | undefined, @Request() req: AuthedRequest,
  ) {
    return this.bugs.addComment(id, dto, uploaded ?? [], req.user);
  }
}
