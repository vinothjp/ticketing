import {
  Controller, Get, Post, Patch, Put, Delete, Body, Param, UseGuards, Request, Res, UseInterceptors, UploadedFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { sendWorkbook, stamp } from '../lib/spreadsheet';
import { ProductsService } from './products.service';
import {
  CreateProductDto, UpdateProductDto, CreateModuleDto, UpdateModuleDto, AddConsultantDto, SetConsultantModeDto,
} from './dto/product.dto';
import { SetProductTechDto } from './dto/tech-assistance.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';

type AuthedRequest = { user: { id: string; clientId: string } };

// Reads open to staff (ticket forms/dropdowns need them); config is Admin-only.
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles('Admin', 'Viewer')
@Controller('api/products')
export class ProductsController {
  constructor(private service: ProductsService) {}

  @Get()
  list(@Request() req: AuthedRequest) {
    return this.service.list(req.user.clientId);
  }

  // ---- consultants as a sheet — declared before ':id', or it swallows them ----

  @Get('consultants/import-template')
  @Roles('Admin')
  consultantTemplate(@Res() res: Response) {
    sendWorkbook(res, 'product-consultants-import-template.xlsx', this.service.consultantTemplate());
  }

  @Get('consultants/export')
  @Roles('Admin')
  async exportConsultants(@Request() req: AuthedRequest, @Res() res: Response) {
    sendWorkbook(res, `product-consultants-${stamp()}.xlsx`, await this.service.exportConsultants(req.user.clientId));
  }

  /** Sets the Products screen's consultants from a sheet. Per-row account. */
  @Post('consultants/import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importConsultants(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.service.importConsultants(req.user.clientId, file);
  }

  @Get(':id')
  getOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.getOne(id, req.user.clientId);
  }

  @Post()
  @Roles('Admin')
  createProduct(@Body() dto: CreateProductDto, @Request() req: AuthedRequest) {
    return this.service.createProduct(dto, req.user.clientId);
  }

  // ---- product-level agents (no module) ----
  @Post(':id/consultants')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  addProductConsultant(@Param('id') id: string, @Body() dto: AddConsultantDto, @Request() req: AuthedRequest) {
    return this.service.addProductConsultant(id, dto, req.user.clientId);
  }

  @Delete(':id/consultants/:consultantId')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  removeProductConsultant(@Param('id') id: string, @Param('consultantId') consultantId: string, @Request() req: AuthedRequest) {
    return this.service.removeProductConsultant(id, consultantId, req.user.clientId);
  }

  @Put(':id/consultants/:consultantId/primary')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  setProductPrimary(@Param('id') id: string, @Param('consultantId') consultantId: string, @Request() req: AuthedRequest) {
    return this.service.setProductPrimary(id, consultantId, req.user.clientId);
  }

  @Put(':id/tech-assistance')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  setTechAssistance(@Param('id') id: string, @Body() dto: SetProductTechDto, @Request() req: AuthedRequest) {
    return this.service.setTechAssistance(id, dto.categories, req.user.clientId);
  }

  @Put(':id/consultant-mode')
  @Roles('Admin')
  setConsultantMode(@Param('id') id: string, @Body() dto: SetConsultantModeDto, @Request() req: AuthedRequest) {
    return this.service.setConsultantMode(id, dto.mode, req.user.clientId);
  }

  @Patch(':id')
  @Roles('Admin')
  updateProduct(@Param('id') id: string, @Body() dto: UpdateProductDto, @Request() req: AuthedRequest) {
    return this.service.updateProduct(id, dto, req.user.clientId);
  }

  @Delete(':id')
  @Roles('Admin')
  removeProduct(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.removeProduct(id, req.user.clientId);
  }

  @Post(':id/modules')
  @Roles('Admin')
  addModule(@Param('id') id: string, @Body() dto: CreateModuleDto, @Request() req: AuthedRequest) {
    return this.service.addModule(id, dto, req.user.clientId);
  }

  @Patch('modules/:moduleId')
  @Roles('Admin')
  updateModule(@Param('moduleId') moduleId: string, @Body() dto: UpdateModuleDto, @Request() req: AuthedRequest) {
    return this.service.updateModule(moduleId, dto, req.user.clientId);
  }

  @Delete('modules/:moduleId')
  @Roles('Admin')
  removeModule(@Param('moduleId') moduleId: string, @Request() req: AuthedRequest) {
    return this.service.removeModule(moduleId, req.user.clientId);
  }

  @Post('modules/:moduleId/consultants')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  addConsultant(@Param('moduleId') moduleId: string, @Body() dto: AddConsultantDto, @Request() req: AuthedRequest) {
    return this.service.addConsultant(moduleId, dto, req.user.clientId);
  }

  @Delete('modules/:moduleId/consultants/:consultantId')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  removeConsultant(@Param('moduleId') moduleId: string, @Param('consultantId') consultantId: string, @Request() req: AuthedRequest) {
    return this.service.removeConsultant(moduleId, consultantId, req.user.clientId);
  }

  @Put('modules/:moduleId/consultants/:consultantId/primary')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  setPrimary(@Param('moduleId') moduleId: string, @Param('consultantId') consultantId: string, @Request() req: AuthedRequest) {
    return this.service.setPrimary(moduleId, consultantId, req.user.clientId);
  }
}
