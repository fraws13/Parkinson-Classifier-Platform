/**
 * Demo helper: inserisce pazienti MANUAL validati (feature dal hold-out TEST)
 * e opzionalmente rilassa il Promotion Gate + accoda un job di retraining.
 *
 * Perché 10 pazienti “nuovi” spesso non bastano
 * ---------------------------------------------
 * Champion e Challenger sono valutati sulla *stessa* CV. Con dati dalla stessa
 * distribuzione PaHaW, F1 resta tipicamente ≈ uguale → gate default (+1% F1)
 * rifiuta (REJECTED). Non esiste un numero magico di pazienti che “garantisce”
 * +1% F1. Per una demo in cui il Challenger sostituisce il modello serve
 * `--force-promote` (RETRAIN_MIN_F1_DELTA=-1 via override Compose).
 *
 * Uso (dalla root del repo, stack Compose già up):
 *   node scripts/demo_retraining_promote.js
 *   node scripts/demo_retraining_promote.js --count 30 --force-promote --trigger
 *   node scripts/demo_retraining_promote.js --cleanup
 */

import { config as loadEnv } from 'dotenv';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createDb } from '../apps/api/src/db/prisma.js';
import { encryptJson, encryptString } from '../apps/api/src/security/fieldCrypto.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
loadEnv({ path: resolve(root, 'deploy/.env'), quiet: true });
loadEnv({ path: resolve(root, 'apps/api/.env'), override: true, quiet: true });

const CODE_PREFIX = 'DEMO-RT-';

function parseArgs(argv) {
  const args = {
    count: 15,
    forcePromote: false,
    trigger: false,
    cleanup: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--force-promote') args.forcePromote = true;
    else if (a === '--trigger') args.trigger = true;
    else if (a === '--cleanup') args.cleanup = true;
    else if (a === '--count') {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error('--count deve essere un intero ≥ 1');
      args.count = n;
    } else {
      throw new Error(`Argomento sconosciuto: ${a}`);
    }
  }
  return args;
}

function usage() {
  console.log(`Demo retraining promote

  node scripts/demo_retraining_promote.js [--count N] [--force-promote] [--trigger]
  node scripts/demo_retraining_promote.js --cleanup

  --count N          Pazienti MANUAL da creare (default 15 = tutti i subject TEST)
  --force-promote    Ricrea retraining-worker con RETRAIN_MIN_F1_DELTA=-1 (promozione demo)
  --trigger          Crea un RetrainingJob PENDING (dopo i seed)
  --cleanup          Elimina solo i pazienti ${CODE_PREFIX}* creati da questo script
`);
}

function loadHoldoutRows() {
  const rows = JSON.parse(readFileSync(resolve(root, 'contracts/patients_seed.json'), 'utf8'));
  const split = JSON.parse(readFileSync(resolve(root, 'contracts/dataset_split.json'), 'utf8'));
  const testIds = new Set(split.test_subject_ids);
  const holdout = rows.filter(r => testIds.has(r.subject_id));
  if (holdout.length === 0) throw new Error('Nessun subject TEST in patients_seed.json');
  return holdout;
}

function jitterFeatures(features, salt) {
  const out = {};
  for (const [k, v] of Object.entries(features)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      out[k] = v;
      continue;
    }
    // Perturbazione piccola: crea “nuovi” campioni senza uscire dalla distribuzione.
    const scale = Math.abs(v) > 1e-6 ? v : 1;
    out[k] = v + scale * 0.002 * Math.sin(salt * 17.13 + k.length);
  }
  return out;
}

function compose(args, extraFiles = []) {
  const cmdArgs = [
    'compose',
    '-f',
    'deploy/docker-compose.yml',
    ...extraFiles.flatMap(f => ['-f', f]),
    '--env-file',
    'deploy/.env',
    ...args,
  ];
  const res = spawnSync('docker', cmdArgs, { cwd: root, stdio: 'inherit', shell: true });
  if (res.status !== 0) {
    throw new Error(`docker ${cmdArgs.join(' ')} fallito (exit ${res.status})`);
  }
}

async function cleanup(db) {
  const patients = await db.patient.findMany({
    where: { code: { startsWith: CODE_PREFIX } },
    select: { id: true, code: true },
  });
  if (patients.length === 0) {
    console.log('Nessun paziente DEMO-RT-* da eliminare.');
    return;
  }
  await db.patient.deleteMany({ where: { id: { in: patients.map(p => p.id) } } });
  console.log(`Eliminati ${patients.length} pazienti ${CODE_PREFIX}* (assessment in cascade).`);
}

