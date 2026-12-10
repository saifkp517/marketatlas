import { Module } from '@nestjs/common';
import { AgentChatService } from '../agent/agent-chat.service';
import { DevLabelsController } from '../labels/dev-labels.controller';
import { AnalyticsController } from './analytics.controller';
import { PipelineModule } from '../pipeline/pipeline.module';
import { ChatController, WorkspaceChatController } from './chat.controller';
import { IntelController } from './intel.controller';
import { McpController, WorkspaceMcpController } from './mcp.controller';
import { WatchModule } from '../watch/watch.module';
import { ObservatoryController } from './observatory.controller';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { ProjectSharesController, SharesController } from './shares.controller';
import { ChainsController } from '../supply-chain/chains.controller';

@Module({
  imports: [PipelineModule, WatchModule],
  controllers: [
    ProjectsController,
    IntelController,
    AnalyticsController,
    ObservatoryController,
    ChatController,
    WorkspaceChatController,
    McpController,
    WorkspaceMcpController,
    ProjectSharesController,
    SharesController,
    ChainsController,
    // research label registry over HTTP: dev only (NODE_ENV=dev), no auth
    ...(process.env.NODE_ENV === 'dev' ? [DevLabelsController] : []),
  ],
  providers: [ProjectsService, AgentChatService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
