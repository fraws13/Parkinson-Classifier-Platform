"""Compare synthetic HTTP fixtures with independently observed database state."""

import base64
import binascii
import json
import re
import time


NOTE = 'Synthetic Integration Feedback Note'
NAME = 'Synthetic Integration Fixture'
PSQL = ('sh', '-ec', 'exec psql -X -qtA -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"')
KNOWN_OUTCOMES = {
    'LOGIN_OK': 'success', 'LOGIN_TOTP_OK': 'success', 'LOGIN_TOTP_REQUIRED': 'pending',
    'LOGIN_TOTP_FAILED': 'denied', 'LOGIN_FAILED': 'denied', 'AUTHENTICATION_FAILED': 'denied',
    'PREDICTION_DENIED': 'denied', 'PATIENT_ACCESS_DENIED': 'denied',
    'ASSESSMENT_CREATED': 'success', 'DOCTOR_DEACTIVATED': 'success', 'DOCTOR_DELETED': 'success',
    'DOCTOR_REGISTERED': 'success', 'PATIENT_CREATED': 'success', 'PATIENT_DELETED': 'success',
    'PATIENT_TRANSFERRED': 'success', 'PREDICTION_CREATED': 'success', 'PREDICTION_CORRECTED': 'success',
    'PREDICTION_CONFIRMED': 'success', 'RETRAINING_POLICY_UPDATED': 'success',
    'RETRAINING_TRIGGERED_MANUAL': 'queued', 'RETRAINING_TRIGGERED': 'queued',
    'TOTP_DISABLED': 'success', 'TOTP_ENABLED': 'success', 'TOTP_SETUP_STARTED': 'pending',
}
OUTCOMES = {
    'denied': 'denied', 'failure': 'denied', 'failed': 'denied', 'rejected': 'denied', 'forbidden': 'denied',
    'success': 'success', 'ok': 'success', 'allowed': 'success', 'accepted': 'success', 'completed': 'success',
    'pending': 'pending', 'queued': 'queued', 'required': 'pending',
}
LOGIN_EVENTS = {'LOGIN_FAILED', 'AUTHENTICATION_FAILED', 'LOGIN', 'AUTHENTICATION'}
PREDICTION_EVENTS = {'PREDICTION_DENIED', 'PREDICTION', 'PREDICTION_REQUESTED'}


def envelope(value):
    if not isinstance(value, str):
        return False
    fields = value.split('.')
    if len(fields) != 4 or fields[0] != 'v1':
        return False
    sizes = []
    for field in fields[1:]:
        if not re.fullmatch(r'[A-Za-z0-9_-]+', field):
            return False
        try:
            data = base64.b64decode(field + '=' * (-len(field) % 4), altchars=b'-_', validate=True)
        except binascii.Error:
            return False
        if base64.urlsafe_b64encode(data).decode().rstrip('=') != field:
            return False
        sizes.append(len(data))
    return sizes[:2] == [12, 16] and sizes[2] > 0


def status(ok):
    return 'PASS' if ok else 'FAIL'


def audit_outcome(row):
    implied = KNOWN_OUTCOMES.get(row['action'])
    explicit = [OUTCOMES.get(value.strip().lower()) for value in row['outcomes'] if value is not None]
    normalized = set(explicit)
    if not explicit:
        return implied, False
    coherent = len(normalized) == 1 and None not in normalized and (implied is None or implied in normalized)
    return (explicit[0], False) if coherent else (None, True)


def has_denial_event(rows, new_ids, actor, targets, names):
    return any(row['id'] in new_ids and row['actor'] == actor and row['target'] in targets and row['time']
               and row['action'] in names and audit_outcome(row) == ('denied', False) for row in rows)


def audit_checks(primary, response, add):
    rows = primary['audit']
    fixtures, operations, deltas = response['fixtures'], response['operations'], response['audit_deltas']
    actions = {}
    for row in rows:
        action = row['action']
        if action in KNOWN_OUTCOMES or action in LOGIN_EVENTS or action in PREDICTION_EVENTS:
            actions[action] = actions.get(action, 0) + 1
    positive = {'PREDICTION_CORRECTED', 'PREDICTION_CREATED', 'PATIENT_TRANSFERRED', 'LOGIN_TOTP_OK', 'LOGIN_TOTP_FAILED'}
    add('D-04', 'security', status(positive <= actions.keys()),
        {'observed_actions': actions, 'unrecognized_actions': len(rows) - sum(actions.values())})

    def denied_event(test_id, operation, status_codes, actor, targets, names):
        if operations.get(operation) not in status_codes or not actor or not targets:
            add(test_id, 'security', 'BLOCKED', {'reason': 'Expected HTTP denial or fixture unavailable'})
            return
        if operation not in deltas:
            add(test_id, 'security', 'BLOCKED', {'reason': 'Request audit snapshots unavailable'})
            return
        new_ids = set(deltas[operation])
        matches = has_denial_event(rows, new_ids, actor, targets, names)
        add(test_id, 'security', status(matches), {'new_events': len(new_ids), 'correlated_denial': matches})

    denied_event('D-05.LOGIN', 'invalid_password_login', {401}, fixtures.get('admin'),
                 {fixtures['admin']} if 'admin' in fixtures else set(), LOGIN_EVENTS)
    denied_event('D-05.PREDICT', 'foreign_predict', {403, 404}, fixtures.get('doctor_a'),
                 {fixtures[key] for key in ('patient_b', 'assessment_b') if key in fixtures}, PREDICTION_EVENTS)
    required = sum(bool(row['actor'] and row['action'] and row['time']) for row in rows)
    outcomes = [audit_outcome(row) for row in rows]
    outcome_count = sum(result is not None for result, _ in outcomes)
    contradictions = sum(conflict for _, conflict in outcomes)
    add('D-05.ATTRIBUTES', 'security', status(bool(rows) and required == len(rows)),
        {'events': len(rows), 'with_actor_action_time': required})
    add('D-05.OUTCOME', 'security', status(bool(rows) and outcome_count == len(rows) and not contradictions),
        {'events': len(rows), 'with_outcome_in_action_or_data': outcome_count, 'contradictions': contradictions})


