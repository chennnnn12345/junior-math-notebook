import base64
import hashlib
import json
import tempfile
import threading
import unittest
from http.cookiejar import CookieJar
from ipaddress import IPv4Network
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, ProxyHandler, Request, build_opener

from cloud_login import CloudLogin
from server import make_server
from test_server import PNG


class LocalAccountsTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.server = make_server(('127.0.0.1', 0), folder.name, local_accounts=True)
        self.addCleanup(self.server.transfers.close)
        self.addCleanup(self.server.server_close)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.stop_server)
        self.base = f'http://127.0.0.1:{self.server.server_port}'
        self.clock = 1000
        self.server.accounts.clock = lambda: self.clock
        self.first_cookies = CookieJar()
        self.first = build_opener(HTTPCookieProcessor(self.first_cookies))
        self.second = build_opener(HTTPCookieProcessor(CookieJar()))
        self.mini = build_opener()

    def stop_server(self):
        self.server.shutdown()
        self.thread.join()

    def get(self, client, path):
        with client.open(self.base + path, timeout=6) as response:
            return json.load(response)

    def post(self, client, path, body=None, token=None, cookie=None):
        headers = {'X-Math-Request': '1', 'Content-Type': 'application/json'}
        if token:
            headers['Authorization'] = 'Bearer ' + token
        if cookie:
            headers['Cookie'] = cookie
        request = Request(self.base + '/api/account/' + path, data=json.dumps(body or {}).encode(), headers=headers)
        with client.open(request, timeout=10) as response:
            return json.load(response)

    def test_same_user_in_two_browsers_and_revocable_sessions(self):
        self.assertEqual(self.get(self.first, '/api/account'), {'enabled': True, 'userId': None})
        with self.assertRaises(HTTPError) as unauthenticated:
            self.get(self.first, '/api/session')
        self.assertEqual(unauthenticated.exception.code, 401)
        user = self.post(self.mini, 'mini/login', {'profile': 'student-a'})
        repeated = self.post(self.mini, 'mini/login', {'profile': 'student-a'})
        self.assertEqual(repeated['userId'], user['userId'])
        self.assertNotEqual(repeated['token'], user['token'])
        self.assertEqual(self.server.transfers.db.execute('SELECT count(*) FROM account_users').fetchone()[0], 1)
        other = self.post(self.mini, 'mini/login', {'profile': 'student-b'})
        self.assertNotEqual(user['userId'], other['userId'])

        first_code = self.post(self.first, 'web/begin')['code']
        second_code = self.post(self.second, 'web/begin')['code']
        self.assertNotEqual(first_code, second_code)
        first_request = {'code': first_code}
        self.assertEqual(self.post(self.first, 'web/redeem', first_request)['status'], 'pending')
        self.assertEqual(self.post(self.mini, 'mini/check', first_request, user['token'])['status'], 'pending')
        with self.assertRaises(HTTPError) as unauthenticated:
            self.post(self.mini, 'mini/approve', first_request)
        self.assertEqual(unauthenticated.exception.code, 401)
        self.post(self.mini, 'mini/approve', first_request, user['token'])
        with self.assertRaises(HTTPError) as wrong_browser:
            self.post(self.second, 'web/redeem', first_request)
        self.assertEqual(wrong_browser.exception.code, 404)
        with self.assertRaises(HTTPError) as already_approved:
            self.post(self.mini, 'mini/approve', first_request, other['token'])
        self.assertEqual(already_approved.exception.code, 409)

        self.assertEqual(self.post(self.first, 'web/redeem', first_request)['userId'], user['userId'])
        with self.assertRaises(HTTPError) as used:
            self.post(self.first, 'web/redeem', first_request)
        self.assertEqual(used.exception.code, 409)
        self.post(self.mini, 'mini/approve', {'code': second_code}, user['token'])
        self.assertEqual(self.post(self.second, 'web/redeem', {'code': second_code})['userId'], user['userId'])
        self.assertEqual(self.get(self.first, '/api/session')['userId'], self.get(self.second, '/api/session')['userId'])

        previous_cookie = next(cookie for cookie in self.first_cookies if cookie.name == 'math_account').value
        self.post(self.first, 'web/logout')
        self.assertIsNone(self.get(self.first, '/api/account')['userId'])
        request = Request(self.base + '/api/session', headers={'Cookie': 'math_account=' + previous_cookie})
        with self.assertRaises(HTTPError) as revoked:
            self.mini.open(request, timeout=6)
        self.assertEqual(revoked.exception.code, 401)
        self.assertEqual(self.get(self.second, '/api/session')['userId'], user['userId'])
        self.post(self.mini, 'mini/logout', token=user['token'])
        with self.assertRaises(HTTPError) as mini_revoked:
            self.post(self.mini, 'mini/session', token=user['token'])
        self.assertEqual(mini_revoked.exception.code, 401)

    def test_web_role_is_selected_during_mini_approval(self):
        with self.assertRaises(HTTPError) as demo_disabled:
            self.post(self.first, 'web/demo-login', {'profile': 'teacher-test'})
        self.assertEqual(demo_disabled.exception.code, 404)
        student = self.post(self.mini, 'mini/login', {'profile': 'student-a'})['token']
        teacher = self.post(self.mini, 'mini/login', {'profile': 'teacher-test'})['token']
        ticket = {'code': self.post(self.first, 'web/begin')['code'], 'role': 'teacher'}
        self.assertTrue(self.post(self.mini, 'mini/check', ticket, student)['canTeach'])
        self.post(self.mini, 'mini/approve', ticket, student)
        self.assertEqual(self.post(self.first, 'web/redeem', dict(ticket, role='student'))['role'], 'teacher')
        self.assertEqual(self.get(self.first, '/api/account')['role'], 'teacher')

        student_ticket = {'code': self.post(self.second, 'web/begin')['code']}
        self.post(self.mini, 'mini/approve', dict(student_ticket, role='student'), teacher)
        self.assertEqual(self.post(self.second, 'web/redeem', dict(student_ticket, role='teacher'))['role'], 'student')

    def test_classroom_round_trip_and_membership_boundaries(self):
        teacher_token = self.post(self.mini, 'mini/login', {'profile': 'teacher-test'})['token']
        student_account = self.post(self.mini, 'mini/login', {'profile': 'student-a'})
        student_token = student_account['token']
        challenge = {'code': self.post(self.first, 'web/begin')['code']}
        self.post(self.mini, 'mini/approve', dict(challenge, role='teacher'), teacher_token)
        self.post(self.first, 'web/redeem', challenge)

        def teacher(action, **data):
            return self.post(self.first, 'web/classroom', dict(role='teacher', action=action, **data))['room']

        def student(action, **data):
            return self.post(self.mini, 'mini/classroom', dict(role='student', action=action, **data), student_token)['room']

        room = teacher('create', name='九年级一班')
        self.assertEqual(teacher('create', name='九年级一班')['code'], room['code'])
        fresh = teacher('rotate', code=room['code'])
        with self.assertRaises(HTTPError) as expired:
            student('join', code=room['code'], name='小李')
        self.assertEqual(expired.exception.code, 410)
        preview = self.post(self.mini, 'mini/classroom',
                            dict(role='student', action='previewInvite', code=fresh['code']), student_token)
        self.assertEqual(preview, {'className': '九年级一班'})
        self.assertEqual(teacher('view')['members'], [])
        joined = student('join', code=fresh['code'], name='小李')
        member = joined['me']['id']
        self.assertNotIn('members', joined)
        self.assertNotIn('code', joined)
        self.assertEqual(student('join', code=fresh['code'], name='小李')['me']['id'], member)
        self.assertEqual(teacher('view')['members'][0]['note'], '')
        student('share', memberId=member, note='如何选择相似三角形？')
        self.assertIn('相似', teacher('view')['members'][0]['note'])
        with self.assertRaises(HTTPError) as empty_summary:
            student('shareSummary', memberId=member, snapshot={'count': 999})
        self.assertEqual(empty_summary.exception.code, 409)
        store = self.server.transfers
        user_id = student_account['userId']
        manual = {'primary': 'KP-2.1.01', 'edited': True}
        ai = {'primary': 'KP-2.1.01', 'edited': False, 'analyzed': True, 'needsReview': False}
        for owner, label, ack in [(user_id, manual, True),
                                  (user_id, ai, True),
                                  (user_id, dict(ai, needsReview=True), True),
                                  (user_id, {'primary': 'KP-2.1.01', 'edited': False}, True),
                                  (user_id, dict(ai, primary='unknown'), True),
                                  (user_id, ai, False),
                                  ('another-account', manual, True)]:
            photo = store.upload(PNG, 'private.png', owner)
            tid = photo['transferId']
            if ack:
                row, _ = store.claim(photo['code'], owner)
                store.acknowledge(tid, row['sha'], row['size'], owner)
            with store.lock, store.db:
                store.db.execute('INSERT INTO mistake_analysis VALUES (?,?)',
                                 (tid, json.dumps(dict(label, answer='private'))))
        student('shareSummary', memberId=member)
        shared = teacher('view')
        snapshot = shared['members'][0]['snapshot']
        self.assertEqual(snapshot['count'], 2)
        self.assertEqual(snapshot['topics'], [{'name': '相交线与平行线', 'count': 2}])
        self.assertNotIn('private', str(snapshot))
        self.assertEqual(shared['sharedTopics'][0]['pupils'], 1)
        store.remove_mistake(student_account['userId'], 'local-' + hashlib.sha256(PNG).hexdigest(), True)
        self.assertEqual(teacher('view')['members'][0]['snapshot'], snapshot)
        self.assertIsNone(student('shareSummary', memberId=member)['me']['snapshot'])
        self.assertEqual(teacher('view')['sharedTopics'], [])
        self.assertEqual(self.server.practice.analysis.classroom_summary('another-account')['count'], 1)
        student('revokeSummary', memberId=member)
        self.assertEqual(teacher('view')['sharedTopics'], [])
        task = dict(requestId='a'*24, title='几何订正', body='写出对应角相等的依据。')
        teacher('publish', **task)
        self.assertEqual(len(teacher('publish', **task)['tasks']), 1)
        tid = task['requestId']
        submission = dict(taskId=tid, memberId=member, answer='两直线平行，内错角相等。', version='')
        result = student('submit', **submission)['me']['submission']
        self.assertEqual(student('submit', **submission)['me']['submission'], result)
        teacher('feedback', taskId=tid, memberId=member, version=result['version'], feedback='请标出对应角。')
        self.assertEqual(student('view')['me']['submission']['feedback'], '请标出对应角。')
        student('submit', taskId=tid, memberId=member, answer='角一等于角二。', version=result['version'])
        with self.assertRaises(HTTPError) as stale:
            teacher('feedback', taskId=tid, memberId=member, version=result['version'], feedback='已看')
        self.assertEqual(stale.exception.code, 409)
        teacher('publish', requestId='b'*24, title='第二次订正', body='列出比例式。')
        self.assertEqual(teacher('view', taskId=tid)['members'][0]['submission']['answer'], '角一等于角二。')
        self.assertIsNone(student('view')['me']['submission'])
        student('share', memberId=member, note='')
        self.assertEqual(teacher('view')['members'][0]['note'], '')
        self.assertIsNone(student('leave', memberId=member))
        self.assertEqual(teacher('view')['members'], [])
        rejoin = student('join', code=fresh['code'], name='小李')
        self.assertNotEqual(rejoin['me']['id'], member)
        self.assertIsNone(student('view', taskId=tid)['me']['submission'])
        with self.assertRaises(HTTPError):
            student('share', memberId=member, note='旧页面')
        teacher('remove', memberId=rejoin['me']['id'])
        self.assertIsNone(student('view'))
        with self.assertRaises(HTTPError) as anonymous:
            self.post(self.second, 'web/classroom', {'action': 'view', 'role': 'teacher'})
        self.assertEqual(anonymous.exception.code, 401)
        foreign = self.post(self.mini, 'mini/classroom', {'role': 'teacher', 'action': 'view'}, student_token)
        self.assertIsNone(foreign['room'])

    def test_cloud_classroom_uses_approved_web_session(self):
        bridge = CloudLogin('https://example.org/login', 'a' * 40)
        granted = set()

        def gateway(payload):
            action = payload['action']
            if action == 'begin':
                return {'code': '012345', 'expiresAt': 10000}
            if action == 'redeem':
                granted.add(payload['classroomHash'])
                return {'status': 'authenticated', 'userId': 'a' * 32, 'role': 'teacher'}
            proof_hash = hashlib.sha256(payload['proof'].encode()).hexdigest()
            self.assertIn(proof_hash, granted)
            self.assertNotIn('actor', payload)
            if action == 'revokeClassroom':
                granted.remove(proof_hash)
                return {'ok': True}
            self.assertEqual(action, 'classroom')
            return {'room': None}

        with tempfile.TemporaryDirectory() as folder, patch.object(bridge, '_request', side_effect=gateway):
            server = make_server(('127.0.0.1', 0), folder, cloud_login=bridge)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            previous_base = self.base
            self.base = f'http://127.0.0.1:{server.server_port}'
            try:
                ticket = self.post(self.first, 'web/begin')
                self.post(self.first, 'web/redeem', {'code': ticket['code']})
                self.assertEqual(self.post(self.first, 'web/classroom', dict(action='view', role='teacher')), {'room': None})
                self.post(self.first, 'web/logout')
                self.assertFalse(granted)
                with self.assertRaises(HTTPError) as revoked:
                    self.post(self.first, 'web/classroom', dict(action='view', role='teacher'))
                self.assertEqual(revoked.exception.code, 401)
            finally:
                self.base = previous_base
                server.shutdown()
                thread.join()
                server.server_close()
                server.transfers.close()

    def test_short_login_code_collision_and_attempt_limit(self):
        with patch('local_accounts.secrets.randbelow', side_effect=[17, 17, 23]):
            first = self.post(self.first, 'web/begin')['code']
            second = self.post(self.second, 'web/begin')['code']
        self.assertEqual((first, second), ('000017', '000023'))
        account = self.post(self.mini, 'mini/login', {'profile': 'student-a'})
        for _ in range(12):
            with self.assertRaises(HTTPError) as invalid:
                self.post(self.mini, 'mini/check', {'code':'999999'}, account['token'])
            self.assertEqual(invalid.exception.code, 404)
        with self.assertRaises(HTTPError) as limited:
            self.post(self.mini, 'mini/approve', {'code':first}, account['token'])
        self.assertEqual(limited.exception.code, 429)
        self.clock += 61
        self.post(self.mini, 'mini/approve', {'code':first}, account['token'])
        self.assertEqual(self.post(self.first, 'web/redeem', {'code':first})['userId'], account['userId'])

    def test_expiry_before_and_after_phone_approval(self):
        user = self.post(self.mini, 'mini/login', {'profile': 'student-a'})
        pending = {'code': self.post(self.first, 'web/begin')['code']}
        approved = {'code': self.post(self.first, 'web/begin')['code']}
        self.post(self.mini, 'mini/approve', approved, user['token'])
        self.clock += self.server.accounts.challenge_ttl
        for path, client, body, token in (
            ('mini/approve', self.mini, pending, user['token']),
            ('web/redeem', self.first, approved, None),
        ):
            with self.assertRaises(HTTPError) as expired:
                self.post(client, path, body, token)
            self.assertEqual(expired.exception.code, 410)
        self.assertIsNone(self.get(self.first, '/api/account')['userId'])

    def test_phone_listener_accepts_keyed_upload_and_desktop_claim(self):
        # Use a second loopback address so LAN behavior can be tested without a Wi-Fi adapter.
        with tempfile.TemporaryDirectory() as folder, patch('server.PRIVATE_NETWORKS', (IPv4Network('127.0.0.0/8'),)):
            server = make_server(('127.0.0.1', 0), folder, local_accounts=True, lan_address='127.0.0.2')
            listeners = (server, server.phone_listener)
            threads = [threading.Thread(target=listener.serve_forever, daemon=True) for listener in listeners]
            for thread in threads:
                thread.start()
            try:
                browser = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
                mini = build_opener(ProxyHandler({}))
                desktop_base = f'http://127.0.0.1:{server.server_port}/api/account'
                phone_base = f'http://127.0.0.2:{server.server_port}'
                key = server.phone_listener.phone_key

                def post(client, url, data, *, phone_key=None, token=None, request_id=None):
                    headers = {'X-Math-Request': '1'}
                    if phone_key:
                        headers['X-Math-Lan-Key'] = phone_key
                    if token:
                        headers['Authorization'] = 'Bearer ' + token
                    if request_id:
                        headers['X-Photo-Request-Id'] = request_id
                    payload = data if isinstance(data, bytes) else json.dumps(data).encode()
                    request = Request(url, data=payload, headers=headers)
                    with client.open(request, timeout=8) as response:
                        return json.load(response)

                phone_login = phone_base + '/api/account/mini/login'
                for phone_key in (None, 'incorrect'):
                    with self.assertRaises(HTTPError) as rejected:
                        post(mini, phone_login, {'profile': 'student-a'}, phone_key=phone_key)
                    self.assertEqual(rejected.exception.code, 403)
                with self.assertRaises(HTTPError) as rejected:
                    mini.open(phone_base + '/api/exams', timeout=8)
                self.assertEqual(rejected.exception.code, 404)
                with self.assertRaises(HTTPError) as rejected:
                    post(mini, phone_base + '/api/photos', {}, phone_key=key)
                self.assertEqual(rejected.exception.code, 404)

                challenge = post(browser, desktop_base + '/web/begin', {})
                prefix, host, port, phone_key = challenge['phoneSetup'].split(':')
                self.assertEqual((prefix, host, port), ('MATH-LAN', '127.0.0.2', str(server.server_port)))
                self.assertRegex(challenge['code'], r'^[0-9]{6}$')
                account = post(mini, phone_login, {'profile': 'student-a'}, phone_key=phone_key)
                simulator = post(mini, desktop_base + '/mini/login', {'profile': 'student-a'})
                self.assertEqual(account['userId'], simulator['userId'])
                body = {'code': challenge['code']}
                post(mini, phone_base + '/api/account/mini/approve', body, phone_key=phone_key, token=account['token'])
                result = post(browser, desktop_base + '/web/redeem', body)
                self.assertEqual(result.get('userId'), account['userId'])

                classroom = phone_base + '/api/account/mini/classroom'
                created = post(mini, classroom, {'role': 'teacher', 'action': 'create', 'name': '联调班'},
                               token=account['token'], phone_key=phone_key)
                with self.assertRaises(HTTPError) as wrong_role:
                    post(browser, desktop_base + '/web/classroom', {'role': 'teacher', 'action': 'view'})
                self.assertEqual(wrong_role.exception.code, 403)
                self.assertIsNone(post(browser, desktop_base + '/web/classroom', {'role': 'student', 'action': 'view'})['room'])

                upload = phone_base + '/api/photos/mini-upload'
                request_id = 'sample-photo-0001'
                for key, token, status in (('invalid', account['token'], 403), (phone_key, None, 401)):
                    with self.assertRaises(HTTPError) as rejected:
                        post(mini, upload, PNG, phone_key=key, token=token, request_id=request_id)
                    self.assertEqual(rejected.exception.code, status)
                item = post(mini, upload, PNG, phone_key=phone_key, token=account['token'], request_id=request_id)
                local_upload = desktop_base.removesuffix('/api/account') + '/api/photos/mini-upload'
                retried = post(mini, local_upload, PNG, token=simulator['token'], request_id=request_id)
                self.assertEqual(retried, item)
                with self.assertRaises(HTTPError) as rejected:
                    post(mini, upload, PNG + b'changed', phone_key=phone_key, token=account['token'], request_id=request_id)
                self.assertEqual(rejected.exception.code, 409)

                other = post(mini, desktop_base + '/mini/login', {'profile': 'student-b'})
                other_browser = build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))
                other_code = post(other_browser, desktop_base + '/web/begin', {})['code']
                post(mini, desktop_base + '/mini/approve', {'code': other_code}, token=other['token'])
                post(other_browser, desktop_base + '/web/redeem', {'code': other_code})
                claim = desktop_base.removesuffix('/api/account') + '/api/transfers/claim'
                inbox = claim.replace('/claim', '/inbox')
                self.assertEqual(post(other_browser, inbox, {})['photos'], [])
                self.assertEqual(post(browser, inbox, {})['photos'][0]['code'], item['code'])
                with self.assertRaises(HTTPError) as rejected:
                    post(other_browser, claim, {'code': item['code']})
                self.assertEqual(rejected.exception.code, 404)
                photo = post(browser, claim, {'code': item['code']})
                self.assertEqual(photo['transferId'], item['transferId'])
                self.assertEqual(photo['ownerId'], account['userId'])
                self.assertTrue(photo['fileName'].endswith('.png'))
                self.assertEqual(base64.b64decode(photo['base64']), PNG)
                post(browser, claim.replace('/claim', '/acknowledge'), {k:photo[k] for k in ('transferId','sha256','byteLength')})
                self.assertEqual(post(browser, inbox, {})['photos'], [])

                post(mini, phone_base + '/api/account/mini/logout', {}, phone_key=phone_key, token=account['token'])
                with self.assertRaises(HTTPError) as rejected:
                    post(mini, upload, PNG, phone_key=phone_key, token=account['token'], request_id=request_id)
                self.assertEqual(rejected.exception.code, 401)
            finally:
                for listener, thread in zip(listeners, threads):
                    listener.shutdown()
                    listener.server_close()
                    thread.join()
                server.transfers.close()