async function seedManual(db, count) {
  const schema = JSON.parse(readFileSync(resolve(root, 'contracts/feature_schema.json'), 'utf8'));
  const holdout = loadHoldoutRows();
  const doctor = await db.user.findFirst({
    where: { role: 'DOCTOR' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!doctor) throw new Error('Nessun medico in DB: esegui prima seed + demo:configure.');

  const created = [];
  for (let i = 0; i < count; i += 1) {
    const base = holdout[i % holdout.length];
    const round = Math.floor(i / holdout.length);
    const features = round === 0 ? base.features : jitterFeatures(base.features, i + 1);
    const label = base.disease; // 'H' | 'PD'
    const code = `${CODE_PREFIX}${String(i + 1).padStart(3, '0')}`;

    const existing = await db.patient.findUnique({ where: { code } });
    if (existing) {
      console.log(`Skip ${code} (già presente)`);
      continue;
    }

    // Predizione “sbagliata” su metà dei casi → CORRECTED (utile anche per error-rate demo).
    const correct = i % 2 === 0;
    const predictedLabel = correct ? label : label === 'PD' ? 'H' : 'PD';
    const prediction = predictedLabel === 'PD' ? 1 : 0;

    const patient = await db.patient.create({
      data: {
        code,
        name: encryptString(`Demo Retrain ${i + 1} (subj ${base.subject_id})`),
        doctorId: doctor.id,
        datasetSplit: null,
        assessments: {
          create: {
            features: encryptJson(features),
            schemaVersion: schema.version,
            source: 'MANUAL',
            referenceLabel: label,
            prediction,
            predictedLabel,
            modelVersion: 'demo-script',
            predictedAt: new Date(),
            feedbackKind: correct ? 'CONFIRMED' : 'CORRECTED',
            clinicalLabel: label,
            feedbackNote: correct ? null : encryptString('Correzione clinica demo retraining.'),
            feedbackAt: new Date(),
          },
        },
      },
    });
    created.push({ code: patient.code, label, feedback: correct ? 'CONFIRMED' : 'CORRECTED' });
  }

  console.log(`Creati ${created.length} pazienti MANUAL validati (medico ${doctor.email}).`);
  console.log('Esempi:', created.slice(0, 5));
  return created.length;
}

async function triggerJob(db) {
  const active = await db.retrainingJob.findFirst({
    where: { status: { in: ['PENDING', 'RUNNING'] } },
  });
  if (active) {
    console.log(`Job già attivo: ${active.id} (${active.status}) — nessun nuovo trigger.`);
    return active;
  }

  const admin = await db.user.findFirst({
    where: { role: 'ADMIN' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!admin) throw new Error('Nessun admin in DB.');

  const job = await db.retrainingJob.create({
    data: {
      status: 'PENDING',
      triggerReason: 'ADMIN_MANUAL_TRIGGER',
      feedbackCount: 0,
      errorRate: 0,
    },
  });
  await db.auditLog.create({
    data: {
      actorId: admin.id,
      action: 'RETRAINING_TRIGGERED_MANUAL',
      targetId: job.id,
    },
  });
  console.log(`Job PENDING creato: ${job.id} (il worker lo raccoglie in ~${process.env.RETRAIN_POLL_SECONDS || 5}s).`);
  return job;
}

function applyForcePromote() {
  console.log('Applico override promote-demo (RETRAIN_MIN_F1_DELTA=-1) e ricreo il worker…');
  compose(['up', '-d', '--no-deps', 'retraining-worker'], ['deploy/docker-compose.promote-demo.yml']);
  console.log('Per ripristinare il gate +1% F1:');
  console.log('  docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --no-deps retraining-worker');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  if (!process.env.FIELD_ENCRYPTION_KEY) {
    throw new Error('FIELD_ENCRYPTION_KEY assente (deploy/.env o apps/api/.env).');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL assente (deploy/.env).');
  }

  const db = createDb();
  try {
    if (args.cleanup) {
      await cleanup(db);
      return;
    }

    console.log(`Seed fino a ${args.count} pazienti MANUAL da feature hold-out TEST…`);
    const n = await seedManual(db, args.count);
    if (n < 1 && !args.forcePromote && !args.trigger) {
      console.log('Niente di nuovo inserito (codici già presenti). Usa --cleanup poi ritenta, o alza --count.');
    }

    if (args.forcePromote) applyForcePromote();
    else {
      console.log(
        'Gate invariato (+1% F1). Con soli hold-out è tipico REJECTED: non c’è un N che garantisca +1% F1. Per promozione demo: --force-promote.',
      );
    }

    if (args.trigger) await triggerJob(db);
    else {
      console.log('Poi in UI Admin → Start retraining, oppure riesegui con --trigger.');
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
