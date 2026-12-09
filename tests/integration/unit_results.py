"""Classify the Node TAP report independently of the npm exit status."""

from collections import Counter
import re


COUNTERS = ('tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo')
SUMMARY = re.compile(r'^# (' + '|'.join(COUNTERS) + r') (\d+)$', re.MULTILINE)
PLAN = re.compile(r'^1\.\.(\d+)(?: +# SKIP[^\n]*)?$', re.MULTILINE)
OUTCOME = re.compile(r'^(not ok|ok) (\d+)(?= |\r?$)([^\r\n]*)', re.MULTILINE)
DIRECTIVE = re.compile(r'\s#\s+(TODO|SKIP)\b', re.I)


def classify_unit_tests(exit_code, output):
    output = output.replace('\r\n', '\n')
    pairs = SUMMARY.findall(output)
    counters = {key: int(count) for key, count in pairs}
    evidence = {'npm_exit_code': exit_code, 'tap_counts': counters}
    plans = PLAN.findall(output)
    records = OUTCOME.findall(output)
    all_records = re.findall(r'^ *(not ok|ok) \d+(?= |$)([^\n]*)', output, re.MULTILINE)
    observed = Counter()
    for result, details in all_records:
        directive = DIRECTIVE.search(details)
        if directive:
            observed['todo' if directive[1].lower() == 'todo' else 'skipped'] += 1
        else:
            observed['pass' if result == 'ok' else 'fail'] += 1
    complete = (
        len(re.findall(r'^TAP version 13\r?$', output, re.MULTILINE)) == 1
        and not re.search(r'^ *Bail out!', output, re.MULTILINE)
        and len(plans) == 1 and len(pairs) == len(COUNTERS) == len(counters)
        and [int(number) for _, number, _ in records] == list(range(1, len(records) + 1))
        and int(plans[0]) == len(records)
        and counters['tests'] == sum(counters[name] for name in COUNTERS[2:])
        and counters['tests'] + counters['suites'] == len(all_records)
        and all(counters[name] <= observed[name] for name in ('pass', 'todo', 'skipped'))
        and counters['fail'] + counters['cancelled'] <= observed['fail']
    )
    if not complete:
        evidence['reason'] = 'Missing or inconsistent Node TAP report'
        return 'BLOCKED', evidence
    if exit_code or counters['fail'] or counters['cancelled']:
        return 'FAIL', evidence
    if observed['fail'] or not records or not counters['pass']:
        evidence['reason'] = 'TAP did not establish a successful test run'
        return 'BLOCKED', evidence
    return 'PASS', evidence
