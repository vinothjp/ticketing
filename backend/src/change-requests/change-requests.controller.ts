import {
  Controller, Get, Post, Patch, Delete, Body, Param, Query, UseGuards, Request, Res,
  UseInterceptors, UploadedFiles, UploadedFile, BadRequestException,
} from '@nestjs/common';
import { APPROVAL_KINDS, type ApprovalKind } from './change-stage';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import { unlink } from 'fs/promises';
import type { Response } from 'express';
import { rangeStamp, sendWorkbook } from '../lib/spreadsheet';
import { ExportTicketsDto } from '../tickets/dto/export-tickets.dto';
import { ChangeRequestsService } from './change-requests.service';
import { CrFlowService } from './cr-flow.service';
import { CrUatService } from './cr-uat.service';
import { CR_UPLOAD } from './cr-upload';
import { CrOptionsService } from './cr-options.service';
import { CrAttachmentsService } from './cr-attachments.service';
import {
  CreateChangeRequestDto, UpdateChangeRequestDto,
  CreateCrOptionDto, UpdateCrOptionDto, CrAttachmentLinkDto,
  AdvanceStageDto, ReviewCrDto, AssignFunctionalAgentDto, SendFsdDto, SendQuoteDto, CreateCrTaskDto, UpdateCrTaskDto, MoveCrTaskDto, ProviderUatScenarioDto, ProviderUatDefectDto, UatTimeDto,
} from './dto/change-request.dto';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TenantGuard } from '../auth/tenant.guard';
import { RolesGuard } from '../auth/roles.guard';
import { Roles } from '../auth/roles.decorator';

type AuthedRequest = { user: { id: string; clientId: string; roles: string[]; username?: string } };

// Internal agents & admins only (no Customer role on any route).
@UseGuards(JwtAuthGuard, TenantGuard, RolesGuard)
@Roles('Admin', 'Viewer')
@Controller('api/change-requests')
export class ChangeRequestsController {
  constructor(
    private crs: ChangeRequestsService,
    private options: CrOptionsService,
    private attachments: CrAttachmentsService,
    private flow: CrFlowService,
    private uat: CrUatService,
  ) {}

  // ---- CR option store (declared before ':id' so "options" isn't a CR id) ----
  @Get('options')
  listOptions(@Request() req: AuthedRequest, @Query('listKey') listKey?: string) {
    return this.options.findAll(req.user.clientId, listKey);
  }

  @Post('options')
  @Roles('Admin')
  createOption(@Body() dto: CreateCrOptionDto, @Request() req: AuthedRequest) {
    return this.options.create(dto, req.user.clientId, req.user);
  }

  @Patch('options/:optId')
  @Roles('Admin')
  updateOption(@Param('optId') optId: string, @Body() dto: UpdateCrOptionDto, @Request() req: AuthedRequest) {
    return this.options.update(optId, dto, req.user.clientId, req.user);
  }

  @Delete('options/:optId')
  @Roles('Admin')
  removeOption(@Param('optId') optId: string, @Request() req: AuthedRequest) {
    return this.options.remove(optId, req.user.clientId);
  }

  /**
   * The list as a spreadsheet (client request; before ':id'). A POST, as on the
   * ticket list: the body carries the ids the screen is showing, and the rows
   * are still read through the list's own visibility rule.
   */
  @Post('export')
  async exportList(@Body() dto: ExportTicketsDto, @Request() req: AuthedRequest, @Res() res: Response) {
    const book = await this.crs.exportSheet(req.user.clientId, req.user, dto.ids);
    sendWorkbook(res, `change-requests-${rangeStamp(dto.from, dto.to)}.xlsx`, book);
  }

  /** The import template — the New Change Request form's fields (before ':id'). */
  @Get('import-template')
  @Roles('Admin')
  importTemplate(@Res() res: Response) {
    sendWorkbook(res, 'change-request-import-template.xlsx', this.crs.importTemplate());
  }

