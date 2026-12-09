"""Focused tests for the integration harness. No Docker or Chromium required."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from browser_session import run_browser_session
from database_checks import audit_checks
from docker_stack import EnvironmentError
import suite
from unit_results import classify_unit_tests


PASS_TAP = """TAP version 13
ok 1 - unit test
1..1
# tests 1
# suites 0
# pass 1
# fail 0
# cancelled 0
# skipped 0
# todo 0
"""


class UnitResultTests(unittest.TestCase):
    def test_requires_zero_exit_with_consistent_successful_tap(self):
        self.assertEqual(classify_unit_tests(0, PASS_TAP)[0], 'PASS')
        status, evidence = classify_unit_tests(1, PASS_TAP)
        self.assertEqual(status, 'FAIL')
        self.assertEqual(evidence['npm_exit_code'], 1)
        self.assertEqual(evidence['tap_counts']['pass'], 1)

    def test_failed_tests_are_failures(self):
        failed = PASS_TAP.replace('ok 1', 'not ok 1').replace('# pass 1', '# pass 0').replace('# fail 0', '# fail 1')
        self.assertEqual(classify_unit_tests(1, failed)[0], 'FAIL')

    def test_incomplete_inconsistent_and_empty_reports_are_blocked(self):
        for output in ('', PASS_TAP.replace('# fail 0\n', ''), PASS_TAP.replace('# pass 1', '# pass 2'),
                       PASS_TAP.replace('1..1', '1..2'), PASS_TAP.replace('ok 1 - unit test\n', ''),
                       PASS_TAP.replace('# tests 1', '# tests 4').replace('# pass 1', '# pass 4')):
            with self.subTest(output=output):
                self.assertEqual(classify_unit_tests(0, output)[0], 'BLOCKED')
        self.assertEqual(classify_unit_tests(9, '')[1]['npm_exit_code'], 9)

    def test_skipped_tests_alone_do_not_pass(self):
        skipped = PASS_TAP.replace('unit test', 'unit test # SKIP disabled')
        skipped = skipped.replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1')
        self.assertEqual(classify_unit_tests(0, skipped)[0], 'BLOCKED')

    def test_directives_must_agree_with_the_summary(self):
        mismatched = PASS_TAP.replace('1..1', 'ok 2 - deferred # TODO later\n1..2')
        mismatched = mismatched.replace('# tests 1', '# tests 2').replace('# skipped 0', '# skipped 1')
        self.assertEqual(classify_unit_tests(0, mismatched)[0], 'BLOCKED')


class OwnershipTests(unittest.TestCase):
    def observe(self, leaked_operation=None, mutate_on_predict=False):
        observed = []
        patient, assessment = '/patients/isolated', '/patients/isolated/assessments/isolated'
        outcomes = {}
        state = {'prediction': None}

        class FixtureClient:
            cookie = 'synthetic'

            def __init__(self, owner):
                self.owner = owner

            def request(self, method, path, body=None, *, expected=200, evidence=None, operation=None):
                if self.owner:
                    observed.append('snapshot')
                    return {'patient': {'assessments': [state.copy()]}}, {}
                if not operation:
                    observed.append('list')
                    return {'patients': []}, {}
                observed.append(operation)
                suite.OPERATIONS[operation] = 404
                if mutate_on_predict and operation == 'foreign_predict':
                    state['prediction'] = 1
                message = 'unexpected clinical payload' if operation == leaked_operation else 'Not found'
                return {'error': message}, {}

        with patch.object(suite, 'RESULTS', []), patch.object(suite, 'OPERATIONS', {}):
            suite.check_ownership(FixtureClient(False), FixtureClient(True), patient, assessment, {})
            outcomes = {row['id']: row for row in suite.RESULTS}
        return observed, outcomes

    def test_all_denials_are_between_authorized_snapshots(self):
        observed, outcomes = self.observe()
        self.assertEqual(observed, ['snapshot', 'list', 'foreign_read', 'foreign_predict',
                                    'foreign_delete', 'foreign_assessment', 'foreign_feedback', 'snapshot'])
        self.assertTrue(all(result['status'] == 'PASS' for result in outcomes.values()))

    def test_an_unexpected_payload_fails_each_denial_without_exporting_it(self):
        for operation in ('foreign_read', 'foreign_predict', 'foreign_delete', 'foreign_assessment', 'foreign_feedback'):
            with self.subTest(operation=operation):
                observed, outcomes = self.observe(leaked_operation=operation)
                self.assertEqual(len(observed), 8)
                self.assertEqual(outcomes['S-06']['status'], 'FAIL')
                self.assertEqual(outcomes['S-06.STATE']['status'], 'PASS')
                self.assertNotIn('unexpected clinical payload', json.dumps(outcomes))

    def test_first_prediction_side_effect_fails_state_check(self):
        _, outcomes = self.observe(mutate_on_predict=True)
        self.assertEqual(outcomes['S-06']['status'], 'PASS')
        self.assertEqual(outcomes['S-06.STATE']['status'], 'FAIL')


class AuditAndEvidenceTests(unittest.TestCase):
    def observe(self, deltas, explicit=None, extra=()):
        rows = [
            {'id': 'login-id', 'actor': 'admin', 'target': 'admin', 'time': True,
             'action': 'AUTHENTICATION_FAILED', 'outcomes': [explicit]},
            {'id': 'predict-id', 'actor': 'a', 'target': 'b', 'time': True,
             'action': 'PREDICTION_DENIED', 'outcomes': [None]},
            *extra,
        ]
        response = {
            'fixtures': {'admin': 'admin', 'doctor_a': 'a', 'patient_b': 'b'},
            'operations': {'invalid_password_login': 401, 'foreign_predict': 404},
            'audit_deltas': deltas,
        }
        results = {}
        audit_checks({'audit': rows}, response, lambda name, group, state, evidence:
                     results.update({name: (state, evidence)}))
        return results

    def test_historical_events_do_not_satisfy_either_request(self):
        results = self.observe({'invalid_password_login': [], 'foreign_predict': ['other-id']})
        self.assertEqual(results['D-05.LOGIN'][0], 'FAIL')
        self.assertEqual(results['D-05.PREDICT'][0], 'FAIL')
        self.assertEqual(self.observe({})['D-05.LOGIN'][0], 'BLOCKED')

    def test_correlated_denials_and_authentication_failed_alias(self):
        results = self.observe({'invalid_password_login': ['login-id'], 'foreign_predict': ['predict-id']})
        for name in ('D-05.LOGIN', 'D-05.PREDICT', 'D-05.OUTCOME'):
            self.assertEqual(results[name][0], 'PASS')

    def test_contradiction_and_unrecognized_values_are_not_disclosed(self):
        private_value = 'opaque-upstream-data'
        extra = [{'id': 'unknown', 'actor': 'x', 'target': 'x', 'time': True,
                  'action': private_value, 'outcomes': [private_value]}]
        results = self.observe({'invalid_password_login': ['login-id']}, 'success', extra)
        self.assertEqual(results['D-05.LOGIN'][0], 'FAIL')
        self.assertEqual(results['D-05.OUTCOME'][0], 'FAIL')
        self.assertEqual(results['D-04'][1]['unrecognized_actions'], 1)
        self.assertNotIn(private_value, json.dumps(results))

    def test_model_version_uses_a_boolean_in_evidence(self):
        private_value = 'opaque-upstream-version_' + '1' * 16

        class Admin:
            cookie = 'synthetic'

            def request(self, *args, **kwargs):
                return {'policy': {'minFeedbackCount': 10, 'errorRateThreshold': 0.6}, 'jobs': [],
                        'window': {'feedbackCount': 0}, 'activeModel': {'modelVersion': private_value}}, {}

        with patch.object(suite, 'MODEL_DIGEST', '1' * 64, create=True), patch.object(suite, 'RESULTS', []):
            suite.governance_before(Admin())
            self.assertTrue(suite.RESULTS[0]['evidence']['model_matches_approved_digest'])
            self.assertNotIn(private_value, json.dumps(suite.RESULTS))


class BrowserSessionTests(unittest.TestCase):
    def test_managed_timeout_ends_owned_descendants_and_removes_only_the_test_profile(self):
        worker = """
