import base64
import hashlib
import json
import tempfile
import threading
import time
import unittest
from http.cookiejar import CookieJar
from urllib.request import build_opener, HTTPCookieProcessor, Request
from urllib.error import HTTPError

from server import Transfers, TransferError, make_server
from photo_questions import recognize_questions

PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=')
SHA = hashlib.sha256(PNG).hexdigest()


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Transfers(self.temp.name)

    def tearDown(self):
        self.store.close()
        self.temp.cleanup()

    def test_save_claim_delete_idempotent(self):
        item = self.store.upload(PNG, '../../photo.png', 'a')
        row, payload = self.store.claim(item['code'], 'a')
        self.assertEqual(payload, PNG)
        path = self.store.directory / (row['id'] + '.blob')
        self.assertTrue(path.exists())
        for _ in range(2):
            self.assertEqual(self.store.acknowledge(row['id'], SHA, len(PNG), 'a'), {'status':'deleted'})
        self.assertFalse(path.exists())

    def test_wrong_owner_or_hash_cannot_delete(self):
        item = self.store.upload(PNG, 'x.png', 'a')
        with self.assertRaises(TransferError): self.store.claim(item['code'], 'b')
        with self.assertRaises(TransferError): self.store.acknowledge(item['transferId'], SHA, len(PNG), 'b')
        with self.assertRaises(TransferError): self.store.acknowledge(item['transferId'], '0'*64, len(PNG), 'a')
        self.assertEqual(self.store.claim(item['code'], 'a')[1], PNG)

    def test_wait_for_processing_and_restart(self):
        item = self.store.upload(PNG, 'x.png', 'a', processing_done=False)
        self.assertEqual(self.store.acknowledge(item['transferId'], SHA, len(PNG), 'a')['status'], 'waiting-processing')
        self.store.close()
        self.store = Transfers(self.temp.name)
        self.assertEqual(self.store.claim(item['code'], 'a')[1], PNG)
        self.store.complete_processing(item['transferId'])
        self.assertEqual(self.store.acknowledge(item['transferId'], SHA, len(PNG), 'a')['status'], 'deleted')

    def test_expiry_removes_temporary_file(self):
        self.store.ttl = -1
        item = self.store.upload(PNG, 'x.png', 'a')
        with self.assertRaises(TransferError): self.store.claim(item['code'], 'a')
        self.assertFalse((self.store.directory/(item['transferId']+'.blob')).exists())

    def test_invalid_file(self):
        with self.assertRaises(TransferError): self.store.upload(b'<html>bad</html>', 'x.png', 'a')


class OCRTests(unittest.TestCase):
    def wait_for(self, store, tid, state):
        until = time.monotonic() + 5
        while time.monotonic() < until:
            job = store.ocr_status(tid, 'owner')
            if job['status'] == state:
                return job
            time.sleep(0.01)
        self.fail(f'OCR did not reach {state}: {job}')

    def test_interruption_failure_retry_and_receipt(self):
        def fail_once(data):
            raise ValueError('unreadable')
        with tempfile.TemporaryDirectory() as folder:
            store = Transfers(folder, recognizer=fail_once)
            try:
                tid = store.upload(PNG, 'photo.png', 'owner')['transferId']
                with store.db:
                    store.db.execute("UPDATE ocr_jobs SET status='running' WHERE id=?", (tid,))
            finally:
                store.close()

            store = Transfers(folder, recognizer=fail_once)
            store.start_worker()
            try:
                self.wait_for(store, tid, 'failed')
                with self.assertRaises(TransferError):
                    store.ocr_status(tid, 'other', retry=True)
                self.assertEqual(store.acknowledge(tid, SHA, len(PNG), 'owner')['status'], 'waiting-processing')
                self.assertTrue((store.directory / (tid + '.blob')).exists())
                store.recognizer = lambda data: {'text': 'x + 1'}
                store.ocr_status(tid, 'owner', retry=True)
                job = self.wait_for(store, tid, 'succeeded')
                self.assertEqual(job['result']['text'], 'x + 1')
                self.assertEqual(job['transferState'], 'deleted')
                self.assertFalse((store.directory / (tid + '.blob')).exists())
                second = store.upload(PNG, 'another.png', 'owner')['transferId']
                self.assertEqual(self.wait_for(store, second, 'succeeded')['transferState'], 'pending')
                self.assertTrue((store.directory / (second + '.blob')).exists())
            finally:
                store.close()

    def test_numbered_fallback_keeps_subquestions_and_source_text(self):
        text = '3. 解方程\n（1）x+1=2\n（2）x-1=2\n4. 化简 $x+x$'
        result = recognize_questions({'text': text}, lambda _: {'questions': [{'line': 999, 'title': '无效'}]})
        self.assertEqual(result['text'], text)
        self.assertEqual(result['questionRecognition'], 'fallback')
        self.assertEqual([q['title'] for q in result['questions']], ['解方程', '化简 $x+x$'])
        self.assertEqual(result['questions'][0]['text'], '3. 解方程\n（1）x+1=2\n（2）x-1=2')


