import { Module } from '@nestjs/common';
import { PipelineModule } from '../pipeline/pipeline.module';
import { IntelController } from './intel.controller';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';

@Module({
  imports: [PipelineModule],
  controllers: [ProjectsController, IntelController],
  providers: [ProjectsService],
  exports: [ProjectsService],
})
export class ProjectsModule {}
