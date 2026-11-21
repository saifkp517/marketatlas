import { defineRelations } from 'drizzle-orm';
import * as authSchema from './auth-schema';
import * as appSchema from './schema';

// Drizzle v1 relations for the query API (db.query.*), auth + app tables in one place.
// Kept out of auth-schema.ts so that file stays tables-only.
export const relations = defineRelations(
  { ...authSchema, ...appSchema },
  (r) => ({
    // ---------- Better Auth ----------
    user: {
      sessions: r.many.session(),
      accounts: r.many.account(),
      members: r.many.member(),
      invitations: r.many.invitation(),
    },
    session: {
      user: r.one.user({ from: r.session.userId, to: r.user.id }),
    },
    account: {
      user: r.one.user({ from: r.account.userId, to: r.user.id }),
    },
    organization: {
      members: r.many.member(),
      invitations: r.many.invitation(),
      projects: r.many.project(),
      channels: r.many.alertChannel(),
    },
    member: {
      organization: r.one.organization({
        from: r.member.organizationId,
        to: r.organization.id,
      }),
      user: r.one.user({ from: r.member.userId, to: r.user.id }),
    },
    invitation: {
      organization: r.one.organization({
        from: r.invitation.organizationId,
        to: r.organization.id,
      }),
      inviter: r.one.user({ from: r.invitation.inviterId, to: r.user.id }),
    },

    // ---------- App ----------
    project: {
      organization: r.one.organization({
        from: r.project.organizationId,
        to: r.organization.id,
      }),
      creator: r.one.user({ from: r.project.createdBy, to: r.user.id }),
      configs: r.many.projectConfig(),
      reports: r.many.report(),
      rules: r.many.alertRule(),
      spikes: r.many.spike(),
    },
    projectConfig: {
      project: r.one.project({
        from: r.projectConfig.projectId,
        to: r.project.id,
      }),
      creator: r.one.user({ from: r.projectConfig.createdBy, to: r.user.id }),
      reports: r.many.report(),
    },
    report: {
      project: r.one.project({ from: r.report.projectId, to: r.project.id }),
      config: r.one.projectConfig({
        from: r.report.configId,
        to: r.projectConfig.id,
      }),
      requester: r.one.user({ from: r.report.requestedBy, to: r.user.id }),
      shareLinks: r.many.shareLink(),
    },
    shareLink: {
      report: r.one.report({ from: r.shareLink.reportId, to: r.report.id }),
      creator: r.one.user({ from: r.shareLink.createdBy, to: r.user.id }),
    },
    alertChannel: {
      organization: r.one.organization({
        from: r.alertChannel.organizationId,
        to: r.organization.id,
      }),
      rules: r.many.ruleChannel(),
      deliveries: r.many.alertDelivery(),
    },
    alertRule: {
      project: r.one.project({ from: r.alertRule.projectId, to: r.project.id }),
      channels: r.many.ruleChannel(),
      spikes: r.many.spike(),
    },
    ruleChannel: {
      rule: r.one.alertRule({ from: r.ruleChannel.ruleId, to: r.alertRule.id }),
      channel: r.one.alertChannel({
        from: r.ruleChannel.channelId,
        to: r.alertChannel.id,
      }),
    },
    spike: {
      project: r.one.project({ from: r.spike.projectId, to: r.project.id }),
      rule: r.one.alertRule({ from: r.spike.ruleId, to: r.alertRule.id }),
      deliveries: r.many.alertDelivery(),
    },
    alertDelivery: {
      spike: r.one.spike({ from: r.alertDelivery.spikeId, to: r.spike.id }),
      channel: r.one.alertChannel({
        from: r.alertDelivery.channelId,
        to: r.alertChannel.id,
      }),
    },
  }),
);