class HTTPTests(unittest.TestCase):
    def test_one_photo_has_two_independent_questions(self):
        stem = '如图，AB∥CD，求∠A。'
        second_stem = '分解因式：x²−1。'
        blocks = [{'type': 'text', 'text': stem}, {'type': 'image', 'text': '', 'bbox': [10, 20, 80, 90]},
                  {'type': 'text', 'text': second_stem}]

        class Classifier:
            def split_questions(self, lines):
                if [line['text'] for line in lines] != [stem, '', second_stem]:
                    raise AssertionError('OCR lines must preserve reading order')
                return {'questions': [{'line': 1, 'title': '平行线求角'}, {'line': 3, 'title': '平方差因式分解'}]}

        with tempfile.TemporaryDirectory() as folder:
            server = make_server(('127.0.0.1', 0), folder,
                                 lambda _: {'text': stem + '\n\n' + second_stem, 'blocks': blocks}, Classifier())
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f'http://127.0.0.1:{server.server_port}'
            client = build_opener(HTTPCookieProcessor(CookieJar()))

            def request(path, data=None):
                if isinstance(data, dict):
                    data = json.dumps(data).encode()
                with client.open(Request(base + path, data=data, headers={'X-Math-Request': '1'}), timeout=5) as response:
                    return json.load(response)

            try:
                request('/api/session')
                tid = request('/api/photos', PNG)['transferId']
                request('/api/transfers/acknowledge', {'transferId': tid, 'sha256': SHA, 'byteLength': len(PNG)})
                for _ in range(100):
                    job = request(f'/api/photos/{tid}/ocr')
                    if job['status'] == 'succeeded':
                        break
                    time.sleep(0.02)
                self.assertEqual(job['status'], 'succeeded')
                self.assertEqual(job['transferState'], 'deleted')
                self.assertEqual(job['result']['questionRecognition'], 'ai')
                first, second = job['result']['questions']
                self.assertEqual((first['title'], first['text'], first['hasFigure']), ('平行线求角', stem, True))
                self.assertEqual((second['title'], second['text'], second['hasFigure']),
                                 ('平方差因式分解', second_stem, False))
                request(f'/api/photos/{tid}-2/analysis', {'action': 'edit', 'primary': 'KP-1.1.06'})
                self.assertIsNone(request(f'/api/photos/{tid}/analysis')['analysis'])
                self.assertEqual(request(f'/api/photos/{tid}-2/analysis')['analysis']['primary'], 'KP-1.1.06')
                with self.assertRaises(HTTPError) as missing:
                    request(f'/api/photos/{tid}-3/analysis')
                self.assertEqual(missing.exception.code, 404)
                with server.transfers.lock:
                    owner = server.transfers.db.execute('SELECT session FROM transfers WHERE id=?', (tid,)).fetchone()[0]
                    source, _, matched = server.practice.source(owner, tid + '-2')
                self.assertEqual(source, {'id': 'local-' + SHA + '-2', 'title': '平方差因式分解'})
                self.assertTrue(matched)
                request(f'/api/photos/{tid}/analysis', {'action': 'edit', 'primary': 'KP-2.1.01'})
                analysis = server.practice.analysis
                self.assertEqual(analysis.classroom_summary(owner)['count'], 2)
                store = server.transfers
                store.remove_mistake(owner, source['id'], False)
                review = server.practice.review(owner)
                self.assertEqual([entry['transferId'] for entry in review['initial']], [tid])
                self.assertEqual(analysis.classroom_summary(owner), {
                    'count': 1, 'topics': [{'name': '相交线与平行线', 'count': 1}]})
                store.remove_mistake(owner, 'local-' + SHA, True)
                self.assertIsNone(analysis.classroom_summary(owner))
                self.assertFalse(server.practice.review(owner)['initial'])
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
                server.transfers.close()

    def test_mistake_analysis_matches_real_exams_and_validates_edits(self):
        calls = []

        def classify(text, has_figure, answer, vocabulary):
            calls.append((text, has_figure, answer))
            self.assertIn('KP-2.1.01', vocabulary)
            self.assertIn('由平行线求角', vocabulary)
            return {'primary': 'KP-2.1.01', 'related': [], 'skill': '平方差公式分解因式' if answer else '由平行线求角',
                    'needsReview': True, 'mistakeReason': '核对平行线角关系'}

        with tempfile.TemporaryDirectory() as folder:
            question = {'text': '如图，AB∥CD，求∠A。', 'hasFigure': True}
            server = make_server(('127.0.0.1', 0), folder, lambda _: question, classify)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f'http://127.0.0.1:{server.server_port}'
            first = build_opener(HTTPCookieProcessor(CookieJar()))
            second = build_opener(HTTPCookieProcessor(CookieJar()))

            def request(client, route, payload=None):
                if isinstance(payload, dict):
                    payload = json.dumps(payload).encode()
                with client.open(Request(base + route, data=payload, headers={'X-Math-Request': '1'})) as response:
                    return json.load(response)

            try:
                request(first, '/api/session')
                request(second, '/api/session')
                tid = request(first, '/api/photos', PNG)['transferId']
                for _ in range(100):
                    if request(first, f'/api/photos/{tid}/ocr')['status'] == 'succeeded':
                        break
                    time.sleep(0.02)
                route = f'/api/photos/{tid}/analysis'
                self.assertIsNone(request(first, route)['analysis'])
                with self.assertRaises(HTTPError) as rejected:
                    request(second, route, {})
                self.assertEqual(rejected.exception.code, 404)
                analyzed = request(first, route, {})
                self.assertEqual(analyzed['analysis']['skill'], '由平行线求角')
                self.assertEqual(request(first, route)['analysis']['skill'], '由平行线求角')
                self.assertTrue(analyzed['analysis']['needsReview'])
                self.assertEqual(analyzed['analysis']['mistakeReason'], '')
                self.assertEqual(analyzed['recommendations'][0]['id'], 'zj-2025-02')
                request(first, route, {})
                self.assertEqual(calls, [(question['text'], True, '')])
                reason = request(first, route, {'answer': 'B', 'reanalyze': True})
                self.assertIsNone(reason['analysis']['skill'])
                self.assertEqual(reason['analysis']['mistakeReason'], '核对平行线角关系')
                with self.assertRaises(HTTPError) as invalid:
                    request(first, route, {'action': 'edit', 'primary': 'UNKNOWN'})
                self.assertEqual(invalid.exception.code, 400)
                request(first, route, {'action': 'edit', 'primary': 'KP-1.1.06'})
                with self.assertRaises(HTTPError) as invalid_skill:
                    request(first, route, {'action': 'edit', 'primary': 'KP-1.1.06', 'skill': '由平行线求角'})
                self.assertEqual(invalid_skill.exception.code, 400)
                request(first, route, {'action': 'edit', 'primary': 'KP-1.1.06', 'skill': '平方差公式分解因式'})
                request(first, route, {'action': 'edit', 'primary': 'KP-1.1.06'})
                saved = request(first, route)
                self.assertEqual(saved['analysis']['skill'], '平方差公式分解因式')
                self.assertEqual({q['id'] for q in saved['recommendations'][:2]}, {'zj-2023-hz-03', 'zj-2023-nb-11'})
                self.assertEqual(saved['analysis']['primary'], 'KP-1.1.06')
                self.assertTrue(saved['recommendations'])
                self.assertNotIn('zj-2025-02', [item['id'] for item in saved['recommendations']])
                self.assertEqual(len(calls), 2)
            finally:
                server.shutdown()
                server.server_close()
                thread.join()
                server.transfers.close()

    def test_http_roundtrip_and_session_isolation(self):
        with tempfile.TemporaryDirectory() as folder:
            server = make_server(('127.0.0.1', 0), folder)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = 'http://127.0.0.1:' + str(server.server_port)
            first = build_opener(HTTPCookieProcessor(CookieJar()))
            second = build_opener(HTTPCookieProcessor(CookieJar()))
            def post(client, path, body):
                return json.load(client.open(Request(base+path, data=body, headers={'X-Math-Request':'1','Content-Type':'application/json'})))
            try:
                json.load(first.open(base+'/api/session'))
                json.load(second.open(base+'/api/session'))
                item = post(first, '/api/photos', PNG)
                with self.assertRaises(HTTPError) as e: post(second, '/api/transfers/claim',json.dumps({'code':item['code']}).encode())
                self.assertEqual(e.exception.code,404)
                packet = post(first, '/api/transfers/claim',json.dumps({'code':item['code']}).encode())
                self.assertEqual(base64.b64decode(packet['base64']),PNG)
                ack = json.dumps({'transferId':item['transferId'],'sha256':SHA,'byteLength':len(PNG)}).encode()
                self.assertEqual(post(first,'/api/transfers/acknowledge',ack)['status'],'deleted')
                self.assertFalse((server.transfers.directory/(item['transferId']+'.blob')).exists())
                with self.assertRaises(HTTPError): first.open(Request(base+'/api/photos',data=PNG))
                self.assertIn(b'photo-page.js',first.open(base+'/').read())
            finally:
                server.shutdown();server.server_close();thread.join();server.transfers.close()


if __name__ == '__main__':
    unittest.main()
