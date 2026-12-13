"use client";

import { ChatPage } from "@/components/agent-chat";
import { ProjectFrame } from "./project-frame";

export function ProjectChat() {
  return <ProjectFrame fill>{({ project }) => <ChatPage projectParam={project.id} />}</ProjectFrame>;
}
