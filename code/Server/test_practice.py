"""Verify review scheduling with a signed-in student and a received photo."""
from contextlib import ExitStack
from datetime import datetime, timedelta
from http.cookiejar import CookieJar
import hashlib
import json
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

from practice import CHINA_TIME
from server import make_server
from test_server import PNG


class PracticeTests(unittest.TestCase):
    def test_removed_source_does_not_hide_other_practice_on_the_same_point(self):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            server = make_server(('127.0.0.1', 0), directory, local_accounts=True)
            store, practice = server.transfers, server.practice
            stack.callback(store.close)
            stack.callback(server.server_close)
            owner, question = 'student', 'zj-2025-02'
            digest = hashlib.sha256(PNG).hexdigest()

            def receive():
                tid = store.upload(PNG, 'test.png', owner)['transferId']
                store.acknowledge(tid, digest, len(PNG), owner)
                with store.db:
                    store.db.execute("INSERT INTO ocr_jobs VALUES (?, 'succeeded', ?, NULL)",
                                     (tid, json.dumps({'text': '两条平行线被截，求角的度数。'})))
                return tid

            def practice_once(source, correct):
                attempt = practice.save(owner, source, question,
                                        dict(action='submit', answer='A', requestId=str(uuid4())))['attempt']
                return practice.save(owner, source, question, dict(action='check', attemptId=attempt['id'],
                                                                  correct=correct))

            bank = practice_once('bank', True)
            for _ in range(2):
                tid = receive()
                practice.analysis.save(tid, owner, {'action': 'edit', 'primary': 'KP-2.1.01'})
            practice_once(tid, False)
            self.assertEqual(practice.review(owner)['items'][0]['transferId'], tid)
            store.remove_mistake(owner, 'local-' + digest, True)
            item, = practice.review(owner)['items']
            self.assertEqual((item['transferId'], item['dueDate']), ('bank', bank['dueDate']))
            self.assertIsNone(practice.analysis.classroom_summary(owner))
            # A fresh import of the same file has its own lifetime.
            tid = receive()
            practice.analysis.save(tid, owner, {'action': 'saveWork', 'answer': 'A'})
            self.assertEqual(len(practice.review(owner)['blocked']), 1)
            store.remove_mistake(owner, 'local-' + digest, True)
            self.assertEqual(practice.review(owner)['blocked'], [])

    def test_daily_bank_practice_without_photos(self):
        with tempfile.TemporaryDirectory() as directory, ExitStack() as stack:
            server = make_server(('127.0.0.1', 0), directory, local_accounts=True)
            stack.callback(server.transfers.close)
            stack.callback(server.server_close)
            practice = server.practice
            now = datetime(2026, 12, 21, 10, tzinfo=CHINA_TIME)
            practice.clock = lambda: now
            first = practice.review('one')
            choices = first['suggestions']
            self.assertEqual(len({item['point'] for item in choices}), 3)
            self.assertEqual(practice.review('one'), first)
            self.assertEqual(first['items'], [])
            self.assertEqual(server.transfers.db.execute('SELECT COUNT(*) FROM practice_attempts').fetchone()[0], 0)
            item = choices[0]
            self.assertEqual(item['transferId'], 'bank')
            self.assertIsNone(item['mistakeId'])
            question_id = item['question']['id']
            self.assertNotIn('answer', practice.view('one', 'bank', question_id)['question'])
            packet = dict(action='submit', answer='A', requestId=str(uuid4()))
            result = practice.save('one', 'bank', question_id, packet)
            self.assertIn('answer', result['question'])
            self.assertEqual(practice.review('one')['pending'], [item])
            self.assertEqual(practice.review('two'), first)
            self.assertNotIn('answer', practice.view('two', 'bank', question_id)['question'])
            practice.save('one', 'bank', question_id,
                          dict(action='check', attemptId=result['attempt']['id'], correct=True))
            review = practice.review('one')
            self.assertEqual(review['pending'], [])
            self.assertEqual(review['items'][0]['dueDate'], '2026-12-22')
            self.assertEqual(review['suggestions'], choices[1:])
            now += timedelta(days=1)
            self.assertEqual(practice.review('one')['suggestions'], [])
            self.assertNotEqual(practice.review('two')['suggestions'], choices)

    def test_photo_practice_survives_relogin_and_becomes_due_next_day(self):
        with tempfile.TemporaryDirectory() as directory:
            server = make_server(('127.0.0.1', 0), directory, local_accounts=True,
                                 recognizer=lambda _: {'text': '两条平行线被截，求角的度数。'})
            now = datetime(2026, 11, 27, 23, 59, tzinfo=CHINA_TIME)
            server.practice.clock = lambda: now
            worker = threading.Thread(target=server.serve_forever)
            worker.start()
            base = f'http://127.0.0.1:{server.server_port}/api'
            student = build_opener(HTTPCookieProcessor(CookieJar()))
            other = build_opener(HTTPCookieProcessor(CookieJar()))
            teacher = build_opener(HTTPCookieProcessor(CookieJar()))
            mini = build_opener()

            def request(client, path, data=None, **headers):
                if isinstance(data, dict):
                    data = json.dumps(data).encode()
                with client.open(Request(base + path, data=data, headers={'X-Math-Request': '1', **headers}),
                                 timeout=6) as response:
                    return json.load(response)

            def login(client, token, role='student'):
                code = request(client, '/account/web/begin', {})['code']
                request(mini, '/account/mini/approve', {'code': code, 'role': role}, Authorization='Bearer ' + token)
                return request(client, '/account/web/redeem', {'code': code})['userId']

            def submit(path):
                packet = {'action': 'submit', 'requestId': str(uuid4()), 'answer': '解题过程'}
                result = request(student, path, packet)
                self.assertEqual(request(student, path, packet)['attempt'], result['attempt'])
                self.assertIn('answer', result['question'])
                return result['attempt']['id']

            def check(path, attempt, correct):
                return request(student, path, {'action': 'check', 'attemptId': attempt, 'correct': correct})

            try:
                token = request(mini, '/account/mini/login', {'profile': 'student-a'})['token']
                user = login(student, token)
                teacher_token = request(mini, '/account/mini/login', {'profile': 'teacher-test'})['token']
                login(teacher, teacher_token, 'teacher')
                room = request(teacher, '/account/web/classroom', {'action': 'create', 'name': '复习班'})['room']
                request(student, '/account/web/classroom', {'action': 'join', 'code': room['code'], 'name': '小林'})
                transfer = request(mini, '/photos/mini-upload', PNG, Authorization='Bearer ' + token,
                                   **{'X-Photo-Request-Id': str(uuid4())})
                tid = transfer['transferId']
                request(student, '/transfers/claim', {'code': transfer['code']})
                request(student, '/transfers/acknowledge', {'transferId': tid, 'sha256': hashlib.sha256(PNG).hexdigest(),
                                                            'byteLength': len(PNG)})
                for _ in range(100):
                    if request(student, f'/photos/{tid}/ocr')['status'] == 'succeeded':
                        break
                    time.sleep(0.02)
                route = f'/practice/{tid}/zj-2025-02'
                with self.assertRaises(HTTPError) as unchecked:
                    request(student, route)
                self.assertEqual(unchecked.exception.code, 409)
                server.practice.analysis.classifier = lambda *_: {
                    'primary': 'KP-2.1.01', 'skill': '由平行线求角', 'needsReview': True}
                request(student, f'/photos/{tid}/analysis', {})
                review = request(student, '/review')
                self.assertEqual(len(review['blocked']), 1)
                self.assertEqual(review['initial'], [])
                self.assertEqual(len(review['suggestions']), 3)
                server.practice.analysis.classifier = lambda *_: {
                    'primary': 'KP-2.1.01', 'skill': '由平行线求角', 'needsReview': False}
                request(student, f'/photos/{tid}/analysis', {'reanalyze': True})
                review = request(student, '/review')
                self.assertEqual(review['blocked'], [])
                self.assertEqual(review['suggestions'], [])
                self.assertEqual(review['initial'][0]['question']['id'], 'zj-2025-02')
                self.assertTrue(request(student, route)['automatic'])
                label = request(student, f'/photos/{tid}/analysis',
                                {'action': 'edit', 'primary': 'KP-2.1.01'})
                self.assertEqual(label['practiceQuestions'][0]['id'], 'zj-2025-02')
                question = request(student, route)['question']
                self.assertNotIn('answer', question)
                self.assertNotIn('explanation', question)
                review = request(student, '/review')
                self.assertEqual(review['items'], [])
                self.assertFalse(review['initial'][0]['automatic'])
                self.assertEqual(review['initial'][0]['transferId'], tid)

                wrong = check(route, submit(route), False)
                self.assertEqual((wrong['streak'], wrong['dueDate']), (0, '2026-11-27'))
                self.assertEqual(wrong['classPractice'], 'recorded')
                result = request(teacher, '/knowledge-map')['classPractice']
                self.assertEqual(result['questions']['zj-2025-02'], {'right': 0, 'wrong': 1})
                self.assertEqual(request(student, '/review')['items'][0]['dueDate'], '2026-11-27')
                first = submit(route)
                review = request(student, '/review')
                self.assertEqual(review['pending'][0]['question']['id'], 'zj-2025-02')
                self.assertEqual(review['items'] + review['initial'], [])
                self.assertEqual(check(route, first, True)['streak'], 1)
                same_day = check(route, submit(route), True)
                self.assertEqual((same_day['streak'], same_day['dueDate']), (1, '2026-11-28'))

                request(student, '/account/web/logout', {})
                with self.assertRaises(HTTPError) as logged_out:
                    request(student, '/review')
                self.assertEqual(logged_out.exception.code, 401)
                now += timedelta(minutes=1)
                self.assertEqual(login(student, token), user)
                review = request(student, '/review')
                item = review['items'][0]
                self.assertEqual(review['today'], item['dueDate'])
                next_question = f"/practice/{tid}/{item['question']['id']}"
                self.assertNotEqual(next_question, route)
                attempt = submit(next_question)
                mastered = check(next_question, attempt, True)
                self.assertEqual((mastered['streak'], mastered['dueDate']), (2, '2026-12-05'))
                self.assertEqual(check(next_question, attempt, True)['dueDate'], '2026-12-05')
                self.assertEqual(check(next_question, submit(next_question), False)['streak'], 0)

                other_token = request(mini, '/account/mini/login', {'profile': 'student-b'})['token']
                self.assertNotEqual(login(other, other_token), user)
                review = request(other, '/review')
                self.assertEqual(review['items'] + review['initial'] + review['blocked'] + review['pending'], [])
                bank = '/practice/bank/' + review['suggestions'][0]['question']['id']
                self.assertNotIn('answer', request(other, bank)['question'])
                with self.assertRaises(HTTPError) as teacher_denied:
                    request(teacher, bank)
                self.assertEqual(teacher_denied.exception.code, 403)
                with self.assertRaises(HTTPError) as foreign:
                    request(other, route)
                self.assertEqual(foreign.exception.code, 404)

                # A pending check hides the due item. Neither may return after deletion.
                submit(route)
                self.assertEqual(len(request(student, '/review')['pending']), 1)
                removal = {'ownerId': user, 'mistakeId': 'local-' + hashlib.sha256(PNG).hexdigest(),
                           'wholePhoto': True}
                with self.assertRaises(HTTPError) as stale:
                    request(other, '/mistakes/remove', removal)
                self.assertEqual(stale.exception.code, 409)
                self.assertEqual(len(request(student, '/review')['pending']), 1)
                for _ in range(2):
                    self.assertTrue(request(student, '/mistakes/remove', removal)['removed'])
                request(student, '/account/web/logout', {})
                login(student, token)
                review = request(student, '/review')
                self.assertFalse(any(review[k] for k in ('initial', 'pending', 'items', 'blocked')))
                self.assertEqual(len(review['suggestions']), 3)
                with self.assertRaises(HTTPError) as deleted:
                    request(student, route)
                self.assertEqual(deleted.exception.code, 404)
                with self.assertRaises(HTTPError) as edit:
                    request(student, f'/photos/{tid}/analysis', {'action': 'edit', 'primary': 'KP-2.1.01'})
                self.assertEqual(edit.exception.code, 404)
            finally:
                server.shutdown()
                worker.join()
                server.server_close()
                server.transfers.close()
