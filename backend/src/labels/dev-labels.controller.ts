import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { pool } from '../db/client';
import { labelsInfo, runLabel } from './run';

/**
 * Dev-only door to the label registry for langgraph-lab: no auth, registered only when
 * NODE_ENV=dev (see projects.module.ts). Production calls runLabel in-process.
 */
@Controller('api/dev/labels')
export class DevLabelsController {
  /** The LLM's Options block, generated from the registry, and the project's now (?projectId=). */
  @Get()
  options(@Query('projectId') projectId?: string) {
    return labelsInfo(pool, projectId);
  }

  @Post(':label')
  run(@Param('label') label: string, @Body() body: { projectId?: string; params?: Record<string, unknown> }) {
    if (!body?.projectId) throw new BadRequestException({ message: 'projectId is required.' });
    return runLabel(pool, body.projectId, label, body.params ?? {});
  }
}
