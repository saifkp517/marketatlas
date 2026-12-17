import { Module } from '@nestjs/common';
import { AgentChatService } from './agent-chat.service';
import { ChatController } from './chat.controller';
import { GuestChatController } from './guest-chat.controller';
import { McpController } from './mcp.controller';

/** The chat over the headline corpus, and the MCP endpoint for users' own agents. */
@Module({
  controllers: [ChatController, GuestChatController, McpController],
  providers: [AgentChatService],
})
export class AgentModule {}
