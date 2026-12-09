SELECT json_build_object(
  'standby', pg_is_in_recovery(),
  'receiver', (SELECT status FROM pg_stat_wal_receiver),
  'read_only', current_setting('transaction_read_only') = 'on',
  'bootstrap', session_user,
  'replication_roles', (SELECT coalesce(json_agg(rolname ORDER BY rolname), '[]'::json)
                         FROM pg_roles WHERE rolreplication AND NOT rolsuper),
  'patients', (SELECT coalesce(json_agg(json_build_object('id', id, 'name', name) ORDER BY id), '[]'::json)
                FROM "Patient"),
  'assessments', (SELECT coalesce(json_agg(json_build_object(
                    'id', id, 'patient', "patientId", 'features', features,
                    'feedback_kind', "feedbackKind", 'note', "feedbackNote") ORDER BY id), '[]'::json)
                  FROM "Assessment"),
  'state_sha256', encode(sha256(convert_to(json_build_array(
    (SELECT json_agg(p ORDER BY id) FROM "Patient" p),
    (SELECT json_agg(a ORDER BY id) FROM "Assessment" a),
    (SELECT json_agg(j ORDER BY id) FROM "RetrainingJob" j)
  )::text, 'UTF8')), 'hex'),
  'jobs', (SELECT coalesce(json_agg(json_build_object(
               'status', status, 'reason', "triggerReason", 'started', "startedAt" IS NOT NULL,
               'finished', "finishedAt" IS NOT NULL, 'produced', "newModelVersion" IS NOT NULL
             ) ORDER BY "createdAt"), '[]'::json) FROM "RetrainingJob"),
  'audit', (SELECT coalesce(json_agg(json_build_object(
               'id', a.id, 'actor', a."actorId", 'action', a.action, 'target', a."targetId",
               'time', a."createdAt" IS NOT NULL,
               'outcomes', json_build_array(to_jsonb(a)->>'outcome',
                                            to_jsonb(a)#>>'{metadata,outcome}',
                                            to_jsonb(a)#>>'{details,outcome}')
             ) ORDER BY a."createdAt"), '[]'::json) FROM "AuditLog" a)
);
