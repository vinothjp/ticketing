import { Controller, Get, Post, Patch, Delete, Body, Param, Query, UseGuards, Request, UseInterceptors, UploadedFiles, BadRequestException } from '@nestjs/common';
import { APPROVAL_KINDS, type ApprovalKind } from './change-stage';
import { FilesInterceptor } from '@nestjs/platform-express';
import { CrFlowService } from './cr-flow.service';
import { CrUatService } from './cr-uat.service';
import { CrAttachmentsService, CUSTOMER_ATTACHMENT_TYPES } from './cr-attachments.service';
import { CR_UPLOAD } from './cr-upload';
import { ChangeRequestsService } from './change-requests.service';
import { CrOptionsService } from './cr-options.service';
import { CreateCustomerChangeRequestDto, CrApprovalDecisionDto, CrRejectDto, CustomerReviewDto, CustomerUatScenarioDto, CustomerUatDefectDto } from './dto/change-request.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { CustomerAdminGuard } from '../auth/customer-admin.guard';

type AuthedRequest = { user: { id: string; clientId: string; customerCompanyId: string } };

// Customer company admin: raise CRs for their company, and review and
// approve/reject the ones the provider sends them.
@UseGuards(JwtAuthGuard, TenantGuard, CustomerAdminGuard)
@Controller('api/my-change-requests')
export class MyChangeRequestsController {
  constructor(
    private crs: ChangeRequestsService,
    private options: CrOptionsService,
    private flow: CrFlowService,
    private uat: CrUatService,
    private attachments: CrAttachmentsService,
  ) {}

  // The New Change Request form's dropdowns (declared before ':id').
  @Get('options')
  listOptions(@Request() req: AuthedRequest, @Query('listKey') listKey?: string) {
    return this.options.findAll(req.user.clientId, listKey);
  }

  // Their products a CR may be raised on (declared before ':id').
  @Get('products')
  products(@Request() req: AuthedRequest) {
    return this.crs.crProducts(req.user.clientId, req.user.customerCompanyId);
  }

  @Post()
  create(@Body() dto: CreateCustomerChangeRequestDto, @Request() req: AuthedRequest) {
    return this.crs.createForCustomer(dto, req.user);
  }

  @Get()
  list(@Request() req: AuthedRequest) {
    return this.crs.listForCustomer(req.user.clientId, req.user.customerCompanyId);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.crs.findOneForCustomer(id, req.user);
  }

  @Get(':id/history')
  history(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.crs.historyForCustomer(id, req.user);
  }

  @Post(':id/approve')
  approve(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.crs.customerApprove(id, req.user);
  }

  @Post(':id/reject')
  reject(@Param('id') id: string, @Body() dto: CrRejectDto, @Request() req: AuthedRequest) {
    return this.crs.customerReject(id, dto, req.user);
  }

  // ---- UAT: theirs to run (client request) ----
  @Get(':id/uat')
  uatView(@Param('id') id: string, @Request() req: AuthedRequest) { return this.uat.customerView(id, req.user); }

  @Post(':id/uat/kickoff')
  uatKickoff(@Param('id') id: string, @Request() req: AuthedRequest) { return this.uat.kickoff(id, req.user); }

  @Post(':id/uat/close')
  uatClose(@Param('id') id: string, @Request() req: AuthedRequest) { return this.uat.closeUat(id, req.user); }

  @Post(':id/uat/scenarios')
  uatAddScenario(@Param('id') id: string, @Body() dto: CustomerUatScenarioDto, @Request() req: AuthedRequest) {
    return this.uat.addScenario(id, dto, req.user);
  }

  @Patch(':id/uat/scenarios/:scenarioId')
  uatEditScenario(@Param('id') id: string, @Param('scenarioId') sid: string, @Body() dto: CustomerUatScenarioDto, @Request() req: AuthedRequest) {
    return this.uat.updateScenario(id, sid, dto, req.user);
  }

  @Delete(':id/uat/scenarios/:scenarioId')
  uatDeleteScenario(@Param('id') id: string, @Param('scenarioId') sid: string, @Request() req: AuthedRequest) {
    return this.uat.removeScenario(id, sid, req.user);
  }

  @Post(':id/uat/defects')
  uatAddDefect(@Param('id') id: string, @Body() dto: CustomerUatDefectDto, @Request() req: AuthedRequest) {
    return this.uat.addDefect(id, dto, req.user);
  }

  @Patch(':id/uat/defects/:defectId')
  uatEditDefect(@Param('id') id: string, @Param('defectId') did: string, @Body() dto: CustomerUatDefectDto, @Request() req: AuthedRequest) {
    return this.uat.updateDefectAsCustomer(id, did, dto, req.user);
  }

  @Delete(':id/uat/defects/:defectId')
  uatDeleteDefect(@Param('id') id: string, @Param('defectId') did: string, @Request() req: AuthedRequest) {
    return this.uat.removeDefectAsCustomer(id, did, req.user);
  }

  // The Review stage is theirs: they write the review (client request).
  @Post(':id/review')
  review(@Param('id') id: string, @Body() dto: CustomerReviewDto, @Request() req: AuthedRequest) {
    return this.flow.customerReview(id, dto, req.user);
  }

  // The commercial flow: the customer's decision on a charge / FSD / quote asked of them.
  @Post(':id/approvals/:approvalId/decision')
  decide(
    @Param('id') id: string, @Param('approvalId') approvalId: string,
    @Body() dto: CrApprovalDecisionDto, @Request() req: AuthedRequest,
  ) {
    return this.flow.customerDecide(id, approvalId, dto, req.user);
  }

  // Their own requirement document and the FSD sent to them.
  @Get(':id/attachments')
  async attachmentList(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.findOneForCustomer(id, req.user);
    const all = await this.attachments.list(id, undefined, req.user.clientId);
    return all.filter((a) => CUSTOMER_ATTACHMENT_TYPES.includes(a.entityType));
  }

  @Post(':id/attachments/upload')
  @UseInterceptors(FilesInterceptor('attachments', 5, CR_UPLOAD))
  async upload(@Param('id') id: string, @UploadedFiles() files: Express.Multer.File[], @Request() req: AuthedRequest) {
    await this.crs.findOneForCustomer(id, req.user);
    return this.attachments.upload(id, 'requirement', undefined, files, req.user.clientId, req.user);
  }

  // The chat shared with the provider.
  @Get(':id/messages')
  async messages(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.findOneForCustomer(id, req.user);
    return this.flow.listMessages(id);
  }

  @Post(':id/messages')
  @UseInterceptors(FilesInterceptor('attachments', 5, CR_UPLOAD))
  async postMessage(
    @Param('id') id: string, @Body('body') body: string,
    @UploadedFiles() files: Express.Multer.File[], @Request() req: AuthedRequest,
  ) {
    await this.crs.findOneForCustomer(id, req.user);
    return this.flow.postMessage(id, req.user.clientId, body, files, req.user, true);
  }
}
