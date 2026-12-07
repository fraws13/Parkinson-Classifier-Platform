import { operationalPatients } from './patientScope.js';

const DEFAULT_POLICY = { id: 'default', minFeedbackCount: 10, errorRateThreshold: 0.6 };

export function createRetrainingService(db, inference) {
  async function getPolicy(tx = db) {
    const existing = await tx.retrainingPolicy.findUnique({ where: { id: 'default' } });
    if (existing) return existing;
    return tx.retrainingPolicy.create({ data: DEFAULT_POLICY });
  }

  async function computeFeedbackWindow(tx = db) {
    const lastCompleted = await tx.retrainingJob.findFirst({
      where: { status: { in: ['SUCCEEDED', 'REJECTED'] } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    const since = lastCompleted?.createdAt || null;
    const baseWhere = {
      patient: operationalPatients,
      feedbackAt: since ? { gt: since } : { not: null },
    };
    const [feedbackCount, correctedCount, newSamplesCount] = await Promise.all([
      tx.assessment.count({ where: baseWhere }),
      tx.assessment.count({ where: { ...baseWhere, feedbackKind: 'CORRECTED' } }),
      tx.assessment.count({
        where: {
          ...baseWhere,
          source: 'MANUAL',
          clinicalLabel: { in: ['H', 'PD'] },
        },
      }),
    ]);
    const errorRate = feedbackCount > 0 ? correctedCount / feedbackCount : 0;
    return { since, feedbackCount, correctedCount, newSamplesCount, errorRate };
  }

  async function evaluateAndTrigger(actorId, tx = db) {
    const activeJob = await tx.retrainingJob.findFirst({
      where: { status: { in: ['PENDING', 'RUNNING'] } },
      select: { id: true },
    });
    if (activeJob) return null;

    const policy = await getPolicy(tx);
    const window = await computeFeedbackWindow(tx);
    if (window.feedbackCount < policy.minFeedbackCount) return null;
    if (window.errorRate < policy.errorRateThreshold) return null;

    const job = await tx.retrainingJob.create({
      data: {
        status: 'PENDING',
        triggerReason: 'VALIDATED_ERROR_RATE_BREACHED',
        feedbackCount: window.feedbackCount,
        errorRate: window.errorRate,
      },
    });
    await tx.auditLog.create({
      data: {
        actorId,
        action: 'RETRAINING_TRIGGERED',
        targetId: job.id,
      },
    });
    return job;
  }

  return {
    getPolicy,
    evaluateAndTrigger,
    async updatePolicy(body, actorId) {
      return db.$transaction(async tx => {
        const policy = await tx.retrainingPolicy.upsert({
          where: { id: 'default' },
          create: { id: 'default', minFeedbackCount: body.minFeedbackCount, errorRateThreshold: body.errorRateThreshold },
          update: { minFeedbackCount: body.minFeedbackCount, errorRateThreshold: body.errorRateThreshold },
        });
        await tx.auditLog.create({
          data: {
            actorId,
            action: 'RETRAINING_POLICY_UPDATED',
            targetId: policy.id,
          },
        });
        const triggeredJob = await evaluateAndTrigger(actorId, tx);
        return { policy, triggeredJob };
      });
    },
    async triggerManual(actorId) {
      return db.$transaction(async tx => {
        const activeJob = await tx.retrainingJob.findFirst({
          where: { status: { in: ['PENDING', 'RUNNING'] } },
          select: { id: true },
        });
        if (activeJob) {
          return { status: 409, error: 'Un job di retraining è già in coda o in esecuzione.' };
        }
        const window = await computeFeedbackWindow(tx);
        if (window.newSamplesCount < 1) {
          return {
            status: 409,
            error: 'Serve almeno un nuovo test validato (su un nuovo paziente o su un paziente già registrato) per avviare un nuovo retraining.',
          };
        }
        const job = await tx.retrainingJob.create({
          data: {
            status: 'PENDING',
            triggerReason: 'ADMIN_MANUAL_TRIGGER',
            feedbackCount: window.feedbackCount,
            errorRate: window.errorRate,
          },
        });
        await tx.auditLog.create({
          data: {
            actorId,
            action: 'RETRAINING_TRIGGERED_MANUAL',
            targetId: job.id,
          },
        });
        return { status: 202, job };
      });
    },
    async getGovernanceStatus() {
      const [policy, window, jobs, activeModel] = await Promise.all([
        getPolicy(),
        computeFeedbackWindow(),
        db.retrainingJob.findMany({ orderBy: { createdAt: 'desc' }, take: 10 }),
        inference?.status ? inference.status() : Promise.resolve(null),
      ]);
      const hasActiveJob = jobs.some(job => job.status === 'PENDING' || job.status === 'RUNNING');
      return {
        policy,
        window,
        activeModel,
        hasActiveJob,
        jobs,
      };
    },
  };
}
