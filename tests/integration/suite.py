"""Contratti HTTP per il solo stack sintetico su loopback. Solo standard library."""

import base64
from contextlib import contextmanager
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import secrets
from http.cookies import SimpleCookie
import ssl
import struct
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parents[2]
PATIENT = '/api/clinical/patients'
AUTH = '/api/auth'
ADMIN = '/api/admin'
GOV = ADMIN + '/retraining'
ADMIN_USERNAME = 'integration-admin'
NAME = 'Synthetic Integration Fixture'
NOTE = 'Synthetic Integration Feedback Note'
RESULTS = []
FIXTURES = {}
OPERATIONS = {}
AUDIT_DELTAS = {}
AUDITED_OPERATIONS = {'invalid_password_login', 'foreign_predict'}
SAME_ORIGIN = object()
CHALLENGE_LIFETIME = 300
DENIAL_MESSAGES = {
    'Paziente non disponibile.',
    'Paziente manuale non disponibile.',
    'Test o paziente non disponibile: verifica l’assegnazione corrente.',
    'Dati clinici riservati al medico assegnato.',
    'Forbidden',
    'Not found',
}


class Rejected(AssertionError):
    pass


class Blocked(RuntimeError):
    pass


def expect(condition, message):
    if not condition:
        raise Rejected(message)


def record(test_id, group, state, detail=None):
    result = {'id': test_id, 'group': group, 'status': state}
    if detail is not None:
        result['evidence'] = detail
    RESULTS.append(result)


@contextmanager
def check(test_id, group='functional'):
    evidence = {}
    try:
        yield evidence
    except Rejected as error:
        record(test_id, group, 'FAIL', {**evidence, 'assertion': str(error)})
    except Blocked as error:
        record(test_id, group, 'BLOCKED', {**evidence, 'reason': str(error)})
    except (OSError, http.client.HTTPException) as error:
        record(test_id, group, 'BLOCKED', {**evidence, 'cause': 'environment', 'exception_type': type(error).__name__})
    except (KeyError, TypeError, ValueError, StopIteration, IndexError) as error:
        record(test_id, group, 'BLOCKED', {**evidence, 'cause': 'suite', 'exception_type': type(error).__name__})
    else:
        record(test_id, group, 'PASS', evidence)


def audit_ids():
    sql = """SELECT coalesce(json_agg(id), '[]'::json) FROM "AuditLog";"""
    try:
        completed = subprocess.run(AUDIT_COMMAND, input=sql, capture_output=True, encoding='utf-8', timeout=12, check=True)
        ids = json.loads(completed.stdout)
        if isinstance(ids, list) and all(isinstance(item, str) for item in ids):
            return set(ids)
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None


class Client:
    last_request = 0
    last_login = 0

    def __init__(self):
        self.cookie = None

    def request(self, method, path, body=None, *, expected=200, origin=SAME_ORIGIN, evidence=None, operation=None):
        if path.startswith(AUTH + '/login'):
            time.sleep(max(0, 1.12 - (time.monotonic() - Client.last_login)))
            Client.last_login = time.monotonic()
        time.sleep(max(0, 0.13 - (time.monotonic() - Client.last_request)))
        Client.last_request = time.monotonic()
        headers = {}
        if method not in ('GET', 'HEAD') and origin is not None:
            headers['Origin'] = ORIGIN if origin is SAME_ORIGIN else origin
        if self.cookie:
            headers['Cookie'] = self.cookie
        if body is not None:
            headers['Content-Type'] = 'application/json'
        before = audit_ids() if operation in AUDITED_OPERATIONS else None
        connection = http.client.HTTPSConnection('127.0.0.1', PORT, context=TLS, timeout=16)
        try:
            connection.request(method, path, None if body is None else json.dumps(body), headers)
            response = connection.getresponse()
            raw = response.read()
            if evidence is not None:
                evidence.setdefault('http', []).append(response.status)
            if operation is not None:
                OPERATIONS[operation] = response.status
            if expected is not None:
                allowed = (expected,) if isinstance(expected, int) else expected
                expect(response.status in allowed, f'Expected HTTP {allowed}, observed {response.status}')
            data = None
            if raw and response.getheader('Content-Type', '').startswith('application/json'):
                try:
                    data = json.loads(raw)
                except ValueError:
                    if expected is not None:
                        raise
            return data, response.headers
        finally:
            connection.close()
            if before is not None:
                after = audit_ids()
                if after is not None:
                    AUDIT_DELTAS[operation] = sorted(after - before)

    def authenticate(self, path, body, evidence, *, expect_session=True):
        data, headers = self.request('POST', AUTH + path, body, evidence=evidence)
        cookie = SimpleCookie(headers.get('Set-Cookie', ''))
        if expect_session:
            expect('session' in cookie, 'Missing session cookie')
            value = cookie['session']
            expect(value['secure'] and value['httponly'] and value['samesite'].lower() == 'strict' and
                   value['path'] == '/' and value['max-age'] == '3600', 'Unexpected session cookie attributes')
            evidence['secure_cookie_attributes'] = True
            self.cookie = f'session={value.value}'
        else:
            expect('session' not in cookie, 'Session issued before MFA completed')
        return data


