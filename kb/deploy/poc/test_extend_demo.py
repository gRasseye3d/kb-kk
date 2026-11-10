"""Safety tests for the additive deployment script; no network or database."""
import importlib.util
from datetime import datetime, timedelta, timezone
from pathlib import Path
import tempfile
import unittest
from urllib.error import HTTPError

spec = importlib.util.spec_from_file_location('extend_demo', Path(__file__).with_name('extend_demo.py'))
demo = importlib.util.module_from_spec(spec)
spec.loader.exec_module(demo)


class Client:
    def __init__(self, fail=False):
        self.calls = 0
        self.fail = fail

    def call(self, *args):
        self.calls += 1
        if self.fail:
            raise TimeoutError('Ambiguous result')
        return {'id': 'created'}


class ProvisioningAPI:
    """Strict local contract double: unexpected reads/writes fail, no bank auto-pick."""
    def __init__(self, *, reject_publish=False, missing_token=False, reject_review=False):
        self.calls, self.questions, self.tests, self.published = [], {}, {}, set()
        self.reject_publish, self.missing_token, self.reject_review = reject_publish, missing_token, reject_review

    def call(self, method, path, data=None):
        self.calls.append((method, path, data))
        new_id = 'created-' + str(len(self.calls))
        if method == 'POST' and path in ('/api/admin/users', '/api/competencies/catalog'):
            return {'id': new_id}
        if path == '/api/competencies/departments/department/profiles' and method == 'POST':
            return {'id': new_id, 'version': 2}
        if path.startswith('/api/competencies/profiles/'):
            assert (method, path.rsplit('/', 1)[1]) in (('PUT', 'competencies'), ('POST', 'submit'), ('POST', 'review'))
            return {'ok': True}
        if path == '/api/testing/questions' and method == 'POST':
            self.questions[new_id] = {'competency_id': data['competency_id'], 'approved': False}
            return {'id': new_id}
        if path.startswith('/api/testing/questions/') and path.endswith('/review') and method == 'POST':
            if self.reject_review:
                raise HTTPError(path, 403, 'Review denied', {}, None)
            assert data == {'decision': 'approve'}
            self.questions[path.split('/')[-2]]['approved'] = True
            return {'ok': True}
        if path == '/api/testing/tests' and method == 'POST':
            assert set(data) == {'title', 'blocks'}
            for block in data['blocks']:
                assert block['title'] and len(block['competencies']) >= 2
                for comp in block['competencies']:
                    assert len(comp['question_ids']) == 2
                    for qid in comp['question_ids']:
                        assert self.questions[qid] == {'competency_id': comp['competency_id'], 'approved': True}
            self.tests[new_id] = data
            return {'id': new_id}
        if path.startswith('/api/testing/tests/'):
            tid, action = path.split('/')[-2:]
            assert tid in self.tests
            token = 'original-token-' + tid
            if action == 'draft' and method == 'GET':
                assert data is None and tid not in self.published
                return {} if self.missing_token else {'expected_token': token}
            if action == 'publish' and method == 'POST':
                assert data == {'expected_token': token}
                if self.reject_publish:
                    raise HTTPError(path, 409, 'Test changed', {}, None)
                self.published.add(tid)
                return {'version': 1}
        if path == '/api/testing/assignments' and method == 'POST':
            assert set(data) == {'test_id', 'user_id', 'due_at'}  # Omitted version means latest.
            assert data['test_id'] in self.published
            assert datetime.fromisoformat(data['due_at']) > datetime.now(timezone.utc)
            return {'id': new_id, 'test_version': 1, 'due_at': data['due_at']}
        raise AssertionError('Unexpected API call: ' + repr((method, path, data)))


class ProvisioningTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / 'manifest.json'
        self.journal = demo.Journal(self.path, {
            'steps': {}, 'suffix': 'unique01',
            'due_at': (datetime.now(timezone.utc) + timedelta(days=21)).isoformat(),
            'preflight': {'department': 'department', 'category': 'category', 'next_version': 2,
                          'old_profile': {'id': 'old-profile', 'name': 'Map', 'version': 1,
                                          'competencies': [{'competency_id': 'old-comp', 'target_level': 1}]}}})
        self.credentials = {login: 'unused-local-test-password' for login in demo.HUMANS + ['smoke_employee_unique01']}

    def provision(self, api):
        demo.seed(self.journal, self.credentials, api, api, api)

    def resume(self):
        self.journal = demo.Journal(self.path, demo.private_json(self.path))

    def test_explicit_created_approved_questions_and_publish_precondition(self):
        api = ProvisioningAPI()
        self.provision(api)
        self.assertEqual(len(api.questions), 12)
        self.assertEqual(len(api.tests), 3)
        self.assertEqual(len(api.published), 3)
        ids = self.journal.data['ids']
        for code, (_, keys) in demo.TESTS.items():
            tid = ids['tests'][code]
            expected = [{'competency_id': ids['competencies'][key], 'question_ids': [
                self.journal.data['steps'][f'question:{key}:{index}']['response']['id']
                for index in range(len(demo.QUESTIONS[key]))]} for key in keys]
            self.assertEqual(api.tests[tid]['blocks'], [{'title': 'Основной блок', 'competencies': expected}])
            calls = [(method, path) for method, path, _ in api.calls if path.startswith('/api/testing/tests/' + tid)]
            self.assertEqual(calls, [('GET', f'/api/testing/tests/{tid}/draft'),
                                     ('POST', f'/api/testing/tests/{tid}/publish')])
        assignments = [data for method, path, data in api.calls if path == '/api/testing/assignments']
        self.assertEqual(len(assignments), 10)
        self.assertTrue(all(data['due_at'] == self.journal.data['due_at'] for data in assignments))

    def test_resume_reuses_all_steps_including_draft_without_any_api_calls(self):
        api = ProvisioningAPI()
        self.provision(api)
        first = list(api.calls)
        self.resume()
        self.provision(api)
        self.assertEqual(api.calls, first)
        self.assertTrue(all(step['state'] == 'done' for step in self.journal.data['steps'].values()))

    def test_legacy_create_payload_requires_manual_reconciliation_not_rewrite(self):
        api = ProvisioningAPI()
        self.provision(api)
        title, keys = demo.TESTS['A']
        legacy = {'title': 'A — ' + title, 'competency_ids': [
            self.journal.data['ids']['competencies'][key] for key in keys]}
        self.journal.data['steps']['test:A']['fingerprint'] = demo.digest(['POST', '/api/testing/tests', legacy])
        self.journal.persist()
        first = list(api.calls)
        self.resume()
        with self.assertRaisesRegex(RuntimeError, 'Step payload changed: test:A'):
            self.provision(api)
        self.assertEqual(api.calls, first)

    def test_publish_conflict_stops_without_token_refresh_or_retry(self):
        api = ProvisioningAPI(reject_publish=True)
        with self.assertRaises(HTTPError) as caught:
            self.provision(api)
        self.addCleanup(caught.exception.close)
        self.assertEqual(caught.exception.code, 409)
        first = list(api.calls)
        self.assertFalse(any(path == '/api/testing/assignments' for _, path, _ in first))
        self.resume()
        self.assertEqual(self.journal.data['steps']['test:A:publish']['state'], 'pending')
        with self.assertRaisesRegex(RuntimeError, 'Ambiguous prior write'):
            self.provision(api)
        self.assertEqual(api.calls, first)

    def test_missing_precondition_never_publishes(self):
        api = ProvisioningAPI(missing_token=True)
        with self.assertRaises(KeyError):
            self.provision(api)
        self.assertFalse(any(path.endswith('/publish') for _, path, _ in api.calls))
        self.assertFalse(api.published)

    def test_failed_approval_never_selects_unapproved_question_or_retries(self):
        api = ProvisioningAPI(reject_review=True)
        with self.assertRaises(HTTPError) as caught:
            self.provision(api)
        self.addCleanup(caught.exception.close)
        self.assertEqual(caught.exception.code, 403)
        self.assertFalse(api.tests)
        first = list(api.calls)
        self.resume()
        with self.assertRaisesRegex(RuntimeError, 'Ambiguous prior write'):
            self.provision(api)
        self.assertEqual(api.calls, first)


class ExtensionSafetyTests(unittest.TestCase):
    def test_completed_step_is_not_repeated(self):
        with tempfile.TemporaryDirectory() as directory:
            journal = demo.Journal(Path(directory) / 'manifest.json', {'steps': {}})
            client = Client()
            for _ in range(2):
                self.assertEqual(journal.step('x', client, 'POST', '/x', {'a': 1}), {'id': 'created'})
            self.assertEqual(client.calls, 1)
            with self.assertRaises(RuntimeError):
                journal.step('x', client, 'POST', '/x', {'a': 2})

    def test_ambiguous_write_blocks_retry(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'manifest.json'
            journal = demo.Journal(path, {'steps': {}})
            client = Client(fail=True)
            with self.assertRaises(TimeoutError):
                journal.step('x', client, 'POST', '/x', {})
            resumed = demo.Journal(path, demo.private_json(path))
            with self.assertRaises(RuntimeError):
                resumed.step('x', client, 'POST', '/x', {})
            self.assertEqual(client.calls, 1)

    def test_credentials_private_and_never_overwritten(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'credentials.json'
            demo.save(path, {'password': 'original'}, exclusive=True)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                demo.save(path, {'password': 'replacement'}, exclusive=True)
            self.assertEqual(demo.private_json(path)['password'], 'original')

    def test_only_archival_flags_may_change(self):
        before = {'competency_profiles': [{'id': 'old', 'status': 'approved', 'is_active': True, 'name': 'Map'}],
                  'assessment_cooldowns': [{'user_id': 'u', 'available_at': 'unchanged'}]}
        after = {'competency_profiles': [{'id': 'old', 'status': 'archived', 'is_active': False, 'name': 'Map'}, {'id': 'new'}],
                 'assessment_cooldowns': [{'user_id': 'u', 'available_at': 'unchanged'}]}
        self.assertEqual(demo.preserved(before, after, 'old')['competency_profiles']['added_rows'], 1)
        after['assessment_cooldowns'][0]['available_at'] = 'reset'
        with self.assertRaises(RuntimeError):
            demo.preserved(before, after, 'old')

    def test_duplicate_or_deleted_old_rows_detected(self):
        with self.assertRaises(RuntimeError):
            demo.preserved({'answers': [{'id': 1}, {'id': 2}]}, {'answers': [{'id': 1}, {'id': 1}]}, 'old')

    def test_content_and_test_overlap(self):
        self.assertEqual(len(demo.COMPETENCIES), 6)
        self.assertEqual(set(demo.QUESTIONS), set(demo.COMPETENCIES))
        self.assertEqual(set(demo.TESTS['A'][1]) & set(demo.TESTS['B'][1]), {'EDIT'})
        for items in demo.QUESTIONS.values():
            self.assertGreaterEqual(len(items), 2)
            self.assertEqual([demo.question_payload('id', q)['type'] for q in items], ['single', 'multiple'])
            for item in items:
                options = demo.question_payload('id', item)['options']
                self.assertTrue(any(o['correct'] for o in options))
                self.assertTrue(any(not o['correct'] for o in options))


if __name__ == '__main__':
    unittest.main()