import os, subprocess, sys, time
from pathlib import Path
assert input() == 'start'
root = Path(sys.argv[1])
(root / 'profile-path').write_text(os.environ['TEST_BROWSER_PROFILE'])
child = '''
import sys, time
from pathlib import Path
root = Path(sys.argv[1])
(root / 'child-started').touch()
time.sleep(3)
(root / 'child-survived').touch()
'''
subprocess.Popen([sys.executable, '-c', child, str(root)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL)
time.sleep(4)
"""
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            other = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(20)'])
            try:
                with self.assertRaisesRegex(EnvironmentError, 'parent deadline'):
                    run_browser_session([sys.executable, '-c', worker, work], os.environ, timeout=1.8)
                self.assertTrue((root / 'child-started').exists())
                self.assertFalse(Path((root / 'profile-path').read_text()).exists())
                time.sleep(1.7)
                self.assertFalse((root / 'child-survived').exists())
                self.assertIsNone(other.poll())
            finally:
                other.terminate()
                other.wait(timeout=5)

    def test_completed_worker_returns_one_line(self):
        worker = "assert input() == 'start'; print('{}')"
        self.assertEqual(json.loads(run_browser_session([sys.executable, '-c', worker], os.environ, timeout=5)), {})

    def test_failed_worker_leaves_no_profile(self):
        worker = """
import os, sys
from pathlib import Path
assert input() == 'start'
Path(sys.argv[1]).write_text(os.environ['TEST_BROWSER_PROFILE'])
sys.exit(1)
"""
        with tempfile.TemporaryDirectory() as work:
            marker = Path(work) / 'profile-path'
            with self.assertRaisesRegex(EnvironmentError, 'no complete result'):
                run_browser_session([sys.executable, '-c', worker, str(marker)], os.environ, timeout=5)
            self.assertFalse(Path(marker.read_text()).exists())


if __name__ == '__main__':
    unittest.main()
