import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { GeoModule } from './geo/geo.module';
import { PipelineModule } from './pipeline/pipeline.module';
import { ProjectsModule } from './projects/projects.module';
import { SetupModule } from './setup/setup.module';
import { InvitesModule } from './invites/invites.module';
import { RealtimeModule } from './realtime/realtime.module';
import { WaitlistModule } from './waitlist/waitlist.module';
import { WorkspacesModule } from './workspaces/workspaces.module';
import { StorageModule } from './storage/storage.module';

@Module({
  imports: [
    PipelineModule,
    GeoModule,
    ProjectsModule,
    SetupModule,
    InvitesModule,
    WorkspacesModule,
    RealtimeModule,
    WaitlistModule,
    StorageModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