def observe(stack, directory, response, mode, add):
    sql = (directory / 'observe-db.sql').read_text(encoding='utf-8')
    primary = json.loads(stack.exec('postgres', *PSQL, data=sql, name='Read synthetic primary'))
    deadline = time.monotonic() + 10
    while True:
        replica = json.loads(stack.exec('postgres-replica', *PSQL, data=sql, name='Read synthetic standby'))
        if primary['state_sha256'] == replica['state_sha256'] or time.monotonic() >= deadline:
            break
        time.sleep(0.35)
    streaming = bool(primary['read_only'] is False and replica['standby'] and replica['read_only']
                     and replica['receiver'] == 'streaming')
    matches = primary['state_sha256'] == replica['state_sha256']
    add('D-03', 'functional', status(streaming and matches), {'streaming_read_only': streaming, 'state_matches': matches})
    fixtures = response['fixtures']
    names = {fixtures.get('patient_a'): NAME + ' A', fixtures.get('patient_b'): NAME + ' B'}
    assessment_ids = {fixtures.get('assessment_a'), fixtures.get('assessment_b')}
    protected = {}
    notes = {}
    for name, db in (('primary', primary), ('standby', replica)):
        names_ok = all(row['id'] in names and envelope(row['name']) and names[row['id']] not in row['name']
                       for row in db['patients'])
        features_ok = all(envelope(row['features']) for row in db['assessments'])
        protected[name] = (set(names) == {row['id'] for row in db['patients']} and names_ok and
                           assessment_ids == {row['id'] for row in db['assessments']} and features_ok)
        matching = [row for row in db['assessments'] if row['id'] == fixtures.get('assessment_a')]
        notes[name] = {
            'record_found': len(matching) == 1 and matching[0]['feedback_kind'] == 'CORRECTED',
            'note_present': len(matching) == 1 and bool(matching[0]['note']),
            'valid_envelope': len(matching) == 1 and envelope(matching[0]['note']),
            'plaintext_absent': all(NOTE not in (row['note'] or '') for row in db['assessments']),
        }
    fixtures_ready = None not in names and None not in assessment_ids
    roundtrips = {row['id']: row['status'] for row in response['tests']}
    protected_ok = all(protected.values()) and all(roundtrips.get(key) == 'PASS' for key in ('F-03', 'F-06'))
    add('D-01', 'security', status(protected_ok) if fixtures_ready else 'BLOCKED', protected)
    notes_ok = all(all(result.values()) for result in notes.values()) and roundtrips.get('D-02.API') == 'PASS'
    add('D-02', 'security', status(notes_ok) if fixtures.get('assessment_a') else 'BLOCKED', notes)
    audit_checks(primary, response, add)

    registry = stack.exec('ml', 'ls', '-A', '/app/model_registry', name='Check empty model registry').splitlines()
    expected_reason = 'ADMIN_MANUAL_TRIGGER' if mode == 'manual' else 'VALIDATED_ERROR_RATE_BREACHED'
    job = {'status': 'PENDING', 'reason': expected_reason, 'started': False, 'finished': False, 'produced': False}
    pending = primary['jobs'] == replica['jobs'] == [job]
    add('D-06', 'security', status(not registry and pending),
        {'primary_jobs': len(primary['jobs']), 'replica_jobs': len(replica['jobs']),
         'expected_pending_job_on_both': pending, 'registry_entries': len(registry)})

    role = json.loads(stack.exec('api', 'node', '--input-type=module', '-',
                                data=(directory / 'observe-role.mjs').read_text(encoding='utf-8'),
                                name='Observe API PostgreSQL identity'))
    flags = {key: bool(role[key]) for key in ('superuser', 'create_db', 'create_role', 'replication', 'bypass_rls',
                                            'database_create', 'schema_create')}
    memberships = {key: len(role[key]) for key in ('assumable_privileged', 'inherited_privileged')}
    elevated = any(flags.values()) or any(memberships.values())
    distinct = {role['login'], role['effective']}.isdisjoint({primary['bootstrap'], *primary['replication_roles']})
    add('I-02', 'security', status(distinct and not elevated),
        {'login_is_bootstrap': role['login'] == primary['bootstrap'],
         'effective_role_is_bootstrap': role['effective'] == primary['bootstrap'],
         'distinct_from_bootstrap_and_replication_roles': distinct,
         'replication_role_count': len(primary['replication_roles']), 'privileges': flags, 'role_counts': memberships})
