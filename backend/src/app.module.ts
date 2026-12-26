import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { RolesModule } from './roles/roles.module';
import { FormsModule } from './forms/forms.module';
import { PermissionsModule } from './permissions/permissions.module';
import { ClientsModule } from './clients/clients.module';
import { SmtpModule } from './smtp/smtp.module';
import { NotificationRulesModule } from './notification-rules/notification-rules.module';
import { EmailTemplatesModule } from './email-templates/email-templates.module';
import { MyClientModule } from './my-client/my-client.module';
import { TemplatesModule } from './templates/templates.module';
import { PicklistsModule } from './picklists/picklists.module';
import { OptionListsModule } from './option-lists/option-lists.module';
import { SlaModule } from './sla/sla.module';
import { TicketsModule } from './tickets/tickets.module';
import { SearchModule } from './search/search.module';
import { TasksModule } from './tasks/tasks.module';
import { CommentsModule } from './comments/comments.module';
import { ApprovalsModule } from './approvals/approvals.module';
import { MessagingModule } from './messaging/messaging.module';
import { CustomerCompaniesModule } from './customer-companies/customer-companies.module';
import { KbModule } from './kb/kb.module';
import { ProjectsModule } from './projects/projects.module';
import { ResourcesModule } from './resources/resources.module';
import { TimesheetModule } from './timesheet/timesheet.module';
import { ClientVisitsModule } from './client-visits/client-visits.module';
import { AttendanceModule } from './attendance/attendance.module';
import { TravelModule } from './travel/travel.module';
import { LeaveModule } from './leave/leave.module';
import { UtilizationModule } from './utilization/utilization.module';
import { ResourcePlannerModule } from './resource-planner/resource-planner.module';
import { BugReportsModule } from './bug-reports/bug-reports.module';
import { SspTicketsModule } from './ssp-tickets/ssp-tickets.module';
import { TransportsModule } from './transports/transports.module';
import { RegistersModule } from './project-registers/registers.module';
import { ProjectAttachmentsModule } from './project-attachments/project-attachments.module';
import { ChangeRequestsModule } from './change-requests/change-requests.module';
import { CustomerTeamModule } from './customer-team/customer-team.module';
import { ProjectTemplatesModule } from './project-templates/project-templates.module';
import { ProductsModule } from './products/products.module';
import { NotificationsModule } from './notifications/notifications.module';
import { AssetsModule } from './assets/assets.module';
import { CommunicationsModule } from './communications/communications.module';
import { GalleryModule } from './gallery/gallery.module';
import { TeamModule } from './team/team.module';
import { MaintenanceModule } from './maintenance/maintenance.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    AuthModule,
    UsersModule,
    RolesModule,
    FormsModule,
    PermissionsModule,
    ClientsModule,
    SmtpModule,
    NotificationRulesModule,
    EmailTemplatesModule,
    MyClientModule,
    TemplatesModule,
    PicklistsModule,
    OptionListsModule,
    SlaModule,
    TicketsModule,
    SearchModule,
    TasksModule,
    CommentsModule,
    ApprovalsModule,
    MessagingModule,
    CustomerCompaniesModule,
    KbModule,
    ProjectsModule,
    ResourcesModule,
    TimesheetModule,
    ClientVisitsModule,
    AttendanceModule,
    TravelModule,
    LeaveModule,
    UtilizationModule,
    ResourcePlannerModule,
    BugReportsModule,
    SspTicketsModule,
    TransportsModule,
    RegistersModule,
    ProjectAttachmentsModule,
    ChangeRequestsModule,
    CustomerTeamModule,
    ProjectTemplatesModule,
    ProductsModule,
    NotificationsModule,
    AssetsModule,
    CommunicationsModule,
    GalleryModule,
    TeamModule,
    MaintenanceModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