def require(*values):
    if not all(values):
        raise Blocked('Required fixture or previous step unavailable')


def credentials(username, password):
    return {'username': username, 'password': password}


def totp(secret, step):
    key = base64.b32decode(secret + '=' * (-len(secret) % 8))
    digest = hmac.new(key, struct.pack('>Q', step), hashlib.sha1).digest()
    index = digest[-1] & 15
    return f'{(int.from_bytes(digest[index:index + 4]) & 0x7fffffff) % 1000000:06d}'


def current_step():
    # Leave enough time for the request to reach the verifier within its TOTP window.
    remaining = 30 - time.time() % 30
    if remaining < 4:
        time.sleep(remaining + 0.1)
    return int(time.time()) // 30


def check_transport(guest):
    with check('S-01', 'security') as e:
        connection = http.client.HTTPConnection('127.0.0.1', HTTP_PORT, timeout=8)
        try:
            connection.request('GET', '/')
            response = connection.getresponse()
            response.read()
            e['redirect_http'] = response.status
            expect(response.status == 301 and response.getheader('Location') == ORIGIN + '/', 'Redirect HTTP→HTTPS')
        finally:
            connection.close()
        _, headers = guest.request('GET', '/api/health', evidence=e)
        for header in ('Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options'):
            e[header] = bool(headers.get(header))
        expect(all(e[name] for name in ('Content-Security-Policy', 'Strict-Transport-Security', 'X-Content-Type-Options', 'X-Frame-Options')),
               'Missing defensive headers')


def login_and_accounts():
    guest, admin, a, b = Client(), Client(), Client(), Client()
    check_transport(guest)
    with check('S-02', 'security') as e:
        for path in (AUTH + '/me', PATIENT, GOV):
            body, _ = guest.request('GET', path, expected=401, evidence=e)
            expect(set(body) == {'error'}, 'Data disclosed to an anonymous caller')
        guest.request('POST', AUTH + '/login', origin=None, body=credentials(ADMIN_USERNAME, secrets.token_urlsafe(27)),
                      expected=403, evidence=e)
    with check('S-03', 'security') as e:
        _, headers = guest.request('POST', AUTH + '/login', body=credentials(ADMIN_USERNAME, secrets.token_urlsafe(27)),
                                   expected=401, evidence=e, operation='invalid_password_login')
        expect(not headers.get('Set-Cookie'), 'Cookie issued for an incorrect credential')
    password = os.environ.get('TEST_ADMIN_PASSWORD')
    with check('F-01') as e:
        require(password)
        user = admin.authenticate('/login', credentials(ADMIN_USERNAME, password), e)['user']
        FIXTURES['admin'] = user['id']
        expect(user['role'] == 'ADMIN', 'Administrator identity mismatch')
        for path in (ADMIN + '/dashboard', ADMIN + '/doctors'):
            admin.request('GET', path, evidence=e)
    doctors, passwords = {}, {}
    with check('F-02') as e:
        require(admin.cookie)
        for label in ('a', 'b'):
            username = 'integration-doctor-' + label
            pwd = os.environ['TEST_DOCTOR_' + label.upper() + '_PASSWORD']
            data, _ = admin.request('POST', ADMIN + '/doctors', {'email': username + '@example.invalid', 'username': username,
                                                               'password': pwd, 'name': NAME + ' DOCTOR ' + label.upper()},
                                    expected=201, evidence=e)
            expect(data['doctor']['role'] == 'DOCTOR', 'Role of newly created doctor')
            doctors[label] = data['doctor']['id']
            FIXTURES['doctor_' + label] = data['doctor']['id']
            passwords[label] = credentials(username, pwd)
        a.authenticate('/login', passwords['a'], e)
        b.authenticate('/login', passwords['b'], e)
        for label, client in (('a', a), ('b', b)):
            data, _ = client.request('GET', AUTH + '/me', evidence=e)
            expect(data['user']['id'] == doctors[label] and data['user']['role'] == 'DOCTOR', 'Session associated with the wrong doctor')
    with check('S-04', 'security') as e:
        require(admin.cookie, a.cookie)
        for method, path, body, client in (
            ('GET', PATIENT, None, admin), ('GET', GOV, None, a), ('GET', ADMIN + '/doctors', None, a),
            ('PUT', GOV + '/policy', {'minFeedbackCount': 10, 'errorRateThreshold': 0.6}, a),
            ('POST', GOV + '/trigger', None, a),
        ):
            data, _ = client.request(method, path, body, expected=403, evidence=e)
            expect(set(data) == {'error'}, 'Data disclosed to an unauthorized role')
    return admin, a, b, doctors, passwords


