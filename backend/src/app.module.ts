import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PipelineModule } from './pipeline/pipeline.module';
import { ProjectsModule } from './projects/projects.module';
import { InvitesModule } from './invites/invites.module';
import { RealtimeModule } from './realtime/realtime.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { WorkspacesModule } from './workspaces/workspaces.module';

@Module({
  imports: [
    PipelineModule,
    ProjectsModule,
    InvitesModule,
    WorkspacesModule,
    RealtimeModule,
    WaitlistModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
