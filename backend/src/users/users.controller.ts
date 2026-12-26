import {
  Controller, Get, Post, Put, Delete, Body, Param, Query, UseGuards, Request, Res,
  UseInterceptors, UploadedFile, BadRequestException,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { randomUUID } from 'crypto';
import { UsersService } from './users.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { AssignRolesDto } from './dto/assign-roles.dto';
import { sendWorkbook, stamp } from '../lib/spreadsheet';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { StaffGuard } from '../auth/staff.guard';
import { Roles } from '../auth/roles.decorator';

type AuthedRequest = { user: { id: string; clientId: string } };

@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Controller('api/users')
export class UsersController {
  constructor(private usersService: UsersService) {}

  // GET is open to any authenticated *staff* member — the ticket detail/create
  // screens need the user list to show/assign technicians. StaffGuard keeps
  // external customers out, so the internal staff roster isn't disclosed to them.
  @Get()
  @UseGuards(StaffGuard)
  // `includeCustomerAdmins` is the Users screen's view: staff plus every client's
  // admin. A client's employees are never listed — they are managed in My Team.
  findAll(@Request() req: AuthedRequest, @Query('includeCustomerAdmins') includeCustomerAdmins?: string) {
    return this.usersService.findAll(req.user.clientId, includeCustomerAdmins === 'true');
  }

  // ---- Employee Master import / export ----
  // An employee *is* a staff user, so these live here rather than on an
  // `employees` controller there is deliberately no such thing as. Declared
  // before `:id`, or the param route swallows them.

  /** Every employee as a spreadsheet, ready to be edited and posted back. */
  @Get('employees/export')
  @Roles('Admin')
  async exportEmployees(@Request() req: AuthedRequest, @Res() res: Response) {
    sendWorkbook(res, `employees-${stamp()}.xlsx`, await this.usersService.exportEmployees(req.user.clientId));
  }

  /** The blank import template — the same columns, with an Instructions sheet. */
  @Get('employees/import-template')
  @Roles('Admin')
  employeeTemplate(@Res() res: Response) {
    sendWorkbook(res, 'employee-import-template.xlsx', this.usersService.employeeImportTemplate());
  }

  /** Bulk add/update, matched on employee ID then username. */
  @Post('employees/import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importEmployees(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.usersService.importEmployees(req.user.clientId, req.user.id, file);
  }

  // ---- Users screen import ----
  // Its own sheet (login fields + Roles), separate from the Employee Master's.
  // Also declared before `:id`.

  /** The blank Users import template, with an Instructions sheet. */
  @Get('import-template')
  @Roles('Admin')
  userTemplate(@Res() res: Response) {
    sendWorkbook(res, 'user-import-template.xlsx', this.usersService.userImportTemplate());
  }

  /** Bulk add logins. Add-only: an existing username or email is refused, never updated. */
  @Post('import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importUsers(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.usersService.importUsers(req.user.clientId, req.user.id, file);
  }

  @Get(':id')
  @UseGuards(StaffGuard)
  findOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.usersService.findOne(id, req.user.clientId);
  }

  @Post()
  @Roles('Admin')
  create(@Body() dto: CreateUserDto, @Request() req: AuthedRequest) {
    return this.usersService.create(dto, req.user.clientId, req.user.id);
  }

  @Put(':id')
  @Roles('Admin')
  update(@Param('id') id: string, @Body() dto: UpdateUserDto, @Request() req: AuthedRequest) {
    return this.usersService.update(id, dto, req.user.clientId, req.user.id);
  }

  @Delete(':id')
  @Roles('Admin')
  remove(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.usersService.remove(id, req.user.clientId);
  }

  /** The Employee Master photo (client request) — an image, 5 MB at most; replaces any earlier one. */
  @Post(':id/photo')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('photo', {
    storage: diskStorage({
      destination: join(process.cwd(), 'uploads/employees'),
      filename: (_req, file, cb) => cb(null, `${randomUUID()}${extname(file.originalname).toLowerCase() || '.jpg'}`),
    }),
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => (file.mimetype.startsWith('image/')
      ? cb(null, true)
      : cb(new BadRequestException('The photo must be an image'), false)),
  }))
  setPhoto(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.usersService.setPhoto(id, file, req.user.clientId, req.user.id);
  }

  @Delete(':id/photo')
  @Roles('Admin')
  removePhoto(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.usersService.removePhoto(id, req.user.clientId, req.user.id);
  }

  @Post(':id/roles')
  @Roles('Admin')
  assignRoles(@Param('id') id: string, @Body() dto: AssignRolesDto, @Request() req: AuthedRequest) {
    return this.usersService.assignRoles(id, dto.roleIds, req.user.clientId, req.user.id);
  }
}