def check_mfa(b, passwords):
    secret = None
    with check('S-05', 'security') as e:
        require(b.cookie, passwords.get('b'))
        claims = passwords['b']
        enrollment, _ = b.request('POST', AUTH + '/totp/setup', evidence=e)
        secret = enrollment['secret']
        data, _ = b.request('POST', AUTH + '/totp/enable', {'code': totp(secret, current_step())}, evidence=e)
        expect(data['user']['totpEnabled'], 'TOTP missing after enrollment')
        b.request('POST', AUTH + '/logout', expected=204, evidence=e)
        b.cookie = None
        challenge = b.authenticate('/login', claims, e, expect_session=False)
        expect(challenge['requiresTotp'], 'Authentication proceeded without the second factor')
        args = {'challengeToken': challenge['challengeToken']}
        current = current_step()
        valid = {totp(secret, current + offset) for offset in range(-2, 3)}
        incorrect = next(f'{n:06d}' for n in range(6) if f'{n:06d}' not in valid)
        _, headers = b.request('POST', AUTH + '/login/totp', {**args, 'code': incorrect}, expected=401, evidence=e)
        expect(not headers.get('Set-Cookie'), 'Session issued for incorrect TOTP code')
        completed = b.authenticate('/login/totp', {**args, 'code': totp(secret, current_step())}, e)
        expect(completed['user']['username'] == claims['username'], 'Unexpected identity after MFA')
        b.request('POST', AUTH + '/login/totp', {**args, 'code': totp(secret, current_step())}, expected=401, evidence=e)

    if WAIT_MFA_EXPIRY:
        with check('S-10', 'security') as e:
            require(secret, b.cookie, passwords.get('b'))
            unauthenticated = Client()
            challenge = unauthenticated.authenticate('/login', passwords['b'], e, expect_session=False)
            issued = time.monotonic()
            time.sleep(CHALLENGE_LIFETIME + 3)
            _, headers = unauthenticated.request('POST', AUTH + '/login/totp',
                                                  {'challengeToken': challenge['challengeToken'],
                                                   'code': totp(secret, current_step())},
                                                  expected=401, evidence=e)
            e['elapsed_seconds'] = int(time.monotonic() - issued)
            expect(not headers.get('Set-Cookie'), 'Session issued for an expired challenge')
            fresh = unauthenticated.authenticate('/login', passwords['b'], e, expect_session=False)
            unauthenticated.authenticate('/login/totp', {
                'challengeToken': fresh['challengeToken'], 'code': totp(secret, current_step()),
            }, e)
            unauthenticated.request('POST', AUTH + '/logout', expected=204, evidence=e)
    else:
        record('S-10', 'security', 'SKIPPED', {'reason': 'Natural TOTP challenge expiry was not selected'})

    with check('F-12') as e:
        require(secret, b.cookie, passwords.get('b'))
        data, _ = b.request('POST', AUTH + '/totp/disable', {
            'password': passwords['b']['password'], 'code': totp(secret, current_step()),
        }, evidence=e)
        expect(data['user']['totpEnabled'] is False, 'TOTP still enabled after removal')