  /** Adds change requests from a sheet, one per row. Answers with a per-row account. */
  @Post('import')
  @Roles('Admin')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 5 * 1024 * 1024 } }))
  importSheet(@UploadedFile() file: Express.Multer.File, @Request() req: AuthedRequest) {
    return this.crs.importSheet(req.user.clientId, req.user, file);
  }

  // The client's products a CR may be raised on (New CR form; before ':id').
  @Get('products')
  products(@Request() req: AuthedRequest, @Query('customerCompanyId') customerCompanyId?: string) {
    return customerCompanyId ? this.crs.crProducts(req.user.clientId, customerCompanyId) : [];
  }

  // Who a CR task may be given to (client request): the client's consultants for its product.
  @Get(':id/task-assignees')
  async taskAssignees(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.flow.taskAssignees(id, req.user.clientId);
  }

  @Get(':id/agent-candidates')
  @Roles('Admin')
  agentCandidates(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.crs.agentCandidates(id, req.user.clientId);
  }

  // ---- Attachments (blueprint / supportive / uat slots) ----
  @Get(':id/attachments')
  async listAttachments(@Param('id') id: string, @Query('entityType') entityType: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.attachments.list(id, entityType, req.user.clientId);
  }

  @Post(':id/attachments/upload')
  @UseInterceptors(FilesInterceptor('attachments', 5, CR_UPLOAD))
  async uploadAttachment(
    @Param('id') id: string,
    @Body('entityType') entityType: string,
    @Body('title') title: string | undefined,
    @UploadedFiles() files: Express.Multer.File[],
    @Request() req: AuthedRequest,
  ) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.attachments.upload(id, entityType, title, files, req.user.clientId, req.user);
  }

  @Post(':id/attachments/link')
  async addAttachmentLink(@Param('id') id: string, @Body() dto: CrAttachmentLinkDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.attachments.addLink(id, dto.entityType, dto.url, dto.fileName, dto.title, req.user.clientId, req.user);
  }

  @Delete('attachments/:attId')
  async removeAttachment(@Param('attId') attId: string, @Request() req: AuthedRequest) {
    const crId = await this.attachments.crOf(attId, req.user.clientId);
    await this.crs.assertVisible(crId, req.user.clientId, req.user);
    await this.crs.assertHandler(crId, req.user.clientId, req.user);
    return this.attachments.remove(attId, req.user.clientId);
  }

  // ---- Change requests ----
  @Get()
  list(
    @Request() req: AuthedRequest,
    @Query('search') search?: string,
    @Query('status') status?: string,
    @Query('priority') priority?: string,
  ) {
    return this.crs.list(req.user.clientId, { search, status, priority }, req.user);
  }

  @Get(':id')
  findOne(@Param('id') id: string, @Request() req: AuthedRequest) {
    return this.crs.findOne(id, req.user.clientId, req.user);
  }

  // The audit history (client request) — money entries are the Admins' alone.
  @Get(':id/history')
  async history(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.crs.historyForStaff(id, req.user.clientId, req.user);
  }

  // Provider-side creation is an Admin's alone — customers raise theirs on My Change Requests.
  @Post()
  @Roles('Admin')
  create(@Body() dto: CreateChangeRequestDto, @Request() req: AuthedRequest) {
    return this.crs.createByStaff(dto, req.user.clientId, req.user);
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateChangeRequestDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.crs.update(id, dto, req.user.clientId, req.user);
  }

  // Provider sends the CR to its linked company's admin for approval.
  @Post(':id/send-approval')
  async sendForApproval(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.crs.sendForApproval(id, req.user.clientId, req.user);
  }

  // Move a CR to the next stage (sequential; no skipping).
  @Post(':id/advance-stage')
  async advanceStage(@Param('id') id: string, @Body() dto: AdvanceStageDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.crs.advanceStage(id, dto.targetStage, req.user.clientId, req.user);
  }

  // CAB (Change Approval Board) sign-off decision.

  // ---- Commercial flow ----
  // Submission: an Admin decides Commercial / Free and names the FSD approval agent.
  @Post(':id/review')
  review(@Param('id') id: string, @Body() dto: ReviewCrDto, @Request() req: AuthedRequest) {
    return this.flow.review(id, dto, req.user.clientId, req.user);
  }

  // Commercial (a Free change: Planning): an Admin picks the functional agent,
  // which moves the change to Implementation.
  @Post(':id/functional-agent')
  @Roles('Admin')
  assignFunctionalAgent(@Param('id') id: string, @Body() dto: AssignFunctionalAgentDto, @Request() req: AuthedRequest) {
    return this.flow.assignFunctionalAgent(id, dto.userId, req.user.clientId, req.user);
  }

  // ---- UAT (run by the customer; the provider remarks, assigns and logs time) ----
  @Get(':id/uat')
  async uatView(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.view(id);
  }

  // Scenarios are written by the Admin / functional agent at Implementation (client request).
  @Post(':id/uat/scenarios')
  async uatAddScenario(@Param('id') id: string, @Body() dto: ProviderUatScenarioDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.addScenarioAsProvider(id, dto, req.user.clientId, req.user);
  }

  @Delete(':id/uat/scenarios/:scenarioId')
  async uatDeleteScenario(@Param('id') id: string, @Param('scenarioId') sid: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.removeScenarioAsProvider(id, sid, req.user.clientId, req.user);
  }

  @Patch(':id/uat/scenarios/:scenarioId')
  async uatScenario(@Param('id') id: string, @Param('scenarioId') sid: string, @Body() dto: ProviderUatScenarioDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.updateScenarioAsProvider(id, sid, dto, req.user.clientId, req.user);
  }

  @Patch(':id/uat/defects/:defectId')
  async uatDefect(@Param('id') id: string, @Param('defectId') did: string, @Body() dto: ProviderUatDefectDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.updateDefectAsProvider(id, did, dto, req.user.clientId, req.user);
  }

  @Post(':id/uat/defects/:defectId/time')
  async uatTime(@Param('id') id: string, @Param('defectId') did: string, @Body() dto: UatTimeDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.uat.logTime(id, did, dto, req.user.clientId, req.user);
  }

  // Acknowledging the customer's review closes the change — Admin or functional agent.
  @Post(':id/review/acknowledge')
  async acknowledgeReview(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    await this.crs.assertHandler(id, req.user.clientId, req.user);
    return this.flow.acknowledgeReview(id, req.user.clientId, req.user);
  }

  // FSD audit grid — Admin and the functional agent only.
  // An approval's audit grid (?kind=CHARGE|FSD|QUOTE). The FSD's is the
  // functional agent's and the Admins'; the charge and the amount are money,
  // so the Admins' alone.
  @Get(':id/approval-history')
  async approvalHistory(@Param('id') id: string, @Query('kind') kind: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    if (!APPROVAL_KINDS.includes(kind as ApprovalKind)) throw new BadRequestException('Unknown approval');
    // The FSD is read by everyone on the CR (its Documents tab shows the last
    // one sent — client request); the charge and the amount are the Admins'.
    if (kind !== 'FSD') this.crs.assertAdmin(req.user, 'see the commercial approvals');
    return this.flow.approvalHistory(id, kind as ApprovalKind);
  }

  @Get(':id/approvals')
  async approvals(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.listApprovals(id, req.user);
  }

  // One send = the FSD file + an optional comment, multipart (client request):
  // the file goes straight onto the approval row, never into the attachments.
  @Post(':id/fsd/send')
  @UseInterceptors(FileInterceptor('file', CR_UPLOAD))
  async sendFsd(@Param('id') id: string, @Body() dto: SendFsdDto, @UploadedFile() file: Express.Multer.File | undefined, @Request() req: AuthedRequest) {
    try {
      await this.crs.assertVisible(id, req.user.clientId, req.user);
      return await this.flow.sendFsd(id, dto, file, req.user.clientId, req.user);
    } catch (e) {
      if (file) await unlink(file.path).catch(() => undefined); // refused: keep no orphan on disk
      throw e;
    }
  }

  @Post(':id/quote/send')
  sendQuote(@Param('id') id: string, @Body() dto: SendQuoteDto, @Request() req: AuthedRequest) {
    return this.flow.sendQuote(id, dto, req.user.clientId, req.user);
  }

  // Chat shared with the customer.
  // The chat is open to everyone on the provider's side who can see the CR
  // (client request): Admins, both agents, task and defect assignees.
  @Get(':id/messages')
  async messages(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.listMessages(id);
  }

  @Post(':id/messages')
  @UseInterceptors(FilesInterceptor('attachments', 5, CR_UPLOAD))
  async postMessage(
    @Param('id') id: string, @Body('body') body: string,
    @UploadedFiles() files: Express.Multer.File[], @Request() req: AuthedRequest,
  ) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.postMessage(id, req.user.clientId, body, files, req.user, false);
  }

  // Implementation tasks.
  @Get(':id/tasks')
  async tasks(@Param('id') id: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.listTasks(id);
  }

  @Post(':id/tasks')
  async createTask(@Param('id') id: string, @Body() dto: CreateCrTaskDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.createTask(id, dto, req.user.clientId, req.user);
  }

  @Patch(':id/tasks/:taskId')
  async updateTask(@Param('id') id: string, @Param('taskId') taskId: string, @Body() dto: UpdateCrTaskDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.updateTask(id, taskId, dto, req.user.clientId, req.user);
  }

  @Post(':id/tasks/:taskId/move')
  async moveTask(@Param('id') id: string, @Param('taskId') taskId: string, @Body() dto: MoveCrTaskDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.moveTask(id, taskId, dto.direction, req.user.clientId, req.user);
  }

  /** Hours on a task while it is worked (client request — like a UAT defect). */
  @Post(':id/tasks/:taskId/time')
  async logTaskTime(@Param('id') id: string, @Param('taskId') taskId: string, @Body() dto: UatTimeDto, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.logTaskTime(id, taskId, dto, req.user.clientId, req.user);
  }

  @Delete(':id/tasks/:taskId')
  async removeTask(@Param('id') id: string, @Param('taskId') taskId: string, @Request() req: AuthedRequest) {
    await this.crs.assertVisible(id, req.user.clientId, req.user);
    return this.flow.removeTask(id, taskId, req.user.clientId, req.user);
  }
}
