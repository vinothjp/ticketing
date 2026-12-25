import {
  Controller, Get, Post, Put, Patch, Delete, Body, Param, UseGuards, Request, Res,
  UseInterceptors, UploadedFile, BadRequestException,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { diskStorage } from 'multer';
import { extname, join } from 'path';
import { CustomerCompaniesService } from './customer-companies.service';
import { SupportHoursService } from './support-hours.service';
import { CustomerProductsService } from './customer-products.service';
import { ClientLocationsService } from './client-locations.service';
import { SetLocationsDto } from './dto/client-location.dto';
import { CreateCompanyDto, UpdateCompanyDto, CreateContactDto, CustomerAdminDto, SendWelcomeDto } from './dto/customer-company.dto';
import {
  AssignProductDto, UpdateProductTermsDto, RenewAmcDto, GrantRequestDto, DeclineRequestDto, SetContractDto,
  RenewContractDto, AddCustomerConsultantDto, LogUsageDto, SetPoNumberDto, SetModuleActiveDto, SetProductManagerDto, SetDeploymentModelDto, SetTrApprovalDto,
  SetClientTypeDto, SetClientServicesDto,
} from './dto/customer-product.dto';
import { sendWorkbook, stamp } from '../lib/spreadsheet';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { StaffGuard } from '../auth/staff.guard';
import { Roles } from '../auth/roles.decorator';

type AuthedRequest = { user: { id: string; clientId: string; roles: string[] } };

import { SetCustomerTechDto } from '../products/dto/tech-assistance.dto';

/** Consultants read the client screens; only a tenant Admin sees what a client pays. */
const isAdmin = (req: AuthedRequest) => req.user.roles.includes('Admin');

/**
 * Multer config for a PO invoice, on the same template as the client logo:
 * disk storage under uploads/, a type filter, a size cap, and the served path
 * stored on the record. An invoice arrives as a PDF or as a scan, so images are
 * accepted alongside PDFs — `prefix` keeps one client's uploads identifiable on
 * disk, and `originalname` is preserved on the record because the stored name is
 * time-stamped and would read as gibberish in a link.
 */
const PO_INVOICE_TYPES = /^(application\/pdf|image\/)/;
const poInvoiceUpload = (prefix: string, param: string) =>
  FileInterceptor('invoice', {
    storage: diskStorage({
      destination: join(process.cwd(), 'uploads/po'),
      filename: (req: any, file, cb) =>
        cb(null, `${prefix}-${req.params[param]}-${Date.now()}${extname(file.originalname)}`),
    }),
    fileFilter: (_req, file, cb) => {
      if (!PO_INVOICE_TYPES.test(file.mimetype)) {
        cb(new BadRequestException('The PO invoice must be a PDF or an image'), false);
        return;
      }
      cb(null, true);
    },
    limits: { fileSize: 5 * 1024 * 1024 },
  });

@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Controller('api/customer-companies')
export class CustomerCompaniesController {
  constructor(
    private service: CustomerCompaniesService,
    private supportHours: SupportHoursService,
    private customerProducts: CustomerProductsService,
    private locations: ClientLocationsService,
  ) {}

  // ---- Provider: product requests queue (declared before :id routes) ----
  // Admins see and decide every request; a client's account manager sees and
  // decides that client's requests only - the service scopes it (requestScope).
  @Get('product-requests')
  @Roles('Admin', 'Viewer')
  listProductRequests(@Request() req: AuthedRequest) {
    return this.customerProducts.listRequests(req.user.clientId, req.user);
  }

  /** Whether the viewer has a Product Requests screen at all (Admin, or account manager of any client). */
  @Get('product-requests/access')
  @Roles('Admin', 'Viewer')
  productRequestsAccess(@Request() req: AuthedRequest) {
    return this.customerProducts.requestsAccess(req.user.clientId, req.user);
  }

  // Manual "check coverage now" — the timer also runs this on a schedule.
  @Post('amc/run-sweep')
  @Roles('Admin')
  runAmcSweep() {
    return this.customerProducts.runExpirySweep();
  }

  @Post('product-requests/:reqId/grant')
  @Roles('Admin', 'Viewer')
  grantProductRequest(@Param('reqId') reqId: string, @Body() dto: GrantRequestDto, @Request() req: AuthedRequest) {
    return this.customerProducts.grantRequest(reqId, dto, req.user.clientId, req.user);
  }

  @Post('product-requests/:reqId/decline')
  @Roles('Admin', 'Viewer')
  declineProductRequest(@Param('reqId') reqId: string, @Body() dto: DeclineRequestDto, @Request() req: AuthedRequest) {
    return this.customerProducts.declineRequest(reqId, dto.note, req.user.clientId, req.user);
  }

  // ---- Provider: a company's purchased products + AMC/warranty terms ----
  @Get(':id/product-contract')
  @Roles('Admin', 'Viewer')
  getContract(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.customerProducts.getContract(id, req.user.clientId, !isAdmin(req));
  }

  @Put(':id/product-contract')
  @Roles('Admin')
  setContract(@Param('id') id: string, @Body() dto: SetContractDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setContract(id, dto, req.user.clientId, req.user.id);
  }

  // What the client bought. Its own route rather than a field on PATCH :id,
  // because going to IMPLEMENTATION clears every AMC term — the Edit Client
  // dialog confirms before it calls this.
  @Put(':id/client-type')
  @Roles('Admin')
  setClientType(@Param('id') id: string, @Body() dto: SetClientTypeDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setClientType(id, dto.type, req.user.clientId);
  }

  // An Implementation client's contract services (CR applicable and limits).
  @Patch(':id/services')
  @Roles('Admin')
  setClientServices(@Param('id') id: string, @Body() dto: SetClientServicesDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setClientServices(id, dto, req.user.clientId);
  }

  @Post(':id/contract-usage')
  @Roles('Admin')
  logContractUsage(@Param('id') id: string, @Body() dto: LogUsageDto, @Request() req: AuthedRequest) {
    return this.customerProducts.logContractUsage(id, dto, req.user.clientId);
  }

  @Post(':id/contract-renew')
  @Roles('Admin')
  renewContract(@Param('id') id: string, @Body() dto: RenewContractDto, @Request() req: AuthedRequest) {
    return this.customerProducts.renewContract(id, dto, req.user.clientId);
  }

  @Get(':id/purchased-products')
  @Roles('Admin', 'Viewer')
  purchasedProducts(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.customerProducts.listCompanyProducts(id, req.user.clientId, !isAdmin(req));
  }

  @Post(':id/purchased-products')
  @Roles('Admin')
  assignProduct(@Param('id') id: string, @Body() dto: AssignProductDto, @Request() req: AuthedRequest) {
    return this.customerProducts.assignProduct(id, dto, req.user.clientId, req.user.id);
  }

  @Patch('purchased-products/:cpId')
  @Roles('Admin')
  updateProductTerms(@Param('cpId') cpId: string, @Body() dto: UpdateProductTermsDto, @Request() req: AuthedRequest) {
    return this.customerProducts.updateTerms(cpId, dto, req.user.clientId, req.user.id);
  }

  // ---- PO invoice (the file; the PO number itself rides the terms above) ----
  // One pair per contract scope, mirroring where the terms are edited: the
  // shared contract's invoice hangs off the company, a per-product one off the
  // purchase. Stored under uploads/po and served at /uploads, so the admin can
  // open it from the client screen whenever they want.

  @Patch('purchased-products/:cpId/po')
  @Roles('Admin')
  setProductPoNumber(@Param('cpId') cpId: string, @Body() dto: SetPoNumberDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setProductPoNumber(cpId, req.user.clientId, dto.poNumber);
  }

  @Post('purchased-products/:cpId/po-invoice')
  @Roles('Admin')
  @UseInterceptors(poInvoiceUpload('cp', 'cpId'))
  uploadProductPoInvoice(
    @Param('cpId') cpId: string, @UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.customerProducts.setProductPoInvoice(cpId, req.user.clientId, {
      url: `/uploads/po/${file.filename}`, name: file.originalname,
    });
  }

  @Delete('purchased-products/:cpId/po-invoice')
  @Roles('Admin')
  removeProductPoInvoice(@Param('cpId') cpId: string, @Request() req: AuthedRequest) {
    return this.customerProducts.clearProductPoInvoice(cpId, req.user.clientId);
  }

  @Post('purchased-products/:cpId/renew')
  @Roles('Admin')
  renewAmc(@Param('cpId') cpId: string, @Body() dto: RenewAmcDto, @Request() req: AuthedRequest) {
    return this.customerProducts.renewAmc(cpId, dto, req.user.clientId);
  }

  @Post('purchased-products/:cpId/usage')
  @Roles('Admin')
  logUsage(@Param('cpId') cpId: string, @Body() dto: LogUsageDto, @Request() req: AuthedRequest) {
    return this.customerProducts.logUsage(cpId, dto, req.user.clientId);
  }

  @Patch('purchased-products/:cpId/manager')
  @Roles('Admin')
  setProductManager(@Param('cpId') cpId: string, @Body() dto: SetProductManagerDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setProductManager(cpId, dto.userId, req.user.clientId);
  }

  @Patch('purchased-products/:cpId/deployment-model')
  @Roles('Admin')
  setDeploymentModel(@Param('cpId') cpId: string, @Body() dto: SetDeploymentModelDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setDeploymentModel(cpId, dto.model, req.user.clientId);
  }

  /** "Moving TRs to production needs customer approval" (S/4HANA, TR Review). */
  @Patch('purchased-products/:cpId/tr-approval')
  @Roles('Admin')
  setTrApproval(@Param('cpId') cpId: string, @Body() dto: SetTrApprovalDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setTrApproval(cpId, dto.stage, dto.required, req.user.clientId);
  }

  @Patch('purchased-products/:cpId/modules/:moduleId')
  @Roles('Admin')
  setModuleActive(@Param('cpId') cpId: string, @Param('moduleId') moduleId: string, @Body() dto: SetModuleActiveDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setModuleActive(cpId, moduleId, dto.isActive, req.user.clientId);
  }

  // The whole product on or off for this client; reuses the module switch's body.
  @Patch('purchased-products/:cpId/active')
  @Roles('Admin')
  setProductActive(@Param('cpId') cpId: string, @Body() dto: SetModuleActiveDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setProductActive(cpId, dto.isActive, req.user.clientId);
  }

  @Delete('purchased-products/:cpId')
  @Roles('Admin')
  removePurchasedProduct(@Param('cpId') cpId: string, @Request() req: AuthedRequest) {
    return this.customerProducts.removeProduct(cpId, req.user.clientId);
  }

  // ---- Provider: customer-level consultants (auto-assignment overrides) ----
  @Get(':id/consultants')
  @Roles('Admin', 'Viewer')
  listConsultants(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.customerProducts.listCustomerConsultants(id, req.user.clientId);
  }

  @Post(':id/consultants')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  addConsultant(@Param('id') id: string, @Body() dto: AddCustomerConsultantDto, @Request() req: AuthedRequest) {
    return this.customerProducts.addCustomerConsultant(id, dto, req.user.clientId);
  }

  @Delete('consultants/:ccId')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  removeCustomerConsultant(@Param('ccId') ccId: string, @Request() req: AuthedRequest) {
    return this.customerProducts.removeCustomerConsultant(ccId, req.user.clientId);
  }

  @Put('consultants/:ccId/primary')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  setConsultantPrimary(@Param('ccId') ccId: string, @Request() req: AuthedRequest) {
    return this.customerProducts.setCustomerPrimary(ccId, req.user.clientId);
  }

  @Get(':id/tech-consultants')
  @Roles('Admin', 'Viewer')
  listTechConsultants(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.customerProducts.listTechConsultants(id, req.user.clientId);
  }

  @Put(':id/tech-consultants')
  @Roles('Admin', 'Manager') // a Manager assigns consultants too (client request)
  setTechConsultants(@Param('id') id: string, @Body() dto: SetCustomerTechDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setTechConsultants(id, dto.productId, dto.categories, req.user.clientId);
  }

  @Patch(':id/po')
  @Roles('Admin')
  setContractPoNumber(@Param('id') id: string, @Body() dto: SetPoNumberDto, @Request() req: AuthedRequest) {
    return this.customerProducts.setContractPoNumber(id, req.user.clientId, dto.poNumber);
  }

  @Post(':id/po-invoice')
  @Roles('Admin')
  @UseInterceptors(poInvoiceUpload('contract', 'id'))
  uploadContractPoInvoice(
    @Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest,
  ) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.customerProducts.setContractPoInvoice(id, req.user.clientId, {
      url: `/uploads/po/${file.filename}`, name: file.originalname,
    });
  }

  @Delete(':id/po-invoice')
  @Roles('Admin')
  removeContractPoInvoice(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.customerProducts.clearContractPoInvoice(id, req.user.clientId);
  }

  // ---- Client logo (stored on disk under uploads/logos, served at /uploads) ----
  @Post(':id/logo')
  @Roles('Admin')
  @UseInterceptors(
    FileInterceptor('logo', {
      storage: diskStorage({
        destination: join(process.cwd(), 'uploads/logos'),
        filename: (req: any, file, cb) => {
          cb(null, `cc-${req.params.id}-${Date.now()}${extname(file.originalname)}`);
        },
      }),
      fileFilter: (req, file, cb) => {
        if (!file.mimetype.startsWith('image/')) {
          cb(new BadRequestException('Only image files are allowed'), false);
          return;
        }
        cb(null, true);
      },
      limits: { fileSize: 2 * 1024 * 1024 },
    }),
  )
  uploadLogo(@Param('id') id: string, @UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    if (!file) throw new BadRequestException('No file uploaded');
    return this.service.setLogo(id, `/uploads/logos/${file.filename}`, req.user.clientId, req.user.id);
  }

  @Delete(':id/logo')
  @Roles('Admin')
  removeLogo(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.removeLogo(id, req.user.clientId, req.user.id);
  }

  // ---- import / export ----
  // Admin-only, like every other write on this controller: the sheet carries the
  // client's contact detail and posting one back adds and edits records.
  // Declared before `:id`, or the param route swallows them.

  /** The client list as a spreadsheet, ready to be edited and posted back. */
  @Get('export')
  @Roles('Admin')
  async exportClients(@Request() req: AuthedRequest, @Res() res: Response) {
    sendWorkbook(res, `clients-${stamp()}.xlsx`, await this.service.exportSheet(req.user.clientId));
  }

  /** The Clients screen's "Client products" template — client, product, deployment model, project manager. */
  @Get('products/import-template')
  @Roles('Admin')
  productTemplate(@Res() res: Response) {
    sendWorkbook(res, 'client-products-import-template.xlsx', this.customerProducts.productImportTemplate());
  }

  /** Assigns products to clients from one sheet, every client at once. Answers with a per-row account. */
  @Post('products/import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importProducts(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.customerProducts.importProductsSheet(req.user.clientId, req.user.id, file);
  }

  /** The Clients screen's "Client consultants" template — the export's Consultants columns. */
  @Get('consultants/import-template')
  @Roles('Admin')
  consultantTemplate(@Res() res: Response) {
    sendWorkbook(res, 'client-consultants-import-template.xlsx', this.customerProducts.consultantImportTemplate());
  }

  /** Sets clients' consultants from one sheet (or the export's Consultants sheet). Per-row account. */
  @Post('consultants/import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importConsultants(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.customerProducts.importConsultantsSheet(req.user.clientId, file);
  }

  /** The Clients screen's "Client locations" template — Company code, location name, address, coordinates, radius. */
  @Get('locations/import-template')
  @Roles('Admin')
  locationTemplate(@Res() res: Response) {
    sendWorkbook(res, 'client-locations-import-template.xlsx', this.locations.importTemplate());
  }

  /** Adds / updates client locations from one sheet (or the export's Locations sheet). Per-row account. */
  @Post('locations/import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importLocations(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.locations.importSheet(req.user.clientId, req.user.id, file);
  }

  /**
   * Send welcome emails (client request): the clients whose customer admin may
   * be sent one — an Admin all, an account manager their own (the service
   * narrows it) — and the send itself. Declared before `:id`.
   */
  @Get('welcome-emails')
  @Roles('Admin', 'Viewer')
  welcomeList(@Request() req: AuthedRequest) {
    return this.service.welcomeList(req.user.clientId, req.user);
  }

  @Post('welcome-emails')
  @Roles('Admin', 'Viewer')
  sendWelcomes(@Body() dto: SendWelcomeDto, @Request() req: AuthedRequest) {
    return this.service.sendWelcomes(req.user.clientId, req.user, dto.companyIds);
  }

  /** The blank import template — the same columns, with an Instructions sheet. */
  @Get('import-template')
  @Roles('Admin')
  clientTemplate(@Res() res: Response) {
    sendWorkbook(res, 'client-import-template.xlsx', this.service.importTemplate());
  }

  /** Bulk add/update, matched on code then name. Answers with a per-row account. */
  @Post('import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importClients(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.service.importSheet(req.user.clientId, req.user.id, file);
  }

  /** The ITSM dashboards' AMC-expiry card. Staff only; dates, no money. Before ':id'. */
  @Get('amc-expiring')
  @Roles('Admin', 'Viewer')
  amcExpiring(@Request() req: AuthedRequest) {
    return this.service.amcExpiring(req.user.clientId);
  }

  /** Customer admins no client holds yet — the New/Edit Client "link existing" picker. */
  @Get('available-admins')
  @Roles('Admin')
  availableAdmins(@Request() req: AuthedRequest) {
    return this.service.availableAdmins(req.user.clientId);
  }

  /** A client's locations (client request) — staff read them, for the attendance check to come. */
  @Get(':id/locations')
  @Roles('Admin', 'Viewer')
  listLocations(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.locations.list(id, req.user.clientId);
  }

  /** Replace a client's locations — the Edit Client page saves its whole list. */
  @Put(':id/locations')
  @Roles('Admin')
  setLocations(@Param('id') id: string, @Body() dto: SetLocationsDto, @Request() req: AuthedRequest) {
    return this.locations.replace(id, req.user.clientId, req.user.id, dto.locations);
  }

  // One client's core details (declared last so it doesn't shadow static routes).
  @Get(':id')
  @Roles('Admin', 'Viewer')
  getOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.getOne(id, req.user.clientId);
  }

  // Any authenticated staff member may list companies (needed for the ticket
  // filter). StaffGuard blocks customers — a customer must not see the tenant's
  // other client companies.
  @Get()
  @UseGuards(StaffGuard)
  list(@Request() req: AuthedRequest) {
    return this.service.list(req.user.clientId);
  }

  @Post()
  @Roles('Admin')
  create(@Body() dto: CreateCompanyDto, @Request() req: AuthedRequest) {
    // The form must hand over a customer admin; the import (which also creates)
    // goes through `importSheet` and is exempt.
    return this.service.create(dto, req.user.clientId, req.user.id, { requireAdmin: true });
  }

  @Patch(':id')
  @Roles('Admin')
  update(@Param('id') id: string, @Body() dto: UpdateCompanyDto, @Request() req: AuthedRequest) {
    return this.service.update(id, dto, req.user.clientId, req.user.id);
  }

  @Delete(':id')
  @Roles('Admin')
  remove(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.remove(id, req.user.clientId);
  }

  @Get(':id/products')
  @Roles('Admin')
  getProducts(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.getProducts(id, req.user.clientId);
  }

  // Support-hours usage for one company (staff — e.g. the ticket create banner).
  @Get(':id/support-usage')
  @UseGuards(StaffGuard)
  supportUsage(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.supportHours.usageForCompanyId(id, req.user.clientId);
  }

  @Get(':id/contacts')
  @Roles('Admin')
  listContacts(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.listContacts(id, req.user.clientId);
  }

  /** Gives an admin-less client its one customer admin — link an existing one or create a new login. */
  @Post(':id/admin')
  @Roles('Admin')
  setAdmin(@Param('id') id: string, @Body() dto: CustomerAdminDto, @Request() req: AuthedRequest) {
    return this.service.setAdmin(id, dto, req.user.clientId, req.user.id);
  }

  /** Unlinks the client's admin (the user is kept) so another can take the seat. */
  @Delete(':id/admin')
  @Roles('Admin')
  unlinkAdmin(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.service.unlinkAdmin(id, req.user.clientId, req.user.id);
  }

  @Post(':id/contacts')
  @Roles('Admin')
  addContact(@Param('id') id: string, @Body() dto: CreateContactDto, @Request() req: AuthedRequest) {
    return this.service.addContact(id, dto, req.user.clientId, req.user.id);
  }

  @Delete(':id/contacts/:userId')
  @Roles('Admin')
  removeContact(@Param('id') id: string, @Param('userId') userId: string, @Request() req: AuthedRequest) {
    return this.service.removeContact(id, userId, req.user.clientId);
  }
}