def new_patient(client, label, evidence):
    data, _ = client.request('POST', PATIENT, {'name': NAME + ' ' + label}, expected=201, evidence=evidence)
    return PATIENT + '/' + data['patient']['id']


def assessments(client, path, evidence):
    data, _ = client.request('GET', path, evidence=evidence)
    return data['patient']['assessments']


def denial_is_private(body, headers):
    return (isinstance(body, dict) and set(body) == {'error'} and isinstance(body['error'], str)
            and body['error'] in DENIAL_MESSAGES and not headers.get('Set-Cookie') and not headers.get('Location'))


def check_ownership(a, b, b_path, b_assessment, payload):
    before = None
    requests = (
        ('foreign_read', 'GET', b_path, None),
        ('foreign_predict', 'POST', b_assessment + '/predict' if b_assessment else None, {'informedConsent': True}),
        ('foreign_delete', 'DELETE', b_path, None),
        ('foreign_assessment', 'POST', b_path + '/assessments' if b_path else None, payload),
        ('foreign_feedback', 'POST', b_assessment + '/feedback' if b_assessment else None, {'kind': 'CONFIRMED'}),
    )
    with check('S-06', 'security') as e:
        require(a.cookie, b.cookie, b_path, b_assessment)
        before, _ = b.request('GET', b_path, evidence=e)
        require(isinstance(before, dict))
        data, _ = a.request('GET', PATIENT, evidence=e)
        b_id = b_path.rsplit('/', 1)[-1]
        e['outside_list'] = all(item['id'] != b_id for item in data['patients'])
        e['denials'] = {}
        for operation, method, path, body in requests:
            response, headers = a.request(method, path, body, expected=None, evidence=e, operation=operation)
            e['denials'][operation] = {
                'denied': OPERATIONS[operation] in (403, 404),
                'private': denial_is_private(response, headers),
            }
        expect(e['outside_list'] and all(all(denial.values()) for denial in e['denials'].values()),
               'Ownership denial or response confidentiality violated')
    with check('S-06.STATE', 'security') as e:
        require(isinstance(before, dict), b.cookie)
        after, _ = b.request('GET', b_path, evidence=e)
        expect(after == before, 'Clinical state changed after ownership requests')
        require(*(operation in OPERATIONS for operation, *_ in requests))


def patient_workflow(admin, a, b):
    a_path = b_path = b_assessment = None
    contract = json.loads((ROOT / 'contracts/feature_schema.json').read_text(encoding='utf-8-sig'))
    features = dict.fromkeys(contract['feature_names'], 0.5)
    payload = {'features': features, 'informedConsent': True}
    with check('F-03') as e:
        require(a.cookie, b.cookie)
        a_path = new_patient(a, 'A', e)
        b_path = new_patient(b, 'B', e)
        FIXTURES.update(patient_a=a_path.rsplit('/', 1)[-1], patient_b=b_path.rsplit('/', 1)[-1])
        a_data, _ = a.request('GET', a_path, evidence=e)
        data, _ = b.request('GET', b_path, evidence=e)
        expect(a_data['patient']['name'] == NAME + ' A' and data['patient']['name'] == NAME + ' B',
               'Patient name round trip')
        expect(data['featureSchema']['feature_names'] == list(features), 'Feature contract differs from checkout')
        item, _ = b.request('POST', b_path + '/assessments', payload, expected=201, evidence=e)
        b_assessment = b_path + '/assessments/' + item['assessment']['id']
        FIXTURES['assessment_b'] = item['assessment']['id']
        expect(item['assessment']['features'] == features and item['assessment']['schemaVersion'] == contract['version'],
               'Feature round trip and schema version')
        stored = assessments(b, b_path, e)
        expect(len(stored) == 1 and stored[0]['features'] == features, 'Stored feature round trip failed')
    check_ownership(a, b, b_path, b_assessment, payload)
    with check('S-07', 'security') as e:
        require(admin.cookie, a_path)
        data, _ = admin.request('GET', ADMIN + '/patients', evidence=e)
        expect(len(data['patients']) == 2, 'Unexpected administrative inventory')
        expect(all(set(row) == {'id', 'code', 'doctorId', 'doctor'} and set(row['doctor']) == {'id', 'name'}
                   for row in data['patients']), 'Administrative projection contains clinical fields')
    with check('F-04') as e:
        require(a.cookie, a_path)
        cases = [({k: v for k, v in features.items() if k != next(iter(features))}, True),
                 ({**features, 'unexpected_feature': 0.5}, True), (dict.fromkeys(features), True),
                 ({**features, next(key for key in features if key.endswith('_pct')): 1.1}, True), (features, False)]
        before = assessments(a, a_path, e)
        for invalid, consent in cases:
            a.request('POST', a_path + '/assessments', {'features': invalid, 'informedConsent': consent}, expected=400, evidence=e)
        expect(assessments(a, a_path, e) == before, 'Assessment created with invalid data or consent')
    return a_path, b_path, payload


