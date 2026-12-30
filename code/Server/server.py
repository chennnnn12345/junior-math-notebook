"""Local photo transfer, exam bank and asynchronous OCR service."""
import argparse
import hashlib
from ipaddress import IPv4Address, IPv4Network
import json
import mimetypes
import os
import re
import secrets
import socket
import sqlite3
import subprocess
import threading
import time
import webbrowser
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote
from catalog import Catalog
from cloud_login import CloudLogin
from local_accounts import AccountError, LocalAccounts, valid_token
from ocr_engine import RecognitionError, Recognizer
from mistake_analysis import AnalysisError, DeepSeekClassifier, MistakeAnalysis
from photo_questions import recognize_pair, recognize_questions
from practice import Practice

MAX_IMAGE = 20 * 1024 * 1024
PAIR_MIME = 'application/x-math-photo-pair'
MINI_PHOTO_ROUTE = '/api/photos/mini-upload'
PHONE_POST_ROUTES = {MINI_PHOTO_ROUTE, '/api/account/mini/classroom', '/api/account/mini/login', '/api/account/mini/logout',
                     '/api/account/mini/check', '/api/account/mini/approve'}
ROOT = Path(__file__).resolve().parent
QUESTION_DATABASE = ROOT.parent / 'DateBase' / '题目关系.db'
VOCABULARY = ROOT.parents[1] / '知识点体系' / '知识点词表_v0.csv'
PHOTO_QUESTION_ID = r'[0-9a-f]{32}(?:-(?:[2-9]|[1-9][0-9]))?'
ANALYSIS_ROUTE = re.compile(rf'/api/photos/({PHOTO_QUESTION_ID})/analysis')
PRACTICE_ROUTE = re.compile(rf'/api/practice/({PHOTO_QUESTION_ID}|bank)/(zj-20\d{{2}}-(?:[a-z]{{2}}-)?\d{{2}})')
PRIVATE_NETWORKS = tuple(IPv4Network(network) for network in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))


class TransferError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


class DesktopHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = os.name != 'nt'

    def server_bind(self):
        if os.name == 'nt':
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class Transfers:
    def __init__(self, directory, ttl=86400, recognizer=None, splitter=None):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.ttl = ttl
        self.lock = threading.RLock()
        self.db = sqlite3.connect(self.directory / 'transfers.sqlite3', check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.recognizer = recognizer
        self.splitter = splitter
        self.wake = threading.Event()
        self.stopping = threading.Event()
        self.worker = None
        self.auto_analysis = None
        self.analysis_worker = None
        self.analysis_wake = threading.Event()
        self.db.execute('''CREATE TABLE IF NOT EXISTS transfers (
          id TEXT PRIMARY KEY, code TEXT UNIQUE, session TEXT, name TEXT, mime TEXT,
          sha TEXT, size INTEGER, expires REAL, processing_done INTEGER,
          acknowledged INTEGER DEFAULT 0, state TEXT DEFAULT 'pending')''')
        self.db.execute('''CREATE TABLE IF NOT EXISTS ocr_jobs (
            id TEXT PRIMARY KEY, status TEXT NOT NULL, result TEXT, error TEXT)''')
        self.db.execute('CREATE TABLE IF NOT EXISTS mistake_analysis (id TEXT PRIMARY KEY, result TEXT NOT NULL)')
        # Transfer state "deleted" only means the temporary image was collected.
        # A separate marker hides one question, or a whole receipt (even before OCR finishes).
        self.db.execute('CREATE TABLE IF NOT EXISTS removed_mistakes (id TEXT NOT NULL PRIMARY KEY)')
        self.db.execute("""CREATE VIEW IF NOT EXISTS active_mistakes AS
            SELECT rowid AS saved_order, id, result FROM mistake_analysis WHERE id NOT IN (SELECT id FROM removed_mistakes)
            AND substr(id,1,32)||'-*' NOT IN (SELECT id FROM removed_mistakes)""")
        self.db.execute('CREATE TABLE IF NOT EXISTS analysis_queue (id TEXT PRIMARY KEY, error TEXT)')
        if not self.db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'").fetchone():
            self.db.execute('CREATE TABLE sessions (token TEXT PRIMARY KEY)')
            self.db.execute('INSERT OR IGNORE INTO sessions SELECT DISTINCT session FROM transfers WHERE session IS NOT NULL')
        self.db.commit()

    def start_worker(self):
        if self.recognizer:
            with self.db:
                self.db.execute("UPDATE ocr_jobs SET status='queued' WHERE status IN ('running','organizing')")
            self.worker = threading.Thread(target=self.process_jobs, name='photo-ocr', daemon=True)
            self.worker.start()
        if self.auto_analysis:
            self.analysis_worker = threading.Thread(target=self.process_analysis, name='photo-analysis', daemon=True)
            self.analysis_worker.start()

    def close(self):
        self.stopping.set()
        self.wake.set()
        self.analysis_wake.set()
        if self.worker:
            self.worker.join()
        if self.analysis_worker:
            self.analysis_worker.join()
        self.db.close()

    def process_analysis(self):
        # One durable queue per desktop. Do not block the GPU worker on per-question requests.
        while not self.stopping.is_set():
            self.analysis_wake.clear()
            with self.lock:
                item = self.db.execute("""
                    SELECT q.id, t.session FROM analysis_queue q
                    JOIN transfers t ON t.id=substr(q.id,1,32)
                    WHERE q.error IS NULL AND t.acknowledged=1 AND t.state<>'expired'
                    ORDER BY q.rowid LIMIT 1
                """).fetchone()
            if not item:
                self.analysis_wake.wait(30)
                continue
            error = None
            try:
                self.auto_analysis.save(item['id'], item['session'], {})
            except AnalysisError as exc:
                error = str(exc)
            except Exception as exc:
                print(f'Automatic analysis failed: {type(exc).__name__}', flush=True)
                error = '自动分析未完成，请手动重试。'
            with self.lock, self.db:
                if error:
                    self.db.execute('UPDATE analysis_queue SET error=? WHERE id=?', (error, item['id']))
                else:
                    self.db.execute('DELETE FROM analysis_queue WHERE id=?', (item['id'],))

    def process_jobs(self):
        while not self.stopping.is_set():
            self.wake.clear()
            self.cleanup()
            with self.lock, self.db:
                job = self.db.execute("""SELECT j.id, t.mime FROM ocr_jobs j JOIN transfers t ON t.id=j.id
                    WHERE j.status='queued' AND t.state='pending' ORDER BY j.rowid LIMIT 1""").fetchone()
                if job:
                    self.db.execute("UPDATE ocr_jobs SET status='running' WHERE id=?", (job['id'],))
            if not job:
                self.wake.wait(30)
                continue
            job_id = job['id']
            try:
                source = (self.directory / (job_id + '.blob')).read_bytes()
                answer = None
                if job['mime'] == PAIR_MIME:
                    boundary = 4 + int.from_bytes(source[:4], 'big')
                    ocr = self.recognizer(source[4:boundary])
                    answer = self.recognizer(source[boundary:])
                else:
                    ocr = self.recognizer(source)
                if self.splitter:
                    with self.lock, self.db:
                        self.db.execute("UPDATE ocr_jobs SET status='organizing' WHERE id=?", (job_id,))
                parsed = (recognize_pair(ocr, answer, self.splitter) if answer is not None
                          else recognize_questions(ocr, self.splitter))
                result = json.dumps(parsed, ensure_ascii=False)
            except Exception as exc:
                error = str(exc) if isinstance(exc, RecognitionError) else '识别失败，请检查 GPU 和模型后重试。'
                print(f'OCR failed: {type(exc).__name__}', flush=True)
                with self.lock, self.db:
                    self.db.execute("UPDATE ocr_jobs SET status='failed', error=? WHERE id=?", (error, job_id))
                continue
            with self.lock, self.db:
                updated = self.db.execute("""UPDATE ocr_jobs SET status='succeeded', result=?
                    WHERE id=? AND status IN ('running','organizing')""", (result, job_id))
                if updated.rowcount:
                    self.db.execute('UPDATE transfers SET processing_done=1 WHERE id=?', (job_id,))
                    if self.auto_analysis:
                        for q in parsed['questions']:
                            if q['text'] and (q['answer'] or q['steps']) and not q['separationNeedsReview']:
                                key = job_id if q['number'] == 1 else f"{job_id}-{q['number']}"
                                if self.is_removed(key):
                                    continue
                                self.db.execute('INSERT OR IGNORE INTO analysis_queue(id) VALUES (?)', (key,))
                        self.analysis_wake.set()

    def is_removed(self, key):
        return self.db.execute('SELECT 1 FROM removed_mistakes WHERE id IN (?,?)',
                               (key, key[:32] + '-*')).fetchone() is not None

    def remove_mistake(self, session, mistake_id, whole_photo, receipt=None):
        if not isinstance(mistake_id, str) or type(whole_photo) is not bool:
            raise TransferError('错题信息无效。')
        match = re.fullmatch(r'local-([a-f0-9]{64})(-[2-9]|-[1-9][0-9])?', mistake_id)
        if not match or (receipt is not None and (not isinstance(receipt, str) or not re.fullmatch('[a-f0-9]{32}', receipt))):
            raise TransferError('错题编号无效。')
        # IndexedDB groups repeated receipts by owner and hash. Limit the markers
        # to current receipts so a later re-import can start fresh.
        with self.lock, self.db:
            photos = self.db.execute('''SELECT id FROM transfers WHERE session=? AND sha=?
                                        AND (acknowledged=1 OR id=?)''', (session, match[1], receipt)).fetchall()
            for photo in photos:
                key = photo['id'] + ('-*' if whole_photo else (match[2] or ''))
                self.db.execute('INSERT OR IGNORE INTO removed_mistakes VALUES (?)', (key,))
                if whole_photo:
                    self.db.execute('DELETE FROM analysis_queue WHERE substr(id,1,32)=?', (photo['id'],))
                else:
                    self.db.execute('DELETE FROM analysis_queue WHERE id=?', (key,))
        return {'removed': True}

    def ocr_status(self, transfer_id, session, retry=False, include_analysis=False):
        self.cleanup()
        with self.lock, self.db:
            row = self.db.execute("""SELECT t.state,j.status,j.result,j.error FROM transfers t
                LEFT JOIN ocr_jobs j ON j.id=t.id WHERE t.id=? AND t.session=?""", (transfer_id, session)).fetchone()
            if not row:
                raise TransferError('找不到此照片。', 404)
            if row['state'] == 'expired':
                raise TransferError('临时照片已过期，请重新上传。', 410)
            status = row['status'] or 'unavailable'
            if retry and status == 'failed':
                if not self.recognizer:
                    raise TransferError('请使用启用 OCR 的服务重试。', 503)
                self.db.execute("UPDATE ocr_jobs SET status='queued', error=NULL WHERE id=?", (transfer_id,))
                self.wake.set()
                status = 'queued'
            result = json.loads(row['result']) if row['result'] else None
            if include_analysis and result:
                for q in result.get('questions', []):
                    key = transfer_id if q['number'] == 1 else f"{transfer_id}-{q['number']}"
                    saved = self.db.execute('SELECT result FROM active_mistakes WHERE id=?', (key,)).fetchone()
                    queued = self.db.execute('SELECT error FROM analysis_queue WHERE id=?', (key,)).fetchone()
                    if saved:
                        q['analysis'] = json.loads(saved['result'])
                    elif queued:
                        if queued['error'] or not self.auto_analysis:
                            q['analysisError'] = queued['error'] or 'AI 分析未启用'
                        else:
                            q['analysisPending'] = True
            return {'status': status, 'transferState': row['state'],
                    'error': row['error'] if status == 'failed' else None, 'result': result}

    def cleanup(self):
        with self.lock, self.db:
            for row in self.db.execute("SELECT id FROM transfers WHERE acknowledged=1 AND processing_done=1 AND state='pending'").fetchall():
                try:
                    (self.directory / (row['id'] + '.blob')).unlink(missing_ok=True)
                except PermissionError:
                    continue
                self.db.execute("UPDATE transfers SET state='deleted' WHERE id=?", (row['id'],))
            for row in self.db.execute("SELECT * FROM transfers WHERE expires < ? AND state NOT IN ('deleted','expired')", (time.time(),)).fetchall():
                try:
                    (self.directory / (row['id'] + '.blob')).unlink(missing_ok=True)
                except PermissionError:
                    continue
                self.db.execute('DELETE FROM ocr_jobs WHERE id=?', (row['id'],))
                self.db.execute('DELETE FROM analysis_queue WHERE substr(id,1,32)=?', (row['id'],))
                self.db.execute('DELETE FROM mistake_analysis WHERE id=? OR id GLOB ?',
                                (row['id'], row['id'] + '-*'))
                self.db.execute("UPDATE transfers SET state='expired' WHERE id=?", (row['id'],))

    @staticmethod
    def image_mime(data):
        if not data or len(data) > MAX_IMAGE:
            raise TransferError('请选择不超过 20 MB 的图片。', 413)
        if data.startswith(b'\x89PNG\r\n\x1a\n'):
            mime = 'image/png'
        elif data.startswith(b'\xff\xd8\xff'):
            mime = 'image/jpeg'
        elif data[:4] == b'RIFF' and data[8:12] == b'WEBP':
            mime = 'image/webp'
        else:
            raise TransferError('只支持 JPG、PNG 和 WebP 图片。')
        return mime

    def upload(self, data, name, session, processing_done=True, *, request_id=None, paired=False):
        if paired:
            if not self.recognizer:
                raise TransferError('请先启动电脑端识别服务。', 503)
            # Both originals share one acknowledgement, retry and cleanup lifecycle.
            boundary = 4 + int.from_bytes(data[:4], 'big')
            self.image_mime(data[4:boundary])
            self.image_mime(data[boundary:])
            if data[4:boundary] == data[boundary:]:
                raise TransferError('原题和答题纸不能是同一张图片。')
            mime = PAIR_MIME
            name = name or '原题与答题纸'
        else:
            mime = self.image_mime(data)
        digest = hashlib.sha256(data).hexdigest()
        transfer_id = (hashlib.sha256(f'{session}:{request_id}'.encode()).hexdigest()[:32]
                       if request_id else secrets.token_hex(16))
        if not name:
            extension = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp'}[mime]
            name = f'错题-{transfer_id[:8]}.{extension}'
        self.cleanup()
        with self.lock, self.db:
            if request_id:
                previous = self.db.execute('SELECT * FROM transfers WHERE id=?', (transfer_id,)).fetchone()
                if previous:
                    if previous['session'] != session or previous['sha'] != digest:
                        raise TransferError('上传编号已被使用，请重新选择照片。', 409)
                    if previous['state'] == 'expired' or previous['expires'] <= time.time():
                        raise TransferError('取件码已过期，请重新选择照片上传。', 410)
                    return {'transferId': transfer_id, 'code': previous['code'], 'expiresAt': previous['expires']}
            count = self.db.execute("SELECT count(*) FROM transfers WHERE session=? AND state='pending'", (session,)).fetchone()[0]
            if count >= 30:
                raise TransferError('当前会话待接收照片已达 30 张，请先接收。', 429)
            for _ in range(100):
                code = str(secrets.randbelow(1000000)).zfill(6)
                if not self.db.execute('SELECT 1 FROM transfers WHERE code=?', (code,)).fetchone():
                    break
            else:
                raise TransferError('取件码暂时不可用，请重试。', 503)
            path = self.directory / (transfer_id + '.blob')
            path.write_bytes(data)
            try:
                expires = time.time() + self.ttl
                self.db.execute('''INSERT INTO transfers
                  (id,code,session,name,mime,sha,size,expires,processing_done)
                  VALUES (?,?,?,?,?,?,?,?,?)''',
                  (transfer_id, code, session, str(name)[:200], mime, digest, len(data), expires,
                   int(processing_done and not self.recognizer)))
                if self.recognizer:
                    self.db.execute("INSERT INTO ocr_jobs(id,status) VALUES (?,'queued')", (transfer_id,))
                    self.wake.set()
            except Exception:
                path.unlink(missing_ok=True)
                raise
            return {'transferId': transfer_id, 'code': code, 'expiresAt': expires}

    def claim(self, code, session):
        self.cleanup()
        with self.lock:
            row = self.db.execute("SELECT * FROM transfers WHERE code=? AND session=? AND state='pending'", (code, session)).fetchone()
            if not row or row['mime'] == PAIR_MIME:
                raise TransferError('取件码不可用、已过期或不属于当前会话。', 404)
            data = (self.directory / (row['id'] + '.blob')).read_bytes()
            return dict(row), data

    def acknowledge(self, transfer_id, sha, size, session):
        self.cleanup()
        with self.lock, self.db:
            row = self.db.execute('SELECT * FROM transfers WHERE id=? AND session=?', (transfer_id, session)).fetchone()
            if not row:
                raise TransferError('照片不存在或不属于当前会话。', 404)
            if sha != row['sha'] or type(size) is not int or size != row['size']:
                raise TransferError('校验值或文件大小不匹配，未删除原图。', 409)
            if row['state'] == 'expired':
                raise TransferError('临时照片已按保存期限过期。', 410)
            if row['state'] == 'deleted':
                return {'status': 'deleted'}
            self.db.execute('UPDATE transfers SET acknowledged=1 WHERE id=?', (transfer_id,))
            self.analysis_wake.set()
            if not row['processing_done']:
                return {'status': 'waiting-processing'}
            # The physical temporary file is removed before reporting success.
            (self.directory / (transfer_id + '.blob')).unlink(missing_ok=True)
            self.db.execute("UPDATE transfers SET state='deleted' WHERE id=?", (transfer_id,))
            return {'status': 'deleted'}

    def complete_processing(self, transfer_id):
        """Complete an external processing hold on a legacy transfer."""
        with self.lock, self.db:
            self.db.execute('''UPDATE transfers SET processing_done=1 WHERE id=?
                AND NOT EXISTS (SELECT 1 FROM ocr_jobs WHERE id=transfers.id)''', (transfer_id,))


def make_server(address, directory, recognizer=None, classifier=None, *, local_accounts=False, lan_address=None,
                cloud_login=None, classroom_demo=False):
    if classroom_demo and (cloud_login or lan_address):
        raise ValueError('Classroom demo requires a separate loopback server.')
    local_accounts = local_accounts or classroom_demo or cloud_login is not None
    if local_accounts and address[0] != '127.0.0.1':
        raise ValueError('Local test accounts require a loopback-only server.')
    if lan_address and (not local_accounts or not any(IPv4Address(lan_address) in network for network in PRIVATE_NETWORKS)):
        raise ValueError('Phone debugging requires local accounts and a private IPv4 address.')
    if lan_address and cloud_login:
        raise ValueError('Use separate cloud and LAN test modes.')
    if classroom_demo:
        directory = Path(directory) / 'classroom-demo'
    store = Transfers(directory, recognizer=recognizer, splitter=getattr(classifier, 'split_questions', None))
    accounts = LocalAccounts(store) if local_accounts else None
    web_channel, account_cookie = 'web', 'math_account'
    if cloud_login:
        web_channel, account_cookie = 'web-cloud', 'math_cloud_account'
    elif classroom_demo:
        web_channel, account_cookie = 'web-demo', 'math_classroom_demo_account'
    attempts = {}
    password_attempts = []
    state_lock = threading.Lock()
    frontend = ROOT.parent / 'Wed'
    catalog = Catalog(QUESTION_DATABASE)
    with catalog.connection() as db:
        exam_index = catalog.questions(db)
    analysis = MistakeAnalysis(store, exam_index, VOCABULARY, classifier)
    if classifier:
        store.auto_analysis = analysis
    practice = Practice(store, analysis, catalog)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass  # Do not log photo names, session cookies, or pickup codes.

        def send_json(self, data, status=200, cookie=None, *, cookies=()):
            payload = json.dumps(data, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store')
            if cookie:
                self.send_header('Set-Cookie', f'math_session={cookie}; HttpOnly; SameSite=Strict; Path=/')
            for name, value, lifetime in cookies:
                self.send_header(
                    'Set-Cookie', f'{name}={value}; Max-Age={lifetime}; HttpOnly; SameSite=Strict; Path=/')
            self.end_headers()
            self.wfile.write(payload)

        def cookie_value(self, name):
            cookie = SimpleCookie()
            try:
                cookie.load(self.headers.get('Cookie', ''))
                return cookie[name].value
            except (KeyError, ValueError, CookieError):
                return None

        def web_account(self):
            return accounts.session(self.cookie_value(account_cookie), web_channel)

        def send_web_session(self, user_id, token, role, *cookies):
            self.end_web_session()
            self.send_json({'status': 'authenticated', 'userId': user_id, 'role': role},
                           cookies=((account_cookie, token, accounts.session_ttl), *cookies))

        def practice_owner(self):
            if not accounts:
                raise AccountError('请使用学生账号登录后进行练习。', 403)
            account = self.web_account()
            if account['role'] != 'student':
                raise AccountError('请使用学生账号进行练习。', 403)
            return account['user_id']

        def session(self):
            if accounts:
                try:
                    return self.web_account()['user_id']
                except AccountError as exc:
                    raise TransferError(str(exc), exc.status) from exc
            value = self.cookie_value('math_session')
            with store.lock:
                if not store.db.execute('SELECT 1 FROM sessions WHERE token=?', (value,)).fetchone():
                    raise TransferError('请先刷新网页，建立本机演示会话。', 401)
            return value

        def mini_token(self):
            authorization = self.headers.get('Authorization', '')
            return authorization.removeprefix('Bearer ') if authorization.startswith('Bearer ') else None

        def end_web_session(self):
            previous = self.cookie_value(account_cookie)
            accounts.logout(previous, web_channel)
            if cloud_login and valid_token(previous):
                try:
                    cloud_login.revoke_classroom(previous)
                except AccountError:
                    pass  # Local logout remains effective when the gateway is offline.

        def classroom_request(self, actor, packet):
            if cloud_login:
                return cloud_login.classroom(self.cookie_value(account_cookie), packet)
            try:
                process = subprocess.run(
                    ['node', str(ROOT / 'classroom-local.cjs'), str(store.directory / 'classroom.sqlite3')],
                    input=json.dumps({'actor': actor, 'input': packet}), capture_output=True,
                    encoding='utf-8', timeout=10, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            except (OSError, subprocess.TimeoutExpired) as exc:
                raise AccountError('班级服务未启动，请检查 Node.js 22.13+ 后重试。', 503) from exc
            if process.returncode:
                raise AccountError('班级服务暂不可用，请检查本机 Node.js 版本和数据库。', 503)
            result = json.loads(process.stdout)
            if 'error' in result:
                raise AccountError(result['error'], result['status'])
            return result

        def class_graph(self, account):
            return self.classroom_request(account['user_id'], {
                'role': account['role'], 'action': 'readGraph'
            })['classGraph']

        def record_class_practice(self, owner, question, correct, checked_at):
            try:
                result = self.classroom_request(owner, {
                    'role': 'student', 'action': 'recordPractice', 'questionId': question['id'],
                    'point': question['primary']['code'], 'skill': question.get('skill') or None,
                    'correct': correct, 'checkedAt': checked_at
                })
                return 'recorded' if result['recorded'] else 'no-class'
            except AccountError:
                return 'unavailable'

        def account_post(self, route, packet):
            if classroom_demo:
                if route == '/api/account/web/demo-login':
                    user_id, token, role = accounts.sign_in_for_test(packet.get('profile'), channel=web_channel)
                    self.end_web_session()
                    self.send_json({'status': 'authenticated', 'userId': user_id, 'role': role},
                                   cookies=((account_cookie, token, accounts.session_ttl),))
                    return
                if route not in ('/api/account/web/classroom', '/api/account/web/logout'):
                    raise AccountError('请在演示网页选择测试账号。', 404)
            if cloud_login and route.startswith('/api/account/mini/'):
                raise AccountError('小程序云端登录请通过微信云函数。', 404)
            mini_token = self.mini_token()
            code = packet.get('code')
            if route in ('/api/account/web/classroom', '/api/account/mini/classroom'):
                if packet.get('action') in ('readGraph', 'writeGraph'):
                    raise AccountError('请从电脑网页打开班级导图。', 403)
                if packet.get('action') == 'recordPractice':
                    raise AccountError('请从电脑网页的真题或练习页面记录作答。', 403)
                if '/mini/' in route:
                    actor = accounts.user(mini_token, 'mini')
                else:
                    account = self.web_account()
                    actor = account['user_id']
                    if packet.get('role') not in (None, account['role']):
                        raise AccountError('当前会话的身份与请求不符。', 403)
                    packet['role'] = account['role']
                packet.pop('snapshot', None)
                if packet.get('action') == 'shareSummary':
                    snapshot = analysis.classroom_summary(actor)
                    if snapshot:
                        packet['snapshot'] = snapshot
                    else:
                        # Updating the last shared item must not leave a stale snapshot behind.
                        room = self.classroom_request(actor, {'role': 'student', 'action': 'view'}).get('room')
                        if not room or not room.get('me', {}).get('snapshot'):
                            raise AnalysisError('还没有可分享的记录。请核对并保存错题的主知识点。', 409)
                        packet['action'] = 'revokeSummary'
                self.send_json(self.classroom_request(actor, packet))
            elif route == '/api/account/mini/login':
                user_id, token, _ = accounts.sign_in_for_test(packet.get('profile'))
                self.send_json({'userId': user_id, 'token': token})
            elif route == '/api/account/mini/session':
                self.send_json({'userId': accounts.user(mini_token, 'mini')})
            elif route == '/api/account/mini/logout':
                accounts.logout(mini_token, 'mini')
                self.send_json({'ok': True})
            elif route in ('/api/account/mini/check', '/api/account/mini/approve'):
                self.send_json(accounts.approve(code, mini_token, confirm=route.endswith('/approve'), role=packet.get('role', 'student')))
            elif route == '/api/account/web/begin':
                browser = self.cookie_value('math_login_browser')
                if cloud_login:
                    if not valid_token(browser):
                        browser = secrets.token_urlsafe(32)
                    challenge = cloud_login.begin(browser)
                else:
                    browser, code, expires_at = accounts.begin(browser)
                    challenge = {'code': code, 'expiresAt': expires_at}
                    phone = self.server.phone_listener
                    if phone:
                        host, port = phone.server_address
                        challenge['phoneSetup'] = f'MATH-LAN:{host}:{port}:{phone.phone_key}'
                self.send_json(challenge, cookies=(('math_login_browser', browser, 3600),))
            elif cloud_login and route in ('/api/account/web/password-login', '/api/account/web/register'):
                with state_lock:
                    now = time.monotonic()
                    password_attempts[:] = [stamp for stamp in password_attempts if stamp > now - 60]
                    if len(password_attempts) >= 20:
                        raise AccountError('尝试过于频繁，请一分钟后再试。', 429)
                    password_attempts.append(now)
                browser = self.cookie_value('math_login_browser')
                if not valid_token(browser):
                    browser = secrets.token_urlsafe(32)
                token = secrets.token_urlsafe(32)
                user_id, role = cloud_login.password_login(
                    browser, token, packet.get('username'), packet.get('password'), packet.get('role'),
                    register=route.endswith('/register'))
                accounts.start_cloud_session(user_id, token, role)
                self.send_web_session(user_id, token, role, ('math_login_browser', browser, 3600))
            elif cloud_login and route in (
                '/api/account/web/details', '/api/account/web/set-password', '/api/account/web/dismiss-prompt',
                '/api/account/web/bind/begin', '/api/account/web/bind/finish',
            ):
                self.web_account()
                token = self.cookie_value(account_cookie)
                if route.endswith('/bind/begin'):
                    browser = self.cookie_value('math_login_browser')
                    if not valid_token(browser):
                        browser = secrets.token_urlsafe(32)
                    result = cloud_login.manage_account('beginBinding', token, browser=browser)
                    self.send_json(result, cookies=(('math_login_browser', browser, 3600),))
                elif route.endswith('/bind/finish'):
                    browser = self.cookie_value('math_login_browser') or ''
                    self.send_json(cloud_login.manage_account('finishBinding', token, browser=browser, code=code))
                elif route.endswith('/set-password'):
                    self.send_json(cloud_login.manage_account(
                        'setPassword', token, username=packet.get('username'), password=packet.get('password')))
                else:
                    action = 'accountDetails' if route.endswith('/details') else 'dismissPrompt'
                    self.send_json(cloud_login.manage_account(action, token))
            elif route == '/api/account/web/redeem':
                browser = self.cookie_value('math_login_browser')
                if cloud_login:
                    token = secrets.token_urlsafe(32)
                    grant = cloud_login.redeem(browser, code, token)
                    result = None
                    if grant:
                        user_id, role = grant
                        result = user_id, accounts.start_cloud_session(user_id, token, role), role
                else:
                    result = accounts.redeem(code, browser)
                if result is None:
                    self.send_json({'status': 'pending'})
                    return
                self.send_web_session(*result)
            elif route == '/api/account/web/logout':
                self.end_web_session()
                cookies = [(account_cookie, '', 0)]
                if not classroom_demo:
                    cookies.append(('math_login_browser', '', 0))
                self.send_json({'ok': True}, cookies=cookies)
            else:
                self.send_json({'error': '接口不存在。'}, 404)

        def do_GET(self):
            if getattr(self.server, 'phone_key', None):
                self.send_json({'error': '此地址仅用于小程序联调。'}, 404)
                return
            if self.headers.get('Host') not in {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}:
                self.send_json({'error': '仅支持本机地址。'}, 403)
                return
            route = urlsplit(self.path).path
            if route == '/api/account':
                if not accounts:
                    self.send_json({'enabled': False})
                    return
                result = {'enabled': True, 'userId': None}
                try:
                    account = self.web_account()
                except AccountError:
                    pass
                else:
                    role = account['role']
                    result.update(userId=account['user_id'], role=role)
                if cloud_login:
                    result['mode'] = 'cloud'
                elif classroom_demo:
                    result['mode'] = 'classroom-demo'
                self.send_json(result)
                return
            if route == '/api/session':
                if accounts:
                    try:
                        self.send_json({'userId': self.session(), 'mode': 'local-accounts'})
                    except TransferError as exc:
                        self.send_json({'error': str(exc)}, exc.status)
                    return
                try:
                    token = self.session()
                except TransferError:
                    token = secrets.token_urlsafe(32)
                    with store.lock, store.db:
                        store.db.execute('INSERT INTO sessions VALUES (?)', (token,))
                self.send_json({'userId': hashlib.sha256(token.encode()).hexdigest(), 'mode': 'local-demo'}, cookie=token)
                return
            job = re.fullmatch(r'/api/photos/([0-9a-f]{32})/ocr', route)
            if job:
                try:
                    self.send_json(store.ocr_status(job[1], self.session(), include_analysis=True))
                except TransferError as exc:
                    self.send_json({'error': str(exc)}, exc.status)
                return
            match = ANALYSIS_ROUTE.fullmatch(route)
            if match:
                try:
                    self.send_json(analysis.view(*analysis.get(match[1], self.session())))
                except (TransferError, AnalysisError) as exc:
                    self.send_json({'error': str(exc)}, exc.status)
                return
            training = PRACTICE_ROUTE.fullmatch(route)
            if training or route == '/api/review':
                try:
                    owner = self.practice_owner()
                    self.send_json(practice.view(owner, *training.groups()) if training else practice.review(owner))
                except (TransferError, AnalysisError, AccountError) as exc:
                    self.send_json({'error': str(exc)}, exc.status)
                return
            if route == '/api/knowledge-map':
                account = None
                if accounts and self.cookie_value(account_cookie):
                    try:
                        account = self.web_account()
                    except AccountError:
                        pass  # Without a valid session, only the public graph is available.
                try:
                    classroom = self.class_graph(account) if account is not None else None
                    with catalog.connection() as db:
                        result = catalog.graph(db, classroom)
                        result['questions'] = catalog.questions(db)
                    if classroom is not None:
                        catalog.apply_graph_labels(result, result['questions'])
                        if account['role'] == 'teacher':
                            result['classPractice'] = classroom.get('practice')
                    result['canEditGraph'] = classroom is not None and account['role'] == 'teacher'
                    if not result['canEditGraph']:
                        result.pop('deletedPoints')
                    self.send_json(result)
                except AccountError as exc:
                    self.send_json({'error': str(exc)}, exc.status)
                except sqlite3.Error:
                    self.send_json({'error': '暂时无法读取公共导图，请稍后重试。'}, 503)
                return
            if route == '/api/exams':
                with catalog.connection() as db:
                    self.send_json({'questions': catalog.questions(db)})
                return
            exam = re.fullmatch(r'/api/exams/(zj-20\d{2}-(?:[a-z]{2}-)?\d{2})', route)
            if exam:
                with catalog.connection() as db:
                    items = catalog.questions(db, exam[1])
                self.send_json(items[0] if items else {'error': '题目不存在。'}, 200 if items else 404)
                return
            asset = re.fullmatch(r'/api/exams/assets/([0-9a-f]{24}\.(?:png|jpg))', route)
            if asset:
                with catalog.connection() as db:
                    row = db.execute('SELECT 图片 FROM 题图资源 WHERE 文件名=?', (asset[1],)).fetchone()
                    data = row[0] if row else None
                if data is None:
                    self.send_json({'error': '题图不存在。'}, 404)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'image/png' if asset[1].endswith('.png') else 'image/jpeg')
                self.send_header('Content-Length', str(len(data)))
                self.send_header('Cache-Control', 'private, max-age=86400')
                self.end_headers()
                self.wfile.write(data)
                return
            if route.startswith('/api/'):
                self.send_json({'error': '接口不存在。'}, 404)
                return
            path = (frontend / unquote(route).lstrip('/')).resolve() if route != '/' else frontend / 'index.html'
            if not path.is_relative_to(frontend.resolve()) or not path.is_file() or path.suffix not in {'.html', '.js', '.css'}:
                self.send_json({'error': '文件不存在。'}, 404)
                return
            payload = path.read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', (mimetypes.guess_type(path)[0] or 'application/octet-stream') + '; charset=utf-8')
            self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self):
            body_read = False
            try:
                route = urlsplit(self.path).path
                host = self.headers.get('Host', '')
                phone_key = getattr(self.server, 'phone_key', None)
                if phone_key:
                    if route not in PHONE_POST_ROUTES:
                        raise TransferError('此地址仅用于小程序联调。', 404)
                    supplied_key = self.headers.get('X-Math-Lan-Key', '').encode('latin-1')
                    if host != f'{self.server.server_address[0]}:{self.server.server_port}' or not secrets.compare_digest(supplied_key, phone_key.encode('ascii')):
                        raise TransferError('手机调试凭证无效，请重新获取手机联调码。', 403)
                elif host not in {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}:
                    raise TransferError('仅支持本机地址。', 403)
                # Custom header prevents cross-origin forms from using local sessions.
                if self.headers.get('X-Math-Request') != '1':
                    raise TransferError('请求来源无效。', 403)
                origin = self.headers.get('Origin')
                if origin and origin != 'http://' + host:
                    raise TransferError('请求来源不匹配。', 403)
                account_route = accounts and route.startswith('/api/account/')
                mini_photo = route == MINI_PHOTO_ROUTE
                request_id = None
                if mini_photo:
                    if not accounts or cloud_login:
                        raise TransferError('请在电脑上启动支持小程序上传的本机联调服务。', 404)
                    session = accounts.user(self.mini_token(), 'mini')
                    request_id = self.headers.get('X-Photo-Request-Id', '')
                    if not re.fullmatch(r'[a-z0-9-]{16,64}', request_id):
                        raise TransferError('上传编号无效，请重新选择照片。')
                else:
                    session = None if account_route else self.session()
                length = int(self.headers.get('Content-Length', '0'))
                limit = MAX_IMAGE if route == '/api/photos' or mini_photo else (8192 if route.endswith('/classroom') else 2048)
                if route == '/api/photos/pair':
                    limit = 4 + 2 * MAX_IMAGE
                if ANALYSIS_ROUTE.fullmatch(route):
                    limit = 160 * 1024  # Multiline OCR, including JSON-escaped CJK characters.
                if length <= 0 or length > limit:
                    raise TransferError('请求大小超出限制。', 413)
                body = self.rfile.read(length)
                body_read = True
                if len(body) != length:
                    raise TransferError('上传未完成。')
                if route == '/api/photos/pair':
                    self.send_json(store.upload(body, '原题与答题纸', session, paired=True), 201)
                    return
                if route == '/api/photos' or mini_photo:
                    name = None if mini_photo else unquote(self.headers.get('X-File-Name', 'photo'))
                    result = store.upload(body, name, session, request_id=request_id)
                    self.send_json(result, 201)
                    return
                packet = json.loads(body)
                if not isinstance(packet, dict):
                    raise TransferError('请求格式不正确。')
                if route == '/api/knowledge-map':
                    account = self.web_account() if accounts else None
                    if account is None or account['role'] != 'teacher':
                        raise AccountError('只有本班老师可以编辑班级导图。', 403)
                    classroom = self.class_graph(account)
                    if classroom is None:
                        raise AccountError('请先创建班级。', 409)
                    try:
                        with catalog.connection() as db:
                            change = catalog.graph_change(db, classroom, packet)
                    except sqlite3.Error as exc:
                        raise AccountError('暂时无法读取公共导图，请稍后重试。', 503) from exc
                    result = self.classroom_request(account['user_id'], {
                        'role': account['role'], 'action': 'writeGraph',
                        'version': classroom['version'], 'change': change
                    })
                    self.send_json(result)
                    return
                if account_route:
                    self.account_post(route, packet)
                    return
                if route == '/api/mistakes/remove':
                    owner_id = session if accounts else hashlib.sha256(session.encode()).hexdigest()
                    if packet.get('ownerId') != owner_id:
                        raise TransferError('当前账号已变化，请刷新后重试。', 409)
                    self.send_json(store.remove_mistake(session, packet.get('mistakeId'), packet.get('wholePhoto'),
                                                         packet.get('transferId')))
                elif route == '/api/transfers/inbox':
                    store.cleanup()
                    with store.lock:
                        rows = store.db.execute("""SELECT name, size, code FROM transfers
                            WHERE session=? AND state='pending' AND acknowledged=0 AND expires>? AND mime<>?
                            ORDER BY rowid DESC LIMIT 30""", (session, time.time(), PAIR_MIME)).fetchall()
                    owner_id = session if accounts else hashlib.sha256(session.encode()).hexdigest()
                    result = {'ownerId': owner_id, 'photos': [dict(row) for row in rows]}
                    if cloud_login:
                        try:
                            remote = cloud_login.photos(self.cookie_value(account_cookie), op='list')
                            if not isinstance(remote.get('photos'), list):
                                raise AccountError('云端题图收件箱尚未就绪。', 502)
                            result['photos'].extend(remote['photos'])
                        except AccountError as error:
                            result['cloudError'] = str(error)
                    self.send_json(result)
                elif route == '/api/transfers/claim':
                    with state_lock:
                        now = time.time()
                        recent = [t for t in attempts.get(session, []) if t > now - 60]
                        if len(recent) >= 10:
                            raise TransferError('取件尝试过于频繁，请一分钟后重试。', 429)
                        attempts[session] = recent + [now]
                    code = str(packet.get('code', ''))
                    if cloud_login and 'photoId' in packet:
                        photo_id = packet['photoId']
                        token = self.cookie_value(account_cookie)
                        photo, name = cloud_login.download_photo(token, photo_id)
                        receipt = store.upload(photo, name, session, request_id='cloud-' + photo_id)
                        # SQLite and the local original are committed before retiring the cloud copy.
                        cloud_login.photos(token, op='received', photoId=photo_id)
                        code = receipt['code']
                    row, data = store.claim(code, session)
                    owner_id = session if accounts else hashlib.sha256(session.encode()).hexdigest()
                    self.send_json({'ownerId': owner_id, 'transferId': row['id'], 'fileName': row['name'], 'sha256': row['sha'], 'byteLength': row['size'], 'base64': __import__('base64').b64encode(data).decode('ascii')})
                elif route == '/api/transfers/acknowledge':
                    self.send_json(store.acknowledge(packet.get('transferId'), packet.get('sha256'), packet.get('byteLength'), session))
                elif job := re.fullmatch(r'/api/photos/([0-9a-f]{32})/ocr/retry', route):
                    self.send_json(store.ocr_status(job[1], session, retry=True))
                elif match := ANALYSIS_ROUTE.fullmatch(route):
                    result = analysis.save(match[1], session, packet)
                    if 'analysis' in result:
                        with store.lock, store.db:
                            store.db.execute('DELETE FROM analysis_queue WHERE id=?', (match[1],))
                    self.send_json(result)
                elif training := PRACTICE_ROUTE.fullmatch(route):
                    owner = self.practice_owner()
                    result = practice.save(owner, *training.groups(), packet)
                    checked_at = result.pop('checkedAt', None)
                    if checked_at is not None:
                        result['classPractice'] = self.record_class_practice(
                            owner, result['question'], packet['correct'], checked_at)
                    self.send_json(result)
                elif route == '/api/exam-results':
                    owner = self.practice_owner()
                    question_id, correct = packet.get('questionId'), packet.get('correct')
                    if not isinstance(question_id, str) or type(correct) is not bool:
                        raise AccountError('作答结果格式有误。')
                    with catalog.connection() as db:
                        items = catalog.questions(db, question_id)
                    if not items:
                        raise AccountError('题目不存在。', 404)
                    status = self.record_class_practice(owner, items[0], correct, time.time_ns() // 1000)
                    self.send_json({'classPractice': status})
                else:
                    raise TransferError('接口不存在。', 404)
            except (TransferError, AnalysisError, AccountError) as exc:
                self.send_json({'error': str(exc)}, exc.status)
                # A client may still be sending a short JSON body when its headers are
                # rejected. Closing with unread bytes can reset the response on Windows.
                if not body_read:
                    try:
                        self.connection.shutdown(socket.SHUT_WR)
                        remaining = int(self.headers.get('Content-Length', 0))
                        if 0 < remaining <= 8192:
                            self.connection.settimeout(0.3)
                            self.rfile.read(remaining)
                    except (OSError, ValueError):
                        pass
            except (ValueError, TypeError, KeyError):
                self.send_json({'error': '请求参数格式不正确。'}, 400)
            except OSError:
                self.send_json({'error': '临时文件操作失败，未确认删除，请重试。'}, 503)

    try:
        server = DesktopHTTPServer(address, Handler)
    except OSError:
        store.close()
        raise
    server.phone_listener = None
    if lan_address:
        try:
            phone = DesktopHTTPServer((lan_address, server.server_port), Handler)
        except OSError:
            server.server_close()
            store.close()
            raise
        phone.phone_key = secrets.token_urlsafe(18)
        server.phone_listener = phone
    server.transfers = store
    server.practice = practice
    server.accounts = accounts
    store.start_worker()
    return server


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8765)
    parser.add_argument('--data-dir', type=Path)
    parser.add_argument('--ocr-models', type=Path, help='Run the OCR worker using these local model weights')
    parser.add_argument('--local-accounts', action='store_true', help='Enable loopback-only account testing')
    parser.add_argument('--classroom-demo', action='store_true', help='Enable browser-only classroom test accounts')
    parser.add_argument('--lan-address', help='Enable phone login and photo upload on this private IPv4 address')
    parser.add_argument('--cloud-login-url', help='CloudBase HTTPS gateway route for desktop login')
    parser.add_argument('--open-browser', action='store_true', help='Open the desktop workbench after the server starts')
    args = parser.parse_args()
    if args.classroom_demo and (args.lan_address or args.cloud_login_url or args.local_accounts):
        parser.error('--classroom-demo must be used separately from other account modes')
    try:
        cloud_login = CloudLogin(args.cloud_login_url, os.environ.get('MATH_WEB_BRIDGE_KEY')) if args.cloud_login_url else None
    except ValueError as error:
        parser.error(str(error))
    key = '' if args.classroom_demo else os.environ.get('DEEPSEEK_API_KEY', '').strip()
    directory = args.data_dir or ROOT.parent / 'DateBase' / 'data'
    server = make_server(('127.0.0.1', args.port), directory,
                         Recognizer(args.ocr_models) if args.ocr_models else None,
                         DeepSeekClassifier(key) if key else None, local_accounts=args.local_accounts,
                         lan_address=args.lan_address, cloud_login=cloud_login, classroom_demo=args.classroom_demo)
    if server.phone_listener:
        phone_thread = threading.Thread(target=server.phone_listener.serve_forever, daemon=True)
        phone_thread.start()
        print(f'Phone login and photo upload: {server.phone_listener.server_address[0]}:{server.server_port}', flush=True)
    page = 'login' if args.local_accounts or cloud_login or args.classroom_demo else 'relay'
    url = f'http://127.0.0.1:{server.server_port}/#/{page}'
    print(f'Workbench: {url}', flush=True)
    if args.classroom_demo:
        student_url = f'http://localhost:{server.server_port}/#/login'
        print(f'Second classroom demo tab: {student_url}', flush=True)
    print('DeepSeek analysis: ' + ('enabled' if key else 'disabled (no API key)'), flush=True)
    try:
        if args.open_browser and not webbrowser.open(url, new=2):
            print(f'Open the workbench in a browser: {url}', flush=True)
        if args.open_browser and args.classroom_demo:
            webbrowser.open(student_url, new=2)
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if server.phone_listener:
            server.phone_listener.shutdown()
            server.phone_listener.server_close()
            phone_thread.join()
        server.server_close()
        server.transfers.close()
