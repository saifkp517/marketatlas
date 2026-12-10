import { Module } from '@nestjs/common';
import { BurstsService } from './bursts/bursts.service';
import { FetchService } from './fetch/fetch.service';
import { StoriesService } from './stories/stories.service';
import { IncidentsService } from './incidents/incidents.service';
import { SupplyAlertsService } from '../supply-chain/alerts/alerts.service';

/** The core data flow: fetch GDELT -> classify per project -> store -> embed + attach to stories -> burst detection + alerts (supply chains: graph alerts too). */
@Module({
  providers: [
    FetchService,
    StoriesService,
    BurstsService,
    IncidentsService,
    SupplyAlertsService,
  ],
  exports: [FetchService, StoriesService, BurstsService, IncidentsService],
})
export class PipelineModule {}