def model_matches(value):
    return bool(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,62}_[a-f0-9]{16}', value)
                and value.endswith('_' + MODEL_DIGEST[:16]))


def governance_before(admin):
    with check('F-05') as e:
        require(admin.cookie)
        data, _ = admin.request('GET', GOV, evidence=e)
        expect(data['policy']['minFeedbackCount'] == 10 and data['policy']['errorRateThreshold'] == 0.6 and
               not data['jobs'] and data['window']['feedbackCount'] == 0, 'Unexpected default policy or initial queue')
        e['model_matches_approved_digest'] = model_matches(data['activeModel']['modelVersion'])
        expect(e['model_matches_approved_digest'], 'Unexpected active model version format or digest')
        admin.request('POST', GOV + '/trigger', expected=409, evidence=e)
        admin.request('PUT', GOV + '/policy', {'minFeedbackCount': 0, 'errorRateThreshold': 0.6}, expected=400, evidence=e)
        data, _ = admin.request('GET', GOV, evidence=e)
        expect(not data['jobs'] and data['policy']['minFeedbackCount'] == 10, 'Policy or queue changed after rejected requests')


def feedback(admin, a, path, payload):
    item_path = None
    prediction = None
    feedback_body = None
    with check('F-06') as e:
        require(a.cookie, path)
        data, _ = a.request('POST', path + '/assessments', payload, expected=201, evidence=e)
        item_path = path + '/assessments/' + data['assessment']['id']
        FIXTURES['assessment_a'] = data['assessment']['id']
        expect(data['assessment']['features'] == payload['features'], 'Authorized feature round trip failed')
        a.request('POST', item_path + '/predict', {'informedConsent': False}, expected=400, evidence=e)
        a.request('POST', item_path + '/feedback', {'kind': 'CONFIRMED'}, expected=409, evidence=e)
        prediction, _ = a.request('POST', item_path + '/predict', {'informedConsent': True}, evidence=e)
        e['model_matches_approved_digest'] = model_matches(prediction['model_version'])
        expect({0: 'H', 1: 'PD'}.get(prediction['prediction']) == prediction['label'] and
               e['model_matches_approved_digest'] and prediction['pending_token'], 'Prediction contract')
        rows = assessments(a, path, e)
        expect(len(rows) == 1 and rows[0]['features'] == payload['features'] and
               all(rows[0][field] is None for field in ('prediction', 'modelVersion', 'feedbackAt')),
               'Prediction persisted before feedback')
        governance, _ = admin.request('GET', GOV, evidence=e)
        expect(governance['window']['feedbackCount'] == 0, 'Pending prediction included in metric')
    with check('F-07') as e:
        require(item_path, prediction)
        body = {'kind': 'CORRECTED', 'clinicalLabel': prediction['label'], 'pendingToken': prediction['pending_token']}
        a.request('POST', item_path + '/feedback', body, expected=400, evidence=e)
        a.request('POST', item_path + '/feedback', {**body, 'note': NOTE}, expected=400, evidence=e)
        feedback_body = {**body, 'note': NOTE, 'clinicalLabel': 'H' if prediction['label'] == 'PD' else 'PD'}
        data, _ = a.request('POST', item_path + '/feedback', feedback_body, evidence=e)
        saved = data['assessment']
        expect(saved['clinicalLabel'] == feedback_body['clinicalLabel'] and saved['prediction'] == prediction['prediction'] and
               saved['predictedLabel'] == prediction['label'] and saved['modelVersion'] == prediction['model_version'] and
               saved['feedbackKind'] == 'CORRECTED' and bool(saved['feedbackAt']), 'Saved feedback consistency')
        expect(any(row == saved for row in assessments(a, path, e)), 'Saved result missing from history')
        e['model_matches_approved_digest'] = model_matches(saved['modelVersion'])
    with check('D-02.API', 'functional') as e:
        require(item_path, feedback_body)
        row = next((row for row in assessments(a, path, e) if row['id'] == FIXTURES['assessment_a']), None)
        expect(row and row.get('feedbackNote') == NOTE, 'Authorized API did not return the exact feedback note')
    with check('S-08', 'security') as e:
        require(item_path, feedback_body)
        before = assessments(a, path, e)
        a.request('POST', item_path + '/feedback', feedback_body, expected=409, evidence=e)
        a.request('POST', item_path + '/predict', {'informedConsent': True}, expected=409, evidence=e)
        expect(assessments(a, path, e) == before, 'Feedback or prediction changed')


def governance_after(admin):
    with check('F-08') as e:
        require(admin.cookie)
        data, _ = admin.request('GET', GOV, evidence=e)
        window = data['window']
        expect(all(window[field] == 1 for field in ('feedbackCount', 'correctedCount', 'newSamplesCount', 'errorRate')) and
               not data['jobs'], 'Unexpected feedback count or metric')
        updated, _ = admin.request('PUT', GOV + '/policy', {'minFeedbackCount': 2, 'errorRateThreshold': 1}, evidence=e)
        expect(updated['triggeredJob'] is None, 'Job queued below the feedback minimum')
    with check('F-09') as e:
        require(admin.cookie)
        status, _ = admin.request('GET', GOV, evidence=e)
        expect(status['window']['newSamplesCount'] == 1 and not status['jobs'], 'Queue prerequisites')
        if MODE == 'automatic':
            result, _ = admin.request('PUT', GOV + '/policy', {'minFeedbackCount': 1, 'errorRateThreshold': 1}, evidence=e)
            job = result['triggeredJob']
            reason = 'VALIDATED_ERROR_RATE_BREACHED'
        else:
            result, _ = admin.request('POST', GOV + '/trigger', expected=202, evidence=e)
            job = result['job']
            reason = 'ADMIN_MANUAL_TRIGGER'
        expect(job and job['status'] == 'PENDING' and job['triggerReason'] == reason and job['startedAt'] is None,
               'Job queued in an unexpected state')
        admin.request('POST', GOV + '/trigger', expected=409, evidence=e)
        status, _ = admin.request('GET', GOV, evidence=e)
        expect(len(status['jobs']) == 1 and status['jobs'][0]['id'] == job['id'] and status['hasActiveJob'],
               'Unexpected job count or identity')
        e['job_status'] = job['status']
        e['trigger'] = reason


def transfer_and_logout(admin, a, b, doctors, a_path, b_path):
    with check('F-10') as e:
        require(admin.cookie, a.cookie, b.cookie, b_path, doctors.get('a'), doctors.get('b'))
        body = {'toDoctorId': doctors['a'], 'expectedDoctorId': doctors['b']}
        admin.request('DELETE', ADMIN + '/doctors/' + doctors['b'], expected=409, evidence=e)
        admin.request('POST', ADMIN + '/patients/' + b_path.rsplit('/', 1)[-1] + '/transfer', body, evidence=e)
        a.request('GET', b_path, evidence=e)
        a.request('DELETE', b_path, expected=409, evidence=e)
        FIXTURES['transferred'] = True
    with check('S-06.TRANSFER', 'security') as e:
        require(FIXTURES.get('transferred'), FIXTURES.get('assessment_b'), a.cookie, b.cookie, b_path)
        before, _ = a.request('GET', b_path, evidence=e)
        for operation, method, path, body in (
            ('revoked_read', 'GET', b_path, None),
            ('revoked_predict', 'POST', b_path + '/assessments/' + FIXTURES['assessment_b'] + '/predict',
             {'informedConsent': True}),
        ):
            denial, headers = b.request(method, path, body, expected=(403, 404), evidence=e, operation=operation)
            expect(denial_is_private(denial, headers), 'Revoked owner received an unexpected denial response')
        after, _ = a.request('GET', b_path, evidence=e)
        expect(after == before, 'Clinical state changed after transfer denial')
    with check('F-11') as e:
        require(a.cookie)
        path = new_patient(a, 'da cancellare', e)
        a.request('DELETE', path, expected=204, evidence=e)
        a.request('GET', path, expected=404, evidence=e)
    with check('S-09', 'security') as e:
        require(admin.cookie, a.cookie, b.cookie, doctors.get('b'))
        result, _ = admin.request('DELETE', ADMIN + '/doctors/' + doctors['b'], evidence=e)
        expect(result['mode'] == 'deactivated', 'Doctor history was lost')
        b.request('GET', AUTH + '/me', expected=401, evidence=e)
        _, headers = a.request('POST', AUTH + '/logout', expected=204, evidence=e)
        expect(bool(headers.get('Set-Cookie')), 'Logout did not clear the cookie')
        a.request('GET', AUTH + '/me', expected=401, evidence=e)
        admin.request('GET', AUTH + '/me', evidence=e)
        admin.request('POST', AUTH + '/logout', expected=204, evidence=e)
        admin.request('GET', AUTH + '/me', expected=401, evidence=e)


def check_rate_limit():
    with check('S-12', 'security') as e:
        # An unauthenticated GET exercises the edge rule without making login attempts.
        time.sleep(2)
        e['statuses'] = []
        connection = http.client.HTTPSConnection('127.0.0.1', PORT, context=TLS, timeout=5)
        try:
            connection.connect()
            started = time.monotonic()
            for _ in range(8):
                connection.request('GET', AUTH + '/login')
                response = connection.getresponse()
                response.read()
                e['statuses'].append(response.status)
        finally:
            connection.close()
        elapsed = time.monotonic() - started
        e['elapsed_ms'] = round(elapsed * 1000)
        statuses = set(e['statuses'])
        if statuses == {404, 503}:
            return
        if statuses == {404} and elapsed < 1:
            raise Rejected('No throttling observed in a burst above the configured limit')
        raise Blocked('Burst timing or response mix did not establish the rate-limit outcome')


def main():
    global PORT, HTTP_PORT, ORIGIN, TLS, MODE, WAIT_MFA_EXPIRY, MODEL_DIGEST, AUDIT_COMMAND
    PORT = int(os.environ['TEST_HTTPS_PORT'])
    HTTP_PORT = int(os.environ['TEST_HTTP_PORT'])
    ORIGIN = f'https://127.0.0.1:{PORT}'
    TLS = ssl.create_default_context(cafile=os.environ['TEST_TLS_CERT'])
    MODE = os.environ['TEST_QUEUE_MODE']
    WAIT_MFA_EXPIRY = os.environ['TEST_WAIT_MFA_EXPIRY'] == 'true'
    MODEL_DIGEST = os.environ['TEST_MODEL_SHA256']
    AUDIT_COMMAND = json.load(sys.stdin)
    if MODE not in ('manual', 'automatic'):
        raise SystemExit('Invalid synthetic queue mode')
    admin, doctor_a, doctor_b, doctors, passwords = login_and_accounts()
    check_mfa(doctor_b, passwords)
    governance_before(admin)
    a_path, b_path, payload = patient_workflow(admin, doctor_a, doctor_b)
    feedback(admin, doctor_a, a_path, payload)
    governance_after(admin)
    transfer_and_logout(admin, doctor_a, doctor_b, doctors, a_path, b_path)
    for spec, operations in (('US-01.B', ('foreign_predict',)), ('US-02.A', ('revoked_read', 'revoked_predict'))):
        with check('C-' + spec, 'documentation') as e:
            require(*(operation in OPERATIONS for operation in operations))
            e['observed'] = {operation: OPERATIONS[operation] for operation in operations}
            # D5 fail-closed contract: uniform 404 avoids ownership/existence oracles (see
            # docs/05_fifth_deliverable/08_ownership_denial_404_contract.md).
            expect(all(status == 404 for status in e['observed'].values()),
                   'D5 ownership denial contract specifies HTTP 404 (fail-closed)')
    check_rate_limit()
    for test_id, reason in {
        'S-11': 'Targeted exploit reproduction is outside scope',
        'S-13': 'Natural one-hour session expiry is outside scope',
    }.items():
        record(test_id, 'security', 'SKIPPED', {'reason': reason})
    print(json.dumps({'tests': RESULTS, 'fixtures': FIXTURES, 'operations': OPERATIONS,
                      'audit_deltas': AUDIT_DELTAS}, ensure_ascii=True))
    return 1 if any(row['status'] in ('FAIL', 'BLOCKED') for row in RESULTS) else 0


if __name__ == '__main__':
    sys.exit(main())
